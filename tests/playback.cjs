const test=require('node:test')
const assert=require('node:assert/strict')
const {createAudioOutput,outputList}=require('../src/audio-output.js')
const {playbackRate,createSegment,mediaPosition}=require('../src/playback.js')
const sound=require('../src/sound.js')
const pitch=require('../src/pitch.js')
const createOrder=require('../src/play-order.js')

test('Pitch distinguishes recordings and an explicit zero overrides the global shift',()=>{
  const a={mapId:22,setId:7,audio:'file:///one.mp3'},b={...a,mapId:23,audio:'file:///two.mp3'}
  const local={audio:'file:///private.mp3'},preview={...a,audio:'https://b.ppy.sh/preview/7.mp3'}
  const store={wavePitch:'broken'}
  const p=pitch.preferences(store,()=>assert.fail('write'))
  assert.equal(p.value(a),0)
  p.edit(a,false,4)
  p.edit(a,true,0)
  p.edit(local,true,-3)
  assert.equal(p.value(a),0)
  assert.equal(p.value(b),4)
  assert.equal(p.value(preview),0)
  assert.equal(p.value(local),-3)
  const restored=pitch.preferences(store)
  assert.equal(restored.local({...a,audio:'file:///other'}),true)
  assert.equal(restored.value(a),0)
  assert.equal(restored.value(local),-3)
  assert.deepEqual(pitch.clean(JSON.parse(store.wavePitch),true),{base:4,tracks:[['map:22',0]]})
  const engine=require('../src/transfer.js')(require('../src/music.js'),require('../src/shortcuts.js'),sound,require('../src/capsule.js'))
  const packed=engine.pack(store,[a,b,local])
  assert.doesNotMatch(JSON.stringify(packed),/file:|private/)
  const copy=pitch.preferences(engine.plan(packed,{},[a,b],true).values)
  assert.equal(copy.value(a),0)
  assert.equal(copy.value(b),4)
  assert.equal(copy.value(local),4)
  assert.equal(engine.plan(packed,store,[a,b],false).values.wavePitch,undefined)
})
test('Pitch rejects invalid steps, private keys in imports and failed storage writes',()=>{
  assert.deepEqual(pitch.clean({base:13,tracks:[[null,3],['map:1',-13],['map:2',.5],['map:3','1'],['file:///song',1],['map:4',-12]]},true),
    {base:0,tracks:[['map:4',-12]]})
  let errors=0
  const p=pitch.preferences({set wavePitch(value){throw Error('quota')}},()=>errors++)
  p.edit({audio:'file:///song'},false,12)
  assert.equal(p.base(),0)
  assert.equal(errors,1)
})

function fakePlayer(){
  return Object.assign(new EventTarget(),{
    paused:true,volume:.45,currentTime:0,playbackRate:1,duration:200,readyState:4,sinkId:'',
    pause(){this.paused=true;this.dispatchEvent(new Event('pause'))},
    async setSinkId(id){this.sinkId=id}
  })
}
const device=(deviceId,groupId=deviceId)=>({kind:'audiooutput',deviceId,label:'Device '+deviceId,groupId})
function rig(saved='',canRoute=true,wakeDelays=[]){
  const audio=fakePlayer(),bus=fakePlayer(),storage={outputDevice:saved},notices=[]
  const media=Object.assign(new EventTarget(),{
    devices:[device('default','usb'),device('bt'),device('usb')],
    async enumerateDevices(){return this.devices},
    change(devices){this.devices=devices;this.dispatchEvent(new Event('devicechange'))}
  })
  const output=createAudioOutput({audio,media,storage,makeContext:()=>bus,canRoute,wakeDelays,
    changed:()=>{},notice:key=>notices.push(key)})
  return {output,audio,bus,media,storage,notices}
}

test('Only selectable outputs appear beside the system default, without input names or aliases',()=>{
  const devices=outputList([device('default','bt'),device('bt'),device('bt'),
    {...device('input'),kind:'audioinput'},device('communications'),{...device('hidden'),label:''}])
  assert.equal(devices.system,'Device bt')
  assert.equal(devices.defaultId,'bt')
  assert.deepEqual(devices.choices.map(d=>d.id),['bt'])
})
test('Restoring and switching an output routes music and effects together without changing volume',async()=>{
  const {output,audio,bus,storage}=rig('bt')
  assert.equal(output.effects(),undefined)
  assert.equal(await output.ready(),true)
  assert.equal(output.effects(),bus)
  assert.equal(audio.sinkId,'bt')
  assert.equal(bus.sinkId,'bt')
  audio.paused=false
  await Promise.all([output.select('usb'),output.select(''),output.select('bt'),output.select('usb')])
  assert.equal(audio.sinkId,'usb')
  assert.equal(bus.sinkId,'usb')
  assert.deepEqual(storage,{outputDevice:'usb'})
  assert.equal(audio.paused,false)
  assert.equal(audio.volume,.45)
})
test('Disconnect pauses, blocks output while absent and never plays automatically on reconnect',async()=>{
  const {audio,output,storage,media}=rig('bt')
  await output.ready()
  audio.paused=false
  media.change([device('default','usb'),device('usb')])
  assert.equal(await output.ready(),false)
  assert.equal(audio.paused,true)
  assert.equal(output.effects(),undefined)
  assert.equal(storage.outputDevice,'bt')
  media.change([device('bt'),device('usb')])
  assert.equal(await output.ready(),true)
  assert.equal(output.effects().sinkId,'bt')
  assert.equal(audio.paused,true)
})
test('A missing saved output can be cleared even without per-app audio routing',async()=>{
  const {output,storage}=rig('missing',false)
  assert.equal(await output.ready(),false)
  assert.equal(await output.select('bt'),false)
  assert.equal(await output.select(''),true)
  assert.equal(storage.outputDevice,'')
  assert.equal(await output.ready(),true)
})
test('Removal of the active default pauses, removing an unrelated device does not',async()=>{
  const {audio,output,media}=rig()
  await output.ready()
  audio.paused=false
  media.change([device('default','usb'),device('usb')])
  await output.ready()
  assert.equal(audio.paused,false)
  media.change([device('default','bt'),device('bt')])
  await output.ready()
  assert.equal(audio.paused,true)
  assert.equal(output.state().blocked,false)
})
test('Sleep pauses immediately, rescans absent Bluetooth on wake and waits for manual play',async()=>{
  const {audio,bus,output,storage,media}=rig('bt')
  await output.ready()
  audio.paused=false
  audio.currentTime=83
  output.suspend()
  assert.equal(audio.paused,true)
  assert.equal(await output.ready(),false)
  assert.equal(output.effects(),undefined)
  media.devices=[device('default','usb'),device('usb')]
  await output.wake()
  assert.equal(await output.ready(),false)
  assert.equal(storage.outputDevice,'bt')
  assert.equal(output.state().suspended,false)
  bus.sinkId=''
  media.change([device('bt'),device('usb')])
  assert.equal(await output.ready(),true)
  assert.equal(bus.sinkId,'bt')
  assert.equal(audio.currentTime,83)
  assert.equal(audio.paused,true)
})
test('A delayed Bluetooth endpoint is restored after wake without a notification or autoplay',async()=>{
  const {audio,bus,media,output}=rig('bt',true,[5,10])
  await output.ready()
  audio.paused=false
  output.suspend()
  media.devices=[device('usb')]
  await output.wake()
  assert.ok(output.state().blocked)
  bus.sinkId=''
  media.devices.push(device('bt'))
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.ok(await output.ready())
  assert.equal(bus.sinkId,'bt')
  assert.ok(audio.paused)
})
test('Explicit selection cancels late wake probes, pause cancels a queued play on USB',async()=>{
  const {media,audio,output}=rig('bt',true,[10])
  await output.ready()
  output.suspend()
  media.devices=[device('usb')]
  await output.wake()
  let scans=0
  media.enumerateDevices=async()=>{scans++;return media.devices}
  await output.select('usb')
  output.refresh()
  const play=output.ready()
  output.pause()
  assert.equal(await play,false)
  await new Promise(resolve=>setTimeout(resolve,35))
  assert.equal(scans,1)
  assert.equal(audio.sinkId,'usb')
  assert.ok(audio.paused)
})
test('Wake repairs the effects route when the music device stayed connected',async()=>{
  const {audio,bus,output}=rig('usb')
  await output.ready()
  audio.paused=false
  bus.sinkId=''
  await output.wake()
  assert.equal(audio.paused,true)
  assert.equal(await output.ready(),true)
  assert.equal(output.effects().sinkId,'usb')
  assert.equal(audio.sinkId,'usb')
})
test('Play waiting for a scan cannot outlive sleep or a rapid unplug and reconnect',async()=>{
  const {media,output}=rig('bt')
  await output.ready()
  output.refresh()
  const beforeSleep=output.ready()
  output.suspend()
  await output.wake()
  assert.equal(await beforeSleep,false)
  assert.equal(await output.ready(),true)
  const scans=[media.devices,[device('usb')],media.devices]
  media.enumerateDevices=async()=>scans.shift()
  output.refresh()
  assert.equal(output.state().busy,true)
  const beforeDisconnect=output.ready()
  output.refresh()
  output.refresh()
  assert.equal(await beforeDisconnect,false)
  assert.equal(await output.ready(),true)
  assert.equal(scans.length,0)
})
test('A system default disappearing while a play request waits cancels just that request',async()=>{
  const {media,output}=rig()
  await output.ready()
  media.change([device('default','bt'),device('bt')])
  assert.equal(await output.ready(),false)
  assert.equal(await output.ready(),true)
  assert.equal(output.state().system,'Device bt')
})
test('One reset media element is rerouted even when the last requested sink is unchanged',async()=>{
  const primary=fakePlayer(),other=fakePlayer(),preview=fakePlayer()
  const elements=[other,preview]
  const decks=require('../src/decks.js')(primary,()=>elements.shift(),{},sound)
  await decks.setSinkId('usb')
  assert.equal(decks.sinkId,'usb')
  other.sinkId=''
  assert.equal(decks.sinkId,null)
  await decks.setSinkId('usb')
  assert.equal(other.sinkId,'usb')
  assert.equal(decks.sinkId,'usb')
})
test('A failed switch rolls effects back and retains the last working output',async()=>{
  const {audio,bus,output,storage}=rig('usb')
  await output.ready()
  audio.setSinkId=async()=>{throw Error('Missing device')}
  assert.equal(await output.select('bt'),false)
  assert.equal(bus.sinkId,'usb')
  assert.equal(storage.outputDevice,'usb')
  assert.equal(output.state().blocked,false)
  bus.setSinkId=async()=>{throw Error('No audio context')}
  assert.equal(await output.select('bt'),false)
  assert.equal(audio.sinkId,'usb')
  assert.equal(output.state().busy,false)
})
test('Test sound follows output and volume, and stops on mute',async()=>{
  const {output,bus,audio}=rig('bt')
  await output.ready()
  let tones=0,stopped=0
  bus.resume=async()=>{}
  bus.currentTime=20
  bus.createGain=()=>({connect(){},disconnect(){stopped++},gain:{
    setValueAtTime(){},linearRampToValueAtTime(value){assert.ok(value>=0&&value<=audio.volume)}
  }})
  bus.createOscillator=()=>({connect(){},frequency:{setValueAtTime(){}},start(){tones++},stop(){}})
  await output.test()
  assert.equal(tones,1)
  audio.muted=true
  audio.dispatchEvent(new Event('volumechange'))
  await output.test()
  assert.equal(stopped,1)
  assert.equal(tones,1)
  audio.muted=false
  await output.test()
  output.suspend()
  await output.test()
  assert.equal(stopped,2)
  assert.equal(tones,2)
})
test('Hit timing scales source milliseconds while the pitch processor delay stays in real seconds',()=>{
  for(const playbackRate of [.25,.75,1,1.11,1.38,1.5,2]){
    const audio={playbackRate,pitchLatency:.06}
    const ctx={currentTime:42}
    const at=sound.hitTime(ctx,audio,10000+playbackRate*70,10000)
    assert.ok(Math.abs(at-42.13)<1e-8)
    assert.equal(sound.hitTime(ctx,audio,9990,10000),42.06)
    audio.pitchLatency=0
    assert.equal(sound.hitTime(ctx,audio,10000,10000),42)
  }
})
test('Stopping map sounds cancels future buffers once, leaving the independent NC layer active',()=>{
  const hits=sound.percussion(),nc=sound.percussion()
  const sample=()=>({stops:0,detached:0,start(...args){this.args=args},stop(){this.stops++},disconnect(){this.detached++}})
  const done=sample(),pending=sample(),kick=sample()
  hits.start(done,10)
  hits.start(pending,10.06,0,3.8)
  nc.start(kick,10.06)
  done.onended()
  hits.stop()
  hits.stop()
  assert.deepEqual(pending.args,[10.06,0,3.8])
  assert.deepEqual([done.stops,pending.stops,kick.stops],[0,1,0])
  assert.deepEqual([done.detached,pending.detached,kick.detached],[1,1,0])
  nc.stop()
  assert.equal(kick.stops,1)
  assert.equal(kick.detached,1)
})
test('Custom speed handles decimal commas, bad stored values, rounding and bounds',()=>{
  for(const [input,expected] of [['1,38',1.38],[1.108,1.11],['bad',1],[undefined,1],
    [Infinity,1],[0,1],[.01,.25],[2,2],[9,2]])assert.equal(playbackRate(input),expected)
})

test('New audio options are opt-in, range-checked and do not overwrite a custom curve',()=>{
  const defaults=sound.settings('damaged')
  assert.deepEqual(defaults,{eq:false,fade:0,normalize:false,custom:[0,0,0,0,0,0,0],preset:'flat'})
  const saved=sound.settings(JSON.stringify({eq:true,fade:15,preset:'__proto__',custom:[-100,11,4,'2',-3]}))
  assert.equal(saved.preset,'flat')
  assert.equal(saved.fade,12)
  assert.deepEqual(saved.custom,[-9,9,4,0,-3,0,0])
  const other=sound.settings(JSON.stringify({...saved,preset:'vocal',fade:4.49}))
  assert.equal(other.fade,4.5)
  assert.deepEqual(other.custom,saved.custom)
})
test('Local volume correction accounts for silence, limits boosts, and leaves room for a peak',()=>{
  const level=x=>sound.correction(x,8000)
  const a=new Float32Array(32000)
  assert.equal(level(a),0)
  assert.equal(level(a.fill(.1)),3)
  assert.equal(level(a.fill(.5)),-10.98)
  a.fill(.1).fill(0,0,16000)
  assert.equal(level(a),3)
  a.fill(.01)
  assert.equal(level(a),6)
  a[5]=.99
  assert.ok(level(a)<0)
})
test('The overlap uses real seconds at any speed and cannot consume more than half of either song',()=>{
  assert.equal(sound.overlap(4,180,120,1.5),6)
  assert.equal(sound.overlap(8,180,120,.25),2)
  assert.equal(sound.overlap(12,5,50,1),2.5)
  assert.equal(sound.overlap(12,100,6,2),3)
  assert.equal(sound.overlap(12,100,Infinity,1),0)
  assert.equal(sound.overlap(0,200,200,1),0)
  for(let n=0;n<=100;n++){
    const [a,b]=sound.levels(n/100)
    assert.ok(Math.abs(a*a+b*b-1)<1e-8)
  }
})
test('Crossfade peeks at actual play order, including wrap, manual changes and a cleared queue',()=>{
  const list=createOrder(),songs=['a','b','c'].map(audio=>({audio}))
  list.start(songs,songs[2])
  assert.equal(list.nextTrack(),songs[0])
  list.step(1)
  assert.equal(list.nextTrack(),songs[1])
  list.move(1,0)
  assert.equal(list.nextTrack(),songs[2])
  list.clear()
  assert.equal(list.nextTrack(),undefined)
  list.enqueue(songs[1],true)
  assert.equal(list.nextTrack(),songs[1])
  list.step(1)
  assert.equal(list.nextTrack(),undefined)
})
test('A–B rejects invalid endpoints and clamps dragging before and after the other mark',()=>{
  const audio=fakePlayer()
  let marks
  const loop=createSegment(audio,(...args)=>{marks=args})
  audio.currentTime=199.9
  assert.equal(loop.mark(),false)
  audio.currentTime=16
  assert.equal(loop.mark(),true)
  for(const t of [5,16,16.2]){
    audio.currentTime=t
    assert.equal(loop.mark(),false)
  }
  audio.currentTime=27
  assert.equal(loop.mark(),true)
  assert.equal(audio.currentTime,16)
  loop.move('A',90)
  assert.deepEqual(marks,[26.75,27])
  loop.move('B',5)
  assert.deepEqual(marks,[26.75,27])
  loop.move('A',-7)
  loop.move('B',210)
  assert.deepEqual(marks,[0,200])
  loop.clear()
  assert.equal(loop.active(),false)
  assert.equal(loop.restart(),false)
})
test('Playback speed does not move the loop in the audio source, seeking past B restarts at A',()=>{
  const audio=fakePlayer()
  const loop=createSegment(audio,()=>{})
  audio.currentTime=14
  loop.mark()
  audio.currentTime=35
  loop.mark()
  audio.paused=false
  audio.playbackRate=1.38
  audio.dispatchEvent(new Event('ratechange'))
  audio.currentTime=35.1
  audio.dispatchEvent(new Event('seeked'))
  assert.equal(audio.currentTime,14)
  assert.equal(loop.active(),true)
  audio.currentTime=200
  assert.equal(loop.restart(),true)
  assert.equal(audio.currentTime,14)
  audio.duration=NaN
  audio.dispatchEvent(new Event('durationchange'))
  assert.equal(loop.active(),false)
})

test('The OS media timeline gets source position, duration and rate',()=>{
  assert.deepEqual(mediaPosition({duration:180,currentTime:42.5,playbackRate:1},true),{duration:180,playbackRate:1,position:42.5})
  assert.deepEqual(mediaPosition({duration:180,currentTime:60,playbackRate:1.5},true),{duration:180,playbackRate:1.5,position:60})
  assert.deepEqual(mediaPosition({duration:180,currentTime:181,playbackRate:0},true),{duration:180,playbackRate:1,position:180})
  assert.equal(mediaPosition({duration:NaN,currentTime:0,playbackRate:1},true),null)
  assert.equal(mediaPosition({duration:180,currentTime:10,playbackRate:1},false),null)
})
