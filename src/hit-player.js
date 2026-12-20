// Optional link between the music and hitsound volumes, both 0-100.
// 'linked' mirrors the music level. 'relative' keeps the gap the user chose;
// the result is clamped, but the gap itself is kept for when music rises again.
function followHits(mode,music,hits,offset){
  if(mode==='linked')return music
  if(mode==='relative')return Math.min(100,Math.max(0,Math.round(music+offset)))
  return hits
}
// An independent, optional percussion bus following the transport's source time.
function createHitPlayer(audio,effects,setMusicVolume){
  const enabled=$('hits'),volume=$('hitVolume'),chart=$('hitChart'),link=$('hitSync')
  const voices=sound.percussion()
  const fallback=new Map(),choices=new Map()
  const skin=$('hitSkin')
  let skins,catalogRevision=0
  async function loadSkins(){
    const token=++catalogRevision
    const names=await player.hitSkins().catch(()=>[])
    if(token!==catalogRevision)return
    skin.options.length=1
    for(const name of names)skin.add(new Option(name.startsWith('lazer · ')?name:'stable · '+name,name))
    if(names.includes(localStorage.waveHitSkin))skin.value=localStorage.waveHitSkin
    skin.disabled=!names.length
  }
  enabled.checked=localStorage.waveHits==='on'
  if(localStorage.waveHitVolume!=null)volume.value=localStorage.waveHitVolume
  link.value=['linked','relative'].includes(localStorage.waveHitSync)?localStorage.waveHitSync:'off'
  let offset=Number(localStorage.waveHitOffset)||0,following=false
  const musicLevel=()=>Math.round(audio.volume*100)
  function setHits(value){
    if(+volume.value===value)return
    following=true
    try{
      volume.value=value
      volume.dispatchEvent(new Event('input'))
    }finally{following=false}
  }
  function follow(){
    if(link.value!=='off')setHits(followHits(link.value,musicLevel(),+volume.value,offset))
  }
  function rememberOffset(){
    offset=+volume.value-musicLevel()
    localStorage.waveHitOffset=offset
  }
  $('hitOptions').hidden=!enabled.checked
  let source='',song,revision=0,abort,context,output,timer,data,cursor=0,loaded=false
  function stop(){
    clearInterval(timer)
    output?.disconnect()
    output=null
    voices.stop()
  }
  function level(){
    if(output)output.gain.value=audio.muted?0:volume.value/100
  }
  function voice(sound){
    // Original synthetic taps. No osu! samples ship in the app.
    const {bank,kind}=sound,key=bank+kind
    if(fallback.has(key))return fallback.get(key)
    const fx={normal:[1060,.055,.14],clap:[420,.08,.9],whistle:[1720,.15,.04],finish:[2460,.35,.82]}[kind]
    if(!fx)return
    const [hz,length,noise]=fx,rate=context.sampleRate
    const f=hz*(bank==='soft'?.78:bank==='drum'?.34:1)
    const buffer=context.createBuffer(1,Math.ceil(rate*length),rate)
    const samples=buffer.getChannelData(0)
    for(let i=0;i<samples.length;i++){
      const t=i/rate
      const tone=Math.sin(2*Math.PI*f*t*(1+.25*Math.exp(-t*150)))
      samples[i]=.6*Math.min(1,t*4000)*Math.exp(-t*5/length)*(tone*(1-noise)+noise*(Math.random()*2-1))
    }
    fallback.set(key,buffer)
    return buffer
  }
  function schedule(){
    if(!output||!data||audio.seeking||audio.paused)return stop()
    const pos=audio.currentTime*1000,rate=audio.playbackRate
    let notes=0
    while(cursor<data.events.length){
      const [at,amount,keys]=data.events[cursor]
      if(at>pos+rate*96)break
      cursor++
      if(at<pos-rate*26||!amount||++notes>48)continue
      const gain=context.createGain()
      gain.gain.value=amount/100
      gain.connect(output)
      const when=sound.hitTime(context,audio,at,pos)
      for(const id of keys){
        const sample=data.sounds[id],buffer=sample.buffer||voice(sample)
        if(!buffer)continue
        const src=context.createBufferSource()
        src.buffer=buffer
        src.connect(gain)
        voices.start(src,when,0,Math.min(buffer.duration,4))
      }
    }
    if(cursor>=data.events.length)clearInterval(timer)
  }
  async function decode(set,bus,signal){
    let bytes=0
    const decoded=new Map()
    for(const sound of set.sounds){
      if(signal.aborted||bytes>24*1024*1024)return
      if(!sound.url)continue
      if(decoded.has(sound.url)){
        sound.buffer=decoded.get(sound.url)
        continue
      }
      decoded.set(sound.url,null)
      try{
        const response=await fetch(sound.url,{signal})
        if(!response.ok||Number(response.headers.get('content-length'))>1048576)continue
        const raw=await response.arrayBuffer()
        if(raw.byteLength>1048576||signal.aborted)continue
        const buffer=await bus.decodeAudioData(raw)
        if(buffer.duration<=4&&!signal.aborted){
          sound.buffer=buffer
          decoded.set(sound.url,buffer)
          bytes+=buffer.length*buffer.numberOfChannels*4
        }
      }catch{ /* corrupt or missing sample: keep using the built-in voice */ }
    }
  }
  function sync(){
    stop()
    if(!enabled.checked||!data?.events.length||audio.paused||audio.seeking||audio.readyState<3||audio.src!==song?.audio)return
    const bus=effects()
    if(!bus)return
    context=bus
    context.resume().catch(()=>{})
    output=context.createGain()
    output.connect(audio.effectTarget(context))
    if(!loaded){
      loaded=true
      abort=new AbortController()
      decode(data,bus,abort.signal)
    }
    level()
    let lo=0,hi=data.events.length
    const from=audio.currentTime*1000-12
    while(lo<hi){
      const mid=(lo+hi)>>1
      if(data.events[mid][0]<from)lo=mid+1
      else hi=mid
    }
    cursor=lo
    timer=setInterval(schedule,32)
    schedule()
  }
  async function refresh(){
    stop()
    abort?.abort()
    const id=++revision
    data=null
    loaded=false
    $('hitOptions').hidden=!enabled.checked
    if(!enabled.checked)return
    chart.replaceChildren()
    const charts=song?.map&&song.audio?.startsWith('file:')?song.charts||[]:[]
    charts.forEach((c,i)=>chart.add(new Option(c.name||'#'+(i+1),String(i))))
    chart.disabled=volume.disabled=!charts.length
    $('mixHint').hidden=!!charts.length
    const info=$('hitInfo')
    info.textContent=charts.length?'…':tr('Выберите локальный трек с картой.')
    if(!charts.length)return
    chart.selectedIndex=Math.max(0,charts.findIndex(c=>c.file&&c.file===choices.get(source)))
    skins??=loadSkins()
    await skins
    if(id!==revision)return
    const result=await player.hits(song.audio,chart.selectedIndex,skin.value).catch(()=>null)
    if(id!==revision)return
    data=result
    const message=data?.sounds.some(s=>s.skin)?'Удары по таймингам карты. Для недостающих звуков используется скин.':
      'Удары по таймингам карты. Для отсутствующих звуков используется встроенный набор.'
    info.textContent=tr(data?.events.length?message:'Нет объектов для этой сложности. Попробуйте обновить библиотеку.')
    sync()
  }
  skin.onchange=()=>{
    localStorage.waveHitSkin=skin.value
    refresh()
  }
  chart.onchange=()=>{
    choices.set(source,song.charts[chart.selectedIndex]?.file)
    refresh()
  }
  volume.oninput=()=>{
    localStorage.waveHitVolume=volume.value
    level()
    if(following)return
    // A manual change moves the music in 1:1 mode and sets a new gap in relative mode.
    // Mute stays as it is: only the mute button and the music slider change it.
    if(link.value==='linked'&&musicLevel()!==+volume.value)setMusicVolume(+volume.value)
    else if(link.value==='relative')rememberOffset()
  }
  link.onchange=()=>{
    localStorage.waveHitSync=link.value
    if(link.value==='relative')rememberOffset()
    follow()
  }
  enabled.onchange=()=>{
    skins=null
    catalogRevision++
    localStorage.waveHits=enabled.checked?'on':'off'
    refresh()
  }
  for(const name of ['pause','waiting','seeking','emptied','ended'])audio.addEventListener(name,stop)
  for(const name of ['playing','seeked','ratechange'])audio.addEventListener(name,sync)
  audio.addEventListener('volumechange',()=>{
    follow()
    level()
  })
  window.addEventListener('wave-skins',async event=>{
    skins=null
    catalogRevision++
    if(!enabled.checked||!song?.charts?.length)return
    // A background library update must not silence an active percussion bus
    // when the same skin is still available.
    if(event.detail?.automatic&&data){
      const current=skin.value,id=revision
      await (skins=loadSkins())
      if(id!==revision||skin.value===current)return
    }
    refresh()
  })
  return {sync,track(t){
    if(source===t?.audio&&song?.charts===t?.charts)return
    source=t?.audio
    song=t
    refresh()
  }}
}
if(typeof module!=='undefined')module.exports={followHits}
