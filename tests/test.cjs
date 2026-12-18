const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const scan=require('../src/scan.cjs')
const {compareRelease,createChecker,notes,releaseTag}=require('../src/updates.cjs')

test('Nightcore Jump Practice hearts stay on one recording, including legacy likes and backup',()=>{
  const music=require('../src/music.js')
  const songs=Array.from({length:19},(_,i)=>({source:'lazer',setId:2282323,mapId:4866533+i,
    audio:'file:///'+i,title:'Nightcore Jump Practice',artist:'Various Artists'}))
  const liked=new Set(['set:2282323'])
  assert.ok(music.migrateHearts(liked,songs,{},songs[5].audio))
  const list=()=>songs.filter(t=>music.contains(liked,t))
  assert.deepEqual(list(),[songs[5]])
  liked.add(music.favoriteKey(songs[12]))
  assert.deepEqual(list(),[songs[5],songs[12]])
  const transfer=require('../src/transfer.js')(music,require('../src/shortcuts.js'),require('../src/sound.js'),require('../src/capsule.js'))
  const old=transfer.pack({favorites:'["set:2282323"]',last:songs[5].audio},songs)
  assert.equal(old.favorites[0].mapId,songs[5].mapId)
  const merge=transfer.plan(old,{favorites:JSON.stringify([...liked])},songs,false)
  assert.deepEqual(new Set(JSON.parse(merge.values.favorites)),liked)
  const data=transfer.pack({favorites:JSON.stringify([...liked])},songs)
  assert.deepEqual(data.favorites.map(r=>r.mapId),[songs[5].mapId,songs[12].mapId])
  const out=transfer.plan(data,{},songs,true)
  assert.deepEqual(new Set(JSON.parse(out.values.favorites)),liked)
  for(const id of music.keys(songs[5]))liked.delete(id)
  assert.deepEqual(list(),[songs[12]])
  assert.ok(music.contains(liked,{...songs[12],mapId:8,charts:[{mapId:songs[12].mapId}]}))
})

test('library refresh reuses identical payloads but sends live status and invalidates on edits',()=>{
  const {transport}=require('../src/media-index.cjs')
  const track={audio:'file:///sample',artist:'昔',title:'Пример',charts:[{mapId:8,name:'Hard'}]}
  const library={tracks:[track],collections:[],errors:[],sourceInfo:[{scanned:1}]}
  const first=transport(library)
  assert.deepEqual(JSON.parse(first.data),{tracks:[track],collections:[]})
  const same=transport({...library,sourceInfo:[{scanned:2}],errors:['retry']},first.revision)
  assert.deepEqual(same,{revision:first.revision,errors:['retry'],sourceInfo:[{scanned:2}]})
  track.charts[0].bpm=182
  const updated=transport(library,first.revision)
  assert.equal(JSON.parse(updated.data).tracks[0].charts[0].bpm,182)
  library.collections.push({name:'Mix',songs:[track.audio]})
  assert.notEqual(transport(library,updated.revision).revision,updated.revision)
  assert.equal(transport(library).data,transport(library,'unknown').data)
})
test('compact lazer media lists preserve legacy visuals and only expand on demand',()=>{
  const {media,visible,unpack}=require('../src/media-index.cjs')
  const hash='fa'.repeat(32),other='00'.repeat(32)
  const assets=[['背景/тест %0A\n.png',hash],['test.osb',other]],samples=[['clap.wav',other]]
  const old={title:'Song',assets,samples}
  const packed=JSON.parse(JSON.stringify({title:old.title,...media(assets,samples)}))
  assert.deepEqual(visible(packed),{title:'Song',visuals:other})
  assert.deepEqual(visible(old),visible(packed))
  assert.deepEqual(unpack(packed.assetIndex),assets)
  assert.deepEqual(unpack(packed.sampleIndex),samples)
  assert.deepEqual(unpack(undefined,samples),samples)
  assert.deepEqual(unpack('oops'),[])
  assert.deepEqual(media([],[]),{})
  assert.equal(media(assets.slice(0,1),[]).visuals,1)
  assert.ok(JSON.stringify(packed).length<JSON.stringify({...old,visuals:other}).length)
})

test('Last.fm counts listened time only, separates Now Playing and ignores remote previews',()=>{
  const events=[],meter=require('../src/scrobble.js')((type,value)=>events.push({type,value}),()=>{},()=>1000)
  const song={artist:'Artist',title:'Title',audio:'file:///private',setId:1}
  const session={},enabled={name:'test',live:true,save:true}
  meter.tick(session,song,180,180)
  meter.update(enabled)
  meter.tick(session,{...song,source:'превью'},55,60)
  meter.tick(session,{...song,featureId:7},55,60)
  assert.equal(events.length,0)
  const music=require('../src/music.js')
  const state={now:0,position:0,seconds:0,counted:false}
  const listen=(pos,ms)=>{
    const part=music.sample(state,pos,ms,1.5,120)
    if(part)meter.tick(session,song,part.seconds,120)
  }
  listen(15,10000)
  listen(15,20000)
  listen(45,20100)
  listen(115.5,67100)
  assert.deepEqual(events.map(x=>x.type),['now'])
  listen(120,70100)
  meter.tick(session,song,80,120)
  assert.deepEqual(events.map(x=>x.type),['now','scrobble'])
  assert.deepEqual(events[1].value,{track:'Title',artist:'Artist',duration:120,timestamp:990})
  meter.update({...enabled,live:false})
  meter.tick({},song,30,30)
  meter.tick({},song,240,900)
  assert.equal(events.length,3)
  assert.equal(events[2].type,'scrobble')
})

test('Last.fm keeps credentials in the main process and retries a single cached play across restart',async t=>{
  const {create,track}=require('../src/lastfm.cjs')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-lastfm-'))
  const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString(),
    getSelectedStorageBackend:()=>'kwallet6'}
  const key='a'.repeat(32),secret='b'.repeat(32),calls=[]
  const env={OSUWAVE_LASTFM_KEY:key,OSUWAVE_LASTFM_SECRET:secret}
  let link='',offline=true,service
  const config={dir,storage,env,open:url=>{link=url},now:()=>1000,request:async(url,options)=>{
    assert.ok(url.startsWith('https://ws.audioscrobbler.com/2.0/'))
    const params=options.body||new URL(url).searchParams
    const name=params.get('method')
    assert.match(params.get('api_sig'),/^[a-f0-9]{32}$/)
    assert.ok(!params.toString().includes(secret))
    calls.push(name)
    if(name==='track.scrobble'&&offline)throw Error('offline')
    return {ok:true,json:async()=>name==='auth.getToken'?{token:'valid_token'}:name==='auth.getSession'?
      {session:{name:'demo',key:'demo-session'}}:{scrobbles:{'@attr':{accepted:1,ignored:0}}}}
  }}
  service=create({...config,env:{}})
  assert.ok((await service.handle('status')).setup)
  assert.equal((await service.handle('connect',{key,secret:'invalid'})).failure,'keys')
  assert.equal(calls.length,0)
  await service.handle('register')
  assert.equal(link,'https://www.last.fm/api/account/create')
  assert.ok((await service.handle('connect',{key,secret})).pending)
  assert.ok(!fs.existsSync(path.join(dir,'lastfm.bin')))
  const linked=await service.handle('confirm')
  assert.equal(linked.name,'demo')
  assert.ok(!JSON.stringify(linked).includes(secret))
  service.stop()
  service=create({...config,env:{}})
  assert.equal((await service.handle('status')).name,'demo')
  assert.ok((await service.handle('disconnect')).setup)
  assert.ok(!fs.existsSync(path.join(dir,'lastfm.bin')))
  calls.length=0
  t.after(()=>{service?.stop();fs.rmSync(dir,{recursive:true,force:true})})
  service=create(config)
  const call=(...args)=>service.handle(...args)
  assert.equal((await call('connect')).pending,true)
  assert.ok(link.startsWith('https://www.last.fm/api/auth/?')&&!link.includes(secret))
  const state=await call('confirm')
  assert.ok(!JSON.stringify(state).includes('demo-session')&&!state.live&&!state.save)
  const entry={artist:'ユニット',track:'Test',duration:80,timestamp:920}
  assert.equal(track({...entry,track:'file:///private'},1000),undefined)
  await call('now',entry)
  assert.equal(calls.length,2)
  await call('save',true)
  const wait=async test=>{
    for(let i=0;i<100;i++){
      if(test(await call('status')))return
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.fail('queue timeout')
  }
  await call('scrobble',entry)
  await wait(r=>r.failure==='retry')
  assert.equal((await call('scrobble',entry)).queued,1)
  service.stop()
  offline=false
  service=create(config)
  assert.equal((await call('status')).queued,1)
  await call('retry')
  await wait(r=>r.queued===0)
  assert.equal(calls.filter(s=>s==='track.scrobble').length,2)
  await call('disconnect')
  assert.ok(!fs.existsSync(path.join(dir,'lastfm.bin')))
  service=create({...config,platform:'linux',storage:{...storage,getSelectedStorageBackend:()=>'basic_text'}})
  await call('connect')
  assert.equal((await call('confirm')).persistent,false)
  assert.ok(!fs.existsSync(path.join(dir,'lastfm.bin')))
})

test('contest catalog keeps credits, distinct aliases, source URLs and no duplicate works',()=>{
  const {catalog,link}=require('../src/gallery.cjs')
  const seen=new Set()
  assert.ok(catalog.length>=50)
  catalog.forEach(({works,drive,season},g)=>{
    assert.ok(link('results',g))
    assert.ok(season>=0&&season<=4)
    if(drive)assert.ok(link('archive',g).endsWith('/'+drive))
    works.forEach(([thumb,original,name,id],n)=>{
      assert.ok(name.trim()&&Number.isInteger(id))
      assert.ok(thumb||original)
      if(thumb)assert.match(thumb,/^https:\/\/(?:assets\.ppy\.sh\/|osu\.ppy\.sh\/wiki\/images\/shared\/news\/)/)
      if(original)assert.equal(link('original',g,n),original)
      assert.equal(link('artist',g,n),id>0?'https://osu.ppy.sh/users/'+id:undefined)
      assert.equal(seen.has(original||thumb),false)
      seen.add(original||thumb)
    })
  })
  assert.ok(seen.size>=836)
  const halloween=catalog.find(c=>c.year===2016&&c.title==='Halloween')
  assert.equal(halloween.works.length,10)
  assert.ok(halloween.works.some(w=>w[2]==='d o _ o b'&&w[3]===5402247&&w[4]==='keizami'))
  assert.ok(catalog.filter(c=>[2022,2023].includes(c.year)).every(c=>c.works.every(w=>w[3]>0)))
  const winter=catalog.find(c=>c.news==='2025-12-17-winter-2025-fanart-results')
  assert.ok(winter.works.some(w=>w[2]==='Dreamxiety'&&w[3]===13103233&&w[1].endsWith('KAITO%20thighs.png')))
  assert.ok(winter.works.some(w=>w[2]==='3292829622'&&w[3]===18080775))
  assert.ok(winter.works.some(w=>w[2]==='- Y u m i J i-'))
  assert.equal(link('original','__proto__',0),undefined)
  const form=new URL(link('report',0,0))
  assert.equal(form.origin+form.pathname,'https://github.com/tohrumeow/osu-wave/issues/new')
  assert.ok(form.searchParams.get('body').includes(link('results',0)))
  assert.ok(form.searchParams.get('title').includes(catalog[0].works[0][2]))
  assert.equal(link('report',0,'__proto__'),undefined)
  assert.equal(link('https://invalid.example/',0,0),undefined)
  assert.equal(link('artist',0,'constructor'),undefined)
})
const uploaded={name:'osu-wave.exe',state:'uploaded',created_at:'2026-03-10T09:00:00Z',digest:'sha256:'+'1'.repeat(64)}
const published={tag_name:'v1.0',assets:[uploaded],body:'- **Collections**'}
const localBuild={version:'1.0.0',builtAt:Date.parse('2026-03-10T08:00:00Z')}
test('only a verified release can trigger one silent update notification with a fixed destination',()=>{
  const {createUpdateAlerts}=require('../src/updates.cjs')
  const {EventEmitter}=require('node:events')
  for(const platform of ['win32','darwin','linux']){
    const tray=new EventEmitter()
    let shown=0,opened=0,click
    tray.displayBalloon=options=>{
      assert.equal(options.noSound,true)
      assert.equal(options.respectQuietTime,true)
      assert.ok(options.title.includes('v2.01'))
      assert.ok(!options.content.includes('evil'))
      click=()=>tray.emit('balloon-click')
      shown++
    }
    class Notification extends EventEmitter{
      static isSupported(){return true}
      constructor(options){
        super()
        assert.ok(options.silent&&options.title.includes('v2.01'))
        assert.ok(!options.body.includes('evil'))
      }
      show(){click=()=>this.emit('click');shown++}
      close(){this.emit('close')}
    }
    const alerts=createUpdateAlerts({platform,tray,Notification,tr:k=>k,open:()=>{opened++}})
    const release={status:'available',revision:'right',tag:'v2.01',notes:{en:['evil']}}
    assert.equal(alerts.notify('right'),false)
    alerts.remember(release)
    assert.equal(alerts.notify('wrong'),false)
    assert.equal(alerts.notify('right'),true)
    assert.equal(alerts.notify('right'),false)
    assert.equal(shown,1)
    assert.equal(opened,0)
    click()
    assert.equal(opened,1)
    alerts.remember({status:'current'})
    click()
    assert.equal(opened,1)
    alerts.remember({...release,revision:'next'})
    assert.equal(alerts.notify('next'),true)
    assert.equal(shown,2)
  }
})
test('public version numbers progress from v1.01 to v1.10 before a major v2.0',async()=>{
  assert.deepEqual(['1.0.0','1.1.0','1.2.0','1.9.0','1.10.0','2.0.0','2.1.0'].map(releaseTag),
    ['v1.0','v1.01','v1.02','v1.09','v1.10','v2.0','v2.01'])
  for(const [installed,tag_name] of [['1.0.0','v1.01'],['1.1.0','v1.02'],['1.9.0','v1.10'],['1.10.0','v2.0']]){
    const result=await compareRelease({...published,tag_name},{version:installed})
    assert.equal(result.status,'available')
    assert.equal(result.tag,tag_name)
    assert.equal(result.sameVersion,false)
  }
  assert.equal((await compareRelease({...published,tag_name:'v1.01'},{version:'1.1.0'})).status,'current')
})
test('updates: compare release numbers, not strings, and wait for an uploaded executable',async()=>{
  const check=(tag_name,other={})=>compareRelease({...published,tag_name,...other},{version:'1.9.9'})
  assert.equal((await check('v1.10')).status,'available')
  assert.equal((await check('v1.9.10')).status,'available')
  for(const tag of ['v0.12','v1.9','1.9.9'])assert.equal((await check(tag)).status,'current')
  for(const other of [{draft:true},{prerelease:true},{assets:[]},{assets:[{...uploaded,state:'starter'}]},{assets:[{...uploaded,name:'backup.exe'}]}]){
    assert.equal((await check('v2.0',other)).status,'unavailable')
  }
  assert.equal((await check('v1.10-beta')).status,'unavailable')
})
test('updates: detect new same-tag portable builds, ignore identical uploads and older builds',async()=>{
  const check=(hash,build=localBuild)=>compareRelease(published,build,async()=>hash)
  assert.equal((await check(uploaded.digest)).status,'current')
  const next=await check('other')
  assert.equal(next.status,'available')
  assert.equal(next.tag,'v1.0')
  assert.equal(next.sameVersion,true)
  assert.deepEqual(next.notes.default,['Collections'])
  assert.equal((await check('other',{...localBuild,builtAt:Date.parse(uploaded.created_at)+1})).status,'current')
  assert.equal((await compareRelease(published,localBuild)).status,'current')
  assert.equal((await compareRelease({...published,assets:[{...uploaded,digest:null}]},localBuild,async()=>'other')).status,'unavailable')
})
test('updates: localize, limit and strip links from release summaries',()=>{
  const body="## What's new\n- **New** [playlists](https://example.com)\n- Second\n- Third\n- Fourth\n- Fifth\n## Что нового\n- Коллекции\n## 更新内容\n- 更新\n## Download\nIgnore"
  assert.deepEqual(notes(body),{en:['New playlists','Second','Third','Fourth'],ru:['Коллекции'],ja:['更新']})
  assert.deepEqual(notes(null),{})
  assert.deepEqual(notes('<!-- test -->\n<img src=x>'),{})
  assert.ok(notes('x'.repeat(400)).default[0].length<=154)
})
test('updates: coalesce requests, recover offline, check the portable hash locally',async()=>{
  let calls=0
  const check=createChecker(localBuild,__filename,async(url,options)=>{
    assert.equal(url,'https://api.github.com/repos/tohrumeow/osu-wave/releases/latest')
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    if(++calls===1)throw Error('offline')
    const digest='sha256:'+require('node:crypto').createHash('sha256').update(fs.readFileSync(__filename)).digest('hex')
    return {ok:true,json:async()=>({...published,assets:[{...uploaded,digest}]})}
  })
  const first=check()
  assert.equal(first,check())
  assert.equal((await first).status,'unavailable')
  assert.equal((await check()).status,'current')
  assert.equal(calls,2)
})
test('stable: group difficulties, skip missing files and paths outside the map',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'beatloop-test-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const folder=path.join(root,'Songs','123')
  fs.mkdirSync(folder,{recursive:true})
  const put=(name,data='')=>fs.writeFileSync(path.join(folder,name),data)
  put('audio file.mp3')
  put('фон.jpg')
  put('../outside.mp3')
  for(const [i,name] of ['audio file.mp3','audio file.mp3','missing.mp3','../outside.mp3'].entries()){
    put(i+'.osu','[General]\r\nAudioFilename: '+name+'\r\n[Metadata]\r\nTitle:Звук\r\nArtist:Artist\r\nCreator:me\r\n[Events]\r\n0,0,"фон.jpg",0,0')
  }
  const {tracks,errors}=scan([root,path.join(root,'Songs')])
  assert.deepEqual(errors,[])
  assert.ok(tracks[0].added>0)
  assert.ok(['0.osu','1.osu'].includes(path.basename(tracks[0].map)))
  assert.ok(Number.isFinite(tracks[0].audioModified))
  assert.deepEqual(tracks.map(({added,map,charts,audioModified,...track})=>track),[{audio:path.join(folder,'audio file.mp3'),audioBytes:0,cover:path.join(folder,'фон.jpg'),title:'Звук',artist:'Artist',mapper:'me',source:'stable'}])
})
test('unavailable folders return warnings',()=>assert.equal(scan(['missing-example-folder']).errors.length,1))

const {distinctRoots,discover}=require('../src/sources.cjs')
test('find game folders in standard locations without reconnecting known sources',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'wave-Поиск папок-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const appData=path.join(home,'config'),lazer=path.join(appData,'osu')
  const data=path.join(home,'user data'),custom=path.join(data,'osu')
  const stable=path.join(home,'osu!','Songs'),env={LOCALAPPDATA:home,XDG_DATA_HOME:data}
  const params={appData,home,env}
  for(const p of [stable,lazer,custom])fs.mkdirSync(p,{recursive:true})
  assert.deepEqual(discover({...params,platform:'darwin'}),[])
  for(const p of [lazer,custom])fs.writeFileSync(path.join(p,'client.realm'),'')
  const game={root:lazer,type:'lazer'}
  assert.deepEqual(discover({...params,platform:'darwin'}),[game])
  assert.deepEqual(discover({...params,platform:'win32',env:{}}),[game])
  assert.deepEqual(discover({...params,platform:'win32'}),[game,{root:stable,type:'stable'}])
  assert.deepEqual(discover({...params,platform:'win32'},[lazer,stable.toUpperCase()]),[])
  assert.deepEqual(discover({...params,platform:'linux'},[lazer]),[{root:custom,type:'lazer'}])
  assert.deepEqual(discover({...params,platform:'linux',appData:data}),[{root:custom,type:'lazer'}])
  const imports=path.join(home,'OWC')
  assert.deepEqual(distinctRoots([path.dirname(stable),stable,path.join(lazer,'files'),lazer,imports,path.join(imports,'123'),null,'relative'],imports),[stable,lazer])
})

test('Windows finds stable with redirected environment, moved installation and custom Songs preference',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'wave-discovery-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const normal=path.join(home,'AppData','Local','osu!','Songs')
  const game=path.join(home,'Other drive','osu!'),music=path.join(home,'Моя музыка')
  for(const p of [normal,game,music])fs.mkdirSync(p,{recursive:true})
  const options={home,appData:home,env:{LOCALAPPDATA:path.join(home,'redirected'),USERNAME:'User'},platform:'win32'}
  assert.deepEqual(discover(options),[{type:'stable',root:normal}])
  const cfg=path.join(game,'osu!.User.cfg')
  fs.writeFileSync(cfg,'Other = ignored\r\nBeatmapDirectory = '+path.relative(game,music)+'\r\n')
  const detected=discover({...options,installations:[game,game]},[normal])
  assert.deepEqual(detected,[{type:'stable',root:music}])
  fs.writeFileSync(cfg,'BeatmapDirectory = '+path.parse(game).root)
  assert.deepEqual(discover({...options,installations:[game]},[normal]),[])
})

function writeCollections(root,rows){
  const int=n=>{const b=Buffer.alloc(4);b.writeInt32LE(n);return b}
  const str=s=>{
    const bytes=Buffer.from(s),length=[]
    let n=bytes.length
    while(n>=128){length.push((n&127)|128);n>>>=7}
    return Buffer.concat([Buffer.from([11,...length,n]),bytes])
  }
  const data=[int(20250808),int(rows.length)]
  for(const [name,hashes] of rows)data.push(str(name),int(hashes.length),...hashes.map(str))
  fs.writeFileSync(path.join(root,'collection.db'),Buffer.concat(data))
}

test('stable: read collections beside Songs, match raw bytes, keep order and distinct audio',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wave-collections-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const songs=path.join(root,'Songs'),folder=path.join(songs,'123')
  fs.mkdirSync(folder,{recursive:true})
  const add=(name,audio)=>{
    const data=Buffer.from('\ufeffosu file format v14\r\n[General]\r\nAudioFilename: '+audio+'\r\n[Metadata]\r\nVersion:'+name+'\r\n')
    fs.writeFileSync(path.join(folder,audio),'')
    fs.writeFileSync(path.join(folder,name+'.osu'),data)
    return require('node:crypto').createHash('md5').update(data).digest('hex')
  }
  const normal=add('01','a.mp3'),hard=add('02','a.mp3'),other=add('03','b.ogg')
  const name='音楽'.repeat(24)
  writeCollections(root,[[name,[other,hard.toUpperCase(),normal,'e'.repeat(32)]],['+DT',[hard]],['Empty',[]]])
  const {collections,errors,warnings}=scan([root,songs])
  assert.deepEqual(errors,[])
  assert.deepEqual(warnings,[])
  assert.deepEqual(collections.map(c=>[c.name,c.source,c.missing,c.songs.map(f=>path.basename(f))]),[
    [name,'stable',1,['b.ogg','a.mp3']],['+DT','stable',0,['a.mp3']],['Empty','stable',0,[]]])
  fs.writeFileSync(path.join(root,'collection.db'),Buffer.from([1,0,0,0,1,0,0,0,11,255,255,255,255,255]))
  const damaged=scan([songs])
  assert.equal(damaged.warnings.length,1)
  assert.equal(damaged.tracks.length,2)
})

const watchLibrary=require('../src/watch.cjs')
const createLibrary=require('../src/library.cjs')
test('folder diagnostics survive a cache restore, disk disconnect and recovery',async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'wave-folders-'))
  const root=path.join(temp,'Songs'),map=path.join(root,'map'),offline=path.join(temp,'offline')
  const cache=path.join(temp,'cache.json')
  const library=createLibrary(()=>{},roots=>roots.map(p=>scan([p])),()=>()=>{})
  t.after(()=>{library.close();fs.rmSync(temp,{recursive:true,force:true})})
  fs.mkdirSync(map,{recursive:true})
  fs.writeFileSync(path.join(map,'song.mp3'),'untouched')
  for(const name of ['a','b'])fs.writeFileSync(path.join(map,name+'.osu'),'AudioFilename: song.mp3')
  fs.writeFileSync(path.join(map,'c.osu'),'AudioFilename: missing.mp3')
  const original=await library.refresh([root])
  const info=original.sourceInfo[0]
  assert.deepEqual([info.tracks,info.maps,info.type,info.skipped.audio],[1,2,'stable',1])
  await library.save([root],cache)
  await library.refresh([])
  assert.deepEqual((await library.restore([root],cache)).sourceInfo[0],info)
  fs.renameSync(root,offline)
  const cached=await library.restore([root],cache)
  assert.equal(cached.tracks.length,0)
  assert.ok(cached.offlineRoots[0].endsWith('/Songs/')&&original.tracks[0].audio.startsWith(cached.offlineRoots[0]))
  const disconnected=await library.refresh([root])
  assert.deepEqual(disconnected.offlineRoots,cached.offlineRoots)
  assert.equal(disconnected.tracks.length,0)
  const stale=disconnected.sourceInfo[0]
  assert.equal(stale.problem,'missing')
  assert.equal(stale.scanned,info.scanned)
  assert.equal(stale.tracks,1)
  assert.ok(stale.details[0].includes(root))
  fs.renameSync(offline,root)
  const recovered=await library.refresh([root])
  assert.equal(recovered.sourceInfo[0].problem,undefined)
  assert.deepEqual(recovered.offlineRoots,[])
  assert.deepEqual(recovered.tracks,original.tracks)
  assert.equal(fs.readFileSync(path.join(map,'song.mp3'),'utf8'),'untouched')
})
test('source song totals collapse rate packs but preserve the number of maps',async t=>{
  const read=()=>[{type:'lazer',errors:[],maps:7,tracks:['1.0','1.2','1.4'].map(id=>({
    audio:path.resolve(id+'.mp3'),rate:{id:'set:123'}
  }))}]
  const library=createLibrary(()=>{},read,()=>()=>{})
  t.after(library.close)
  const data=await library.refresh(['lazer'])
  assert.deepEqual([data.sourceInfo[0].tracks,data.sourceInfo[0].maps,data.tracks.length],[1,7,3])
})
test('disconnecting a folder updates the library without rescanning other sources',async t=>{
  const reads=[]
  const library=createLibrary(()=>{},roots=>{
    reads.push(roots)
    return roots.map(root=>({tracks:[{audio:path.resolve(root,'song.mp3')}],errors:[]}))
  },()=>()=>{})
  t.after(library.close)
  await library.refresh(['a'])
  const both=await library.refresh(['a','b'],true)
  assert.equal(both.tracks.length,2)
  const remaining=await library.refresh(['b'],true)
  assert.deepEqual(remaining.roots,['b'])
  assert.equal(remaining.tracks.length,1)
  assert.equal((await library.refresh([],true)).tracks.length,0)
  assert.equal(await library.refresh([],true),undefined)
  assert.deepEqual(reads,[['a'],['b']])
})

test('stable: watch collection-only changes outside Songs',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wave-collections-watch-'))
  const songs=path.join(root,'Songs')
  fs.mkdirSync(songs)
  writeCollections(root,[])
  const change=Promise.withResolvers()
  const stop=watchLibrary(songs,change.resolve,{quiet:30,poll:55})
  t.after(()=>{stop();fs.rmSync(root,{recursive:true,force:true})})
  await new Promise(resolve=>setTimeout(resolve,150))
  writeCollections(root,[['+HD',[]]])
  const limit=setTimeout(()=>change.reject(Error('collection change not detected')),3000)
  t.after(()=>clearTimeout(limit))
  assert.equal(await change.promise,songs)
})

test('collection snapshots keep sources separate and survive an interrupted collection.db write',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-collection-cache-'))
  const roots=['lazer','stable'],cache=path.join(dir,'index.json')
  let writing=false
  const read=async sources=>sources.map(source=>{
    const audio=path.join(dir,source,'test #1.mp3')
    return {tracks:[{audio}],errors:[],warnings:writing?['partial']:[],
      collections:writing?[]:[{id:source,name:'DT',source,count:1,missing:0,songs:[audio]}]}
  })
  const library=createLibrary(()=>{},read,()=>()=>{})
  t.after(()=>{library.close();fs.rmSync(dir,{recursive:true,force:true})})
  const first=await library.refresh(roots)
  assert.equal(first.collections.length,2)
  assert.deepEqual(first.collections.map(c=>c.songs[0]),first.tracks.map(t=>t.audio))
  assert.match(first.tracks[0].audio,/%20%23/)
  await library.save(roots,cache)
  assert.deepEqual((await library.restore(roots,cache)).collections,first.collections)
  writing=true
  const retry=await library.refresh(roots,true,'stable')
  assert.deepEqual(retry.collections,first.collections)
  assert.deepEqual(retry.errors,['partial'])
  writing=false
  assert.deepEqual((await library.refresh(['lazer'])).collections,[first.collections[0]])
})

for(const type of ['stable','lazer']){
  test(type+': notify once for a burst of file writes and stop when disconnected',async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'beatloop-watch-'))
    const sub=path.join(root,type==='stable'?'Songs':'files')
    const db=path.join(root,'client.realm')
    fs.mkdirSync(sub)
    if(type==='lazer')fs.writeFileSync(db,'')
    let changes=0
    const stop=watchLibrary(root,()=>changes++,{quiet:80,maxWait:500})
    t.after(()=>{stop();fs.rmSync(root,{recursive:true,force:true})})
    const write=()=>{
      if(type==='lazer')fs.appendFileSync(db,'import')
      else fs.appendFileSync(path.join(sub,'map.osu'),'[General]')
    }
    write()
    write()
    const wait=ms=>new Promise(r=>setTimeout(r,ms))
    for(let i=0;i<30 && !changes;i++)await wait(50)
    assert.equal(changes,1)
    if(type==='lazer'){
      fs.writeFileSync(path.join(sub,'hash'),'audio')
      await wait(250)
      assert.equal(changes,2)
    }
    stop()
    write()
    await wait(200)
    assert.equal(changes,type==='lazer'?2:1)
  })
}

test('sync only dirty sources, retain tracks during read failure, clean up removed folders',async t=>{
  const roots=['lazer','stable']
  const callbacks=new Map()
  let failed=false,reads
  const library=createLibrary(()=>{}, async changed=>{
    reads=changed
    return changed.map(root=>failed ? {errors:['locked']} :
      {tracks:[{audio:path.resolve(root,'song.mp3')}],errors:[]})
  },(root,mark)=>{
    callbacks.set(root,()=>mark(root))
    return ()=>callbacks.delete(root)
  })
  t.after(library.close)
  const initial=await library.refresh(roots)
  assert.equal(initial.tracks.length,2)
  assert.equal(await library.refresh(roots,true),undefined)
  callbacks.get('lazer')()
  failed=true
  const retry=await library.refresh(roots,true)
  assert.deepEqual(reads,['lazer'])
  assert.deepEqual(retry.tracks,initial.tracks)
  assert.deepEqual(retry.errors,['locked'])
  failed=false
  assert.equal((await library.refresh(['stable'])).tracks.length,1)
  assert.equal(callbacks.has('lazer'),false)
})
test('lazer: import from a live synthetic Realm while it stays open',{timeout:20000},async t=>{
  const {fork}=require('node:child_process')
  const {once}=require('node:events')
  const fixture=fork(path.join(__dirname,'fixture.cjs'))
  const waitForChange=Promise.withResolvers()
  const library=createLibrary(waitForChange.resolve)
  t.after(()=>{
    library.close()
    if(fixture.connected)fixture.disconnect()
  })
  const [root]=await Promise.race([
    once(fixture,'message'),
    once(fixture,'exit').then(()=>{throw Error('Fixture stopped early')})
  ])
  const empty=await library.refresh([root])
  assert.deepEqual(empty.errors,[])
  assert.equal(empty.tracks.length,0)
  fixture.send('add')
  await waitForChange.promise
  const result=await library.refresh([root],true)
  assert.deepEqual(result.errors,[])
  assert.equal(result.tracks.length,1)
  assert.equal(result.tracks[0].title,'Fixture')
  assert.equal(result.tracks[0].audioBytes,0)
  assert.ok(result.tracks[0].added>0)
  assert.deepEqual(result.collections.map(c=>[c.name,c.count,c.missing,c.songs]),[
    ['+HD',1,0,[result.tracks[0].audio]],['+NM',3,1,[result.tracks[0].audio]]])
})
const {placement,contentBox}=require('../src/taskbar.cjs')
const {parseTiming,nextHit}=require('../src/nightcore.js')

test('Windows icon frames have a transparent surround, dark disc, white play symbol and pink rim',()=>{
  const bitmap=require('../scripts/mark.cjs')
  for(const size of [16,20,24,32,40,48,64,128,256]){
    const bytes=bitmap(size)
    assert.equal(bytes.length,size*size*4)
    assert.equal(bytes[3],0)
    let pink=0,disc=0,white=0
    for(let i=0;i<bytes.length;i+=4){
      const [b,g,r,a]=bytes.subarray(i,i+4)
      if(a>180 && r>b && b>g && r-g>40)pink++
      if(a===255 && Math.max(r,g,b)<90)disc++
      if(a===255 && Math.min(r,g,b)>240)white++
    }
    // Snow has a small white play mark inside a pink record label.
    const center=size*size*2
    const label=center+Math.floor(size*.37)*4
    assert.ok(Math.min(...bytes.subarray(center+size*2,center+size*2+3))>240)
    assert.ok(bytes[label+2]-bytes[label+1]>60 && bytes[label]>bytes[label+1])
    assert.ok(pink>size*size*.15 && disc>size*size*.4 && white>size*size*.01)
  }
})

test('taskbar uses space left of the notification area and fits smaller gaps',()=>{
  const display={bounds:{x:0,y:0,width:1920,height:1080},workArea:{x:0,y:0,width:1920,height:1032}}
  assert.deepEqual(placement(display,{x:1181,y:1032,width:513,height:48}),
    {x:1524,y:1040,width:162,height:32})
  assert.equal(placement(display,{x:1440,y:1032,width:150,height:48}).width,134)
  const short=placement({...display,workArea:{...display.workArea,height:1050}},{x:1181,y:1050,width:513,height:30})
  assert.equal(short.height,26)
  assert.equal(short.y,1052)
  for(const gap of [null,{x:1630,y:1032,width:120,height:48}]){
    assert.equal(placement(display,gap),null)
  }
})
test('capsule sizes and positions always stay inside the available taskbar gap',()=>{
  const display={bounds:{x:0,y:0,width:1920,height:1080},workArea:{x:0,y:0,width:1920,height:1032}}
  const gap={x:1181,y:1032,width:513,height:48}
  assert.deepEqual(placement(display,gap,{size:'small',position:0}),{x:1189,y:1042,width:128,height:28})
  assert.deepEqual(placement(display,gap,{size:'large',position:50}),{x:1337,y:1037,width:202,height:38})
  assert.deepEqual(placement(display,gap,{size:'large',position:100}),{x:1484,y:1037,width:202,height:38})
  for(const size of ['small','normal','large']){
    for(const position of [-50,0,20,60,100,150]){
      for(const width of [129,130,165,177,200,500]){
        const r=placement(display,{...gap,width},{size,position})
        if(width<130)assert.equal(r,null)
        else assert.ok(r.x>=gap.x+8&&r.x+r.width<=gap.x+width-8&&r.width>=114)
      }
    }
  }
})
test('invalid saved capsule preferences fall back to the original style',()=>{
  const view=require('../src/capsule.js')
  const defaults={size:'normal',theme:'cover',color:'#584873',position:100,align:'right'}
  assert.deepEqual(view.read(null),defaults)
  assert.deepEqual(view.read({size:'constructor',theme:'unknown',color:'url(a)',position:Infinity}),defaults)
  assert.deepEqual(view.read({size:'small',theme:'custom',color:'#123ABC',position:-1}),
    {size:'small',theme:'custom',color:'#123ABC',position:0,align:'free'})
  assert.equal(view.read({align:'center',position:30}).position,50)
  assert.equal(view.read({align:'free',position:30}).position,30)
  assert.equal(view.read({align:'left'}).position,0)
})
test('dragging a cover moves only the capsule and a normal click still opens the library',()=>{
  const {drag}=require('../src/capsule.js')
  let clicked=true
  const moves=[]
  const handle={setPointerCapture(){},hasPointerCapture:()=>true,addEventListener:(_,capture)=>handle.click=capture}
  drag(handle,()=>({travel:200,position:80}),p=>moves.push(p))
  const down=()=>handle.onpointerdown({screenX:600,button:0,isPrimary:true})
  const up=()=>{
    handle.onlostpointercapture()
    clicked=true
    handle.click({detail:1,preventDefault:()=>{clicked=false},stopImmediatePropagation(){}})
  }
  down()
  handle.onpointermove({screenX:480})
  handle.onpointermove({screenX:220})
  up()
  assert.deepEqual(moves,[20,0])
  assert.equal(clicked,false)
  down()
  handle.onpointermove({screenX:603})
  up()
  assert.equal(clicked,true)
  assert.deepEqual(moves,[20,0])
})
test('visible capsule stays centred between the desktop and screen edge at different scales',()=>{
  for(const height of [30,39,40,47,48,60]){
    const display={bounds:{x:0,y:0,width:1536,height:864},workArea:{x:0,y:0,width:1536,height:864-height}}
    const gap={x:915,y:864-height,width:389,height}
    const target=placement(display,gap)
    for(const host of [target,{x:target.x-4,y:target.y-5,width:target.width+8,height:target.height+7}]){
      const rect=contentBox(target,host)
      assert.equal(host.x+rect.left+rect.width,gap.x+gap.width-8)
      assert.ok(Math.abs(host.y+rect.top+rect.height/2-(gap.y+height/2))<=.5)
    }
  }
})
test('NC skips inherited points, resets on tempo changes and follows seeks',()=>{
  const grid=parseTiming('[TimingPoints]\r\n100,500,4,0,0,100,1,0\r\n200,-50,4,0,0,90,0,0\r\n1500,250,3,1,0,90,1,0\r\n[HitObjects]\r\n50,60,1')
  assert.equal(grid.length,2)
  assert.deepEqual(nextHit(grid,0),{time:100,kick:true,crash:true})
  assert.deepEqual(nextHit(grid,101),{time:600,kick:false,crash:false})
  assert.deepEqual(nextHit(grid,1300),{time:1500,kick:true,crash:true})
  assert.deepEqual(nextHit(grid,2250),{time:2250,kick:true,crash:false})
  assert.deepEqual(nextHit(grid,4500),{time:4500,kick:true,crash:true})
  assert.equal(nextHit([],0),undefined)
})
test('warm start loads saved tracks, respects folder changes and reconciles new imports',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'beatloop-index-'))
  const file=path.join(dir,'library.json')
  let title='First'
  const open=()=>createLibrary(()=>{},async()=>[{errors:[],tracks:[{audio:path.join(dir,'x.mp3'),title}]}],()=>()=>{})
  const first=open(),second=open()
  t.after(()=>{first.close();second.close();fs.rmSync(dir,{recursive:true,force:true})})
  assert.equal(await first.restore([dir],file),undefined)
  await first.refresh([dir])
  await first.save([dir],file)
  assert.equal(await second.restore([],file),undefined)
  title='Changed'
  assert.equal((await second.restore([dir],file)).tracks[0].title,'First')
  assert.equal((await second.refresh([dir])).tracks[0].title,'Changed')
})

test('importing another OWC map only rescans the download folder',async t=>{
  const reads=[]
  const library=createLibrary(()=>{},async roots=>{
    reads.push(roots)
    return roots.map(()=>({tracks:[],errors:[]}))
  },()=>()=>{})
  t.after(()=>library.close())
  await library.refresh(['lazer','stable'],false)
  const folders=['lazer','stable','OWC']
  await library.refresh(folders,true,'OWC')
  await library.refresh(folders,true,'OWC')
  assert.deepEqual(reads,[['lazer','stable'],['OWC'],['OWC']])
})

test('OWC catalogue preserves stages, tournament slots, map IDs and custom songs',()=>{
  const {rows,packs}=require('../src/owc.json')
  assert.equal(new Set(rows.map(t=>t.year)).size,17)
  assert.ok(rows.every(t=>t.title && t.mapId>0 && t.setId>0 && t.stage && t.slot>0))
  assert.deepEqual([...new Set(rows.map(t=>t.mod))],['NM','HD','HR','DT','FM','TB'])
  assert.equal(rows.filter(t=>t.year===2026).length,127)
  assert.ok(rows.filter(t=>t.custom).length>=75)
  const tb=rows.find(t=>t.year===2026 && t.stage==='Grand Finals' && t.mod==='TB')
  assert.equal(tb.setId,2665984)
  assert.equal(tb.custom,true)
  assert.ok(rows.find(t=>t.setId===2658340).custom)
  assert.equal(Object.keys(packs).length,28)
  assert.equal(rows.filter(t=>packs[t.year+' '+t.stage]).length,492)
  for(const url of Object.values(packs))assert.equal(new URL(url).origin,'https://packs.ppy.sh')
})

test('shortcuts accept standalone keys and validate native accelerators separately',()=>{
  const {defaults,valid,accelerator}=require('../src/shortcuts.js')
  const combos=Object.values(defaults)
  assert.equal(combos.length,new Set(combos).size)
  assert.ok(combos.every(valid))
  for(const key of ['','Alt+Ctrl+9','Ctrl+Alt+1+2','F99','Ctrl+','unknown','ShiftLeft'])assert.equal(valid(key),false)
  assert.equal(accelerator({code:'KeyD',ctrlKey:true,altKey:true}),'Ctrl+Alt+D')
  assert.equal(accelerator({code:'ArrowLeft',ctrlKey:true,shiftKey:true}),'Ctrl+Shift+Left')
  for(const [code,key] of Object.entries({Space:'Space',PageUp:'PageUp',PageDown:'PageDown',KeyA:'A',
    Digit2:'2',Home:'Home',End:'End',Insert:'Insert',Tab:'Tab',Delete:'Delete',Enter:'Enter',Escape:'Escape',
    ArrowDown:'Down',Slash:'/',Semicolon:';',NumpadAdd:'numadd',Numpad8:'num8',Backspace:'Backspace',
    AudioVolumeMute:'VolumeMute',MediaTrackNext:'MediaNextTrack',F24:'F24'})){
    assert.equal(accelerator({code}),key)
    assert.ok(valid(key))
    assert.ok(valid(accelerator({code,shiftKey:true})))
  }
  assert.equal(accelerator({code:'ControlLeft'}),'')
  assert.equal(accelerator({code:'Unidentified'}),'')
  assert.equal(accelerator({code:'NumpadEnter'}),'NumpadEnter')
  assert.equal(accelerator({code:'PageUp',metaKey:true}),'Super+PageUp')
})
test('typing keys can be kept local while Page Up works in the background',()=>{
  const {typing,format}=require('../src/shortcuts.js')
  for(const key of ['A','Shift+A','Space','Tab','Backspace','Shift+5','num2',';'])assert.ok(typing(key))
  for(const key of ['PageUp','PageDown','MediaNextTrack','Ctrl+Alt+D','F3'])assert.equal(typing(key),false)
  assert.equal(format('PageUp'),'Page Up')
  assert.equal(format('Ctrl+PageDown'),'Ctrl + Page Down')
})
test('library and tray can switch languages while retaining original track names',()=>{
  const {tr,setLanguage}=require('../src/i18n.js')
  for(const [code,expected] of [['ja','ライブラリ'],['en','Library'],['invalid','Библиотека']]){
    setLanguage(code)
    assert.equal(tr('Библиотека'),expected)
    assert.equal(tr('A Capriccio in Blue'),'A Capriccio in Blue')
  }
})

test('desktop reads only bounded, verified archive entries for legacy files and skins',async()=>{
  const packs=require('../src/packs.cjs')
  assert.deepEqual(Object.keys(packs),['readEntry'])
  const entry={uncompressedSize:1,compressedSize:1,isEncrypted:()=>false,crc32:0}
  const archive={openReadStreamPromise:async()=>[Buffer.from('x')]}
  await assert.rejects(packs.readEntry(archive,entry,0),/size/)
  await assert.rejects(packs.readEntry(archive,entry,1),/crc/)
})

test('stable exposes the identifiers used for matching tournament tracks',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-owc-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const folder=path.join(dir,'123')
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(folder,'audio.mp3'),'')
  fs.writeFileSync(path.join(folder,'map.osu'),'[General]\nAudioFilename: audio.mp3\n[Metadata]\nBeatmapID:456\nBeatmapSetID:123\n')
  const {tracks}=scan([dir])
  assert.equal(tracks[0].mapId,456)
  assert.equal(tracks[0].setId,123)
})
test('login is opt-in, preserves the launcher path and view, and reports blocked startup',t=>{
  const {create,flag}=require('../src/startup.cjs')
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'wave-login-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  let last,seen
  const stub={isPackaged:true,getPath:()=>home,setLoginItemSettings:v=>{last=v},
    getLoginItemSettings:options=>{seen=options;return {openAtLogin:last?.openAtLogin,executableWillLaunchAtLogin:false}}}
  const file=path.join(home,'portable release.exe')
  fs.writeFileSync(file,'placeholder')
  const login=create(stub,file,'win32','child.exe',[])
  assert.equal(login.atLogin(),undefined)
  assert.equal(login.read().enabled,false)
  assert.equal(last,undefined)
  assert.equal(login.write(true,'bad').error,true)
  assert.equal(last,undefined)
  assert.equal(login.write(true,'bar').pending,true)
  assert.deepEqual(seen,{path:file,args:[flag]})
  assert.equal(last.path,file)
  assert.equal(create(stub,file,'win32','child.exe',[flag]).atLogin(),'bar')
  assert.equal(login.write(false,'bar').enabled,false)
  assert.equal(last.openAtLogin,false)
  const mac=create({...stub,getLoginItemSettings:()=>({wasOpenedAtLogin:true,openAtLogin:true})},null,'darwin')
  assert.equal(mac.atLogin(),'full')
  assert.equal(mac.write(true,'bar').error,true)
  assert.equal(mac.write(true,'mini').view,'mini')
  assert.equal(mac.atLogin(),'mini')
  assert.equal(create({...stub,isPackaged:false},null,'win32').read().supported,false)
})
test('Windows tracks its named Run entry even when Electron reports openAtLogin=false',t=>{
  const {create,flag}=require('../src/startup.cjs')
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'wave-login-win-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const file=path.join(home,'osu!wave V2.0.exe')
  fs.writeFileSync(file,'placeholder')
  const entry={scope:'user',name:'osu!wave',path:file.toUpperCase(),args:[],enabled:true}
  const other=[{...entry,scope:'machine'},{...entry,name:'another app'},{...entry,path:file+'.old'}]
  let own={...entry},writes=0
  const app={isPackaged:true,getPath:()=>home,
    getLoginItemSettings:()=>({openAtLogin:false,executableWillLaunchAtLogin:true,
      launchItems:own?[...other,own]:other}),
    setLoginItemSettings:options=>{
      assert.deepEqual(options,{path:file,args:[flag],name:'osu!wave',openAtLogin:!own})
      writes++
      own=options.openAtLogin?{...entry}:null
    }}
  const login=create(app,file,'win32','child.exe',[])
  assert.deepEqual(login.read(),{supported:true,view:'full',enabled:true,pending:false})
  assert.equal(login.write(true,'mini').view,'mini')
  assert.equal(writes,0)
  own.enabled=false
  assert.equal(login.read().pending,true)
  assert.deepEqual(login.write(false,'mini'),{supported:true,view:'mini',enabled:false,pending:false})
  assert.deepEqual(login.write(true,'bar'),{supported:true,view:'bar',enabled:true,pending:false})
  assert.equal(create(app,file,'win32','child.exe',[flag]).atLogin(),'bar')
  assert.equal(writes,2)
  own=null
  app.setLoginItemSettings=()=>{}
  assert.equal(login.write(true,'full').error,true)
})
test('Linux login entry stays in the test config, escapes paths and protects unrelated files',t=>{
  const {create,flag,entry}=require('../src/startup.cjs')
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'wave-desktop-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const file=path.join(home,'autostart','osu-wave.desktop')
  const app={isPackaged:true,getPath:()=>home}
  const exe='/Music apps/50% $song/osu-wave'
  const login=create(app,null,'linux',exe,[flag])
  assert.equal(login.read().enabled,false)
  assert.equal(fs.existsSync(file),false)
  assert.equal(login.write(true,'mini').enabled,true)
  assert.ok(fs.readFileSync(file,'utf8').includes('Exec="/Music apps/50%% \\\\$song/osu-wave" --wave-login'))
  assert.equal(login.atLogin(),'mini')
  assert.ok(!login.write(false,'full').enabled)
  assert.equal(fs.existsSync(file),false)
  fs.writeFileSync(file,'unrelated')
  assert.equal(login.write(true,'full').error,true)
  assert.equal(fs.readFileSync(file,'utf8'),'unrelated')
  assert.throws(()=>entry('/test\nInjected=x'))
})
test('beatmap hitsounds follow timing, inherited velocity, edges, holds, spinner end and separate addition banks',()=>{
  const {parse}=require('../src/hitsounds.cjs')
  const text='[General]\r\nMode:0\r\n[Difficulty]\r\nSliderMultiplier:1.5\r\n[TimingPoints]\r\n0,500,4,2,2,65,1,0\r\n500,-50,4,1,3,80,0,0\r\n[HitObjects]\r\n'+
    '0,0,250,1,10,0:3:0:0:\n0,0,1000,2,0,L|100:0,2,300,0|8|4,0:0|3:2|2:2,0:0:1:50:\n'+
    '0,0,2200,8,2,2500,0:0:0:0:\n0,0,2700,128,0,2890:1:2:0:80:custom.wav'
  const {events,sounds}=parse(text)
  assert.deepEqual(events.map(([pos,v])=>[pos,v]),[[250,65],[1000,50],[1500,50],[2000,50],[2500,80],[2700,80]])
  const names=i=>events[i][2].map(n=>sounds[n].bank+'-'+sounds[n].kind)
  assert.deepEqual(names(0),['soft-normal','drum-whistle','drum-clap'])
  assert.deepEqual(names(2),['drum-normal','soft-clap'])
  assert.deepEqual(names(3),['soft-normal','soft-finish'])
  assert.equal(sounds[events[5][2][0]].filename,'custom.wav')
  const mania=parse('[General]\nMode:3\n[HitObjects]\n0,0,25,1,8,0:0:0:0:')
  assert.equal(mania.sounds.length,1)
  assert.equal(mania.sounds[0].kind,'clap')
})
test('skin sounds fill gaps in all four modes while mapped samples keep precedence',async t=>{
  const {pathToFileURL:url}=require('node:url')
  const {installed,load}=require('../src/hitsounds.cjs')
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wave-skin-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const dir=path.join(root,'Songs','one'),skin=path.join(root,'Skins','雪')
  fs.mkdirSync(dir,{recursive:true})
  fs.mkdirSync(skin,{recursive:true})
  for(const name of ['soft-hitnormal.WAV','drum-hitclap.ogg','drum-hitwhistle.mp3','other.wav'])fs.writeFileSync(path.join(skin,name),'')
  fs.writeFileSync(path.join(dir,'drum-hitclap2.wav'),'')
  const skins=await installed([root,path.join(root,'Songs')])
  assert.deepEqual([...skins.keys()],['雪'])
  const choice=skins.get('雪')
  assert.equal(choice.size,3)
  const file=path.join(dir,'test.osu')
  const song={map:url(file).href,charts:[{file:'test.osu'}]}
  for(let mode=0;mode<4;mode++){
    const event=mode===3?'128,11,220:2:3:2:0:':'1,10,2:3:2:0:'
    fs.writeFileSync(file,'[General]\nMode:'+mode+'\n[HitObjects]\n0,0,50,'+event)
    const hits=await load(song,0,choice)
    assert.equal(hits.events[0][0],50)
    assert.deepEqual(hits.sounds.map(s=>s.skin),[true,true,undefined])
    assert.ok(hits.sounds[0].url.endsWith('soft-hitnormal.WAV'))
    assert.ok(hits.sounds[2].url.endsWith('drum-hitclap2.wav'))
    assert.equal((await load(song,0)).sounds.filter(s=>s.url).length,1)
  }
  fs.rmSync(skin,{recursive:true})
  assert.equal((await load(song,0,choice)).sounds.filter(s=>s.url).length,1)
})
test('only the selected indexed difficulty and its safe sample files are playable',async t=>{
  const {pathToFileURL:url}=require('node:url')
  const {load}=require('../src/hitsounds.cjs')
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wave-hits-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const dir=path.join(root,'Songs','one')
  fs.mkdirSync(dir,{recursive:true})
  const text='[General]\nAudioFilename: audio.mp3\n[TimingPoints]\n0,500,4,1,2,100,1,0\n[HitObjects]\n'
  fs.writeFileSync(path.join(dir,'audio.mp3'),'')
  fs.writeFileSync(path.join(dir,'normal-hitclap2.WAV'),'')
  fs.writeFileSync(path.join(dir,'custom.wav'),'')
  fs.writeFileSync(path.join(dir,'a.osu'),text+'0,0,10,1,8,0:0:0:0:custom.wav')
  fs.writeFileSync(path.join(dir,'b.osu'),text+'0,0,20,1,0,0:0:0:0:../private.wav')
  const song=scan([root]).tracks[0]
  for(const key of ['audio','map'])song[key]=url(song[key]).href
  const hits=await load(song,song.charts.findIndex(c=>c.file==='a.osu'))
  assert.equal(hits.events[0][0],10)
  assert.equal(hits.sounds.filter(s=>s.url).length,2)
  const other=await load(song,song.charts.findIndex(c=>c.file==='b.osu'))
  assert.equal(other.events[0][0],20)
  assert.equal(other.sounds[0].url,undefined)
  assert.equal(await load(song,-1),undefined)
  assert.equal(await load({...song,charts:[{file:'../b.osu'}]},0),undefined)
})
test('portable backup omits local paths and account, restores the queue by id and merges twice without doubling listens',()=>{
  const transfer=require('../src/transfer.js')(music,require('../src/shortcuts.js'),require('../src/sound.js'),require('../src/capsule.js'))
  const song={setId:716,mapId:91,artist:'Artist',title:'Track',audio:'file:///home/private.mp3',source:'stable'}
  const target={...song,audio:'file:///other/audio.mp3',source:'lazer'}
  const later={title:'Offline',artist:'Artist',audio:'file:///unavailable.mp3',setId:44}
  const stats={tracks:{},days:{},modes:{}}
  music.record(stats,song,46,true,'dt',new Date(2026,1,1))
  const from={lang:'ja',discordPresence:'true',globalTyping:'true',listening:JSON.stringify(stats),identity:'sensitive',
    keys:JSON.stringify({prev:'PageDown',next:'PageUp',unknown:'secret'}),
    playlists:JSON.stringify([{name:'DJ',songs:[song,later],cover:'file:///no.jpg'}]),
    designs:JSON.stringify([{id:'theme',name:'Custom',motif:'cat',photo:'file:///private.jpg'}]),
    waveHistory:JSON.stringify([{...song,when:123}]),waveHidden:JSON.stringify([later]),
    waveQueue:JSON.stringify({rows:[[716,91,song.audio,song.source,0,1]],cursor:0,activeAudio:song.audio}),
    wavePosition:JSON.stringify({audio:song.audio,time:22}),favorites:JSON.stringify(['set:716'])}
  from.waveRecordLabel=JSON.stringify({design:'night',color:'#53b7f1',photo:'file:///private.jpg'})
  const data=transfer.pack(from,[song])
  const raw=JSON.stringify(data)
  assert.doesNotMatch(raw,/file:|identity|sensitive|secret|globalTyping|discordPresence/)
  const imported=transfer.read(raw)
  const first=transfer.plan(imported,{},[target],true)
  assert.deepEqual(JSON.parse(first.values.waveRecordLabel),{design:'night',color:'#53b7f1'})
  assert.equal(first.missing,1)
  assert.equal(first.values.global,'false')
  assert.equal(JSON.parse(first.values.keys).prev,'PageDown')
  assert.equal(JSON.parse(first.values.wavePosition).time,22)
  assert.equal(JSON.parse(first.values.waveQueue).activeAudio,target.audio)
  const second=transfer.plan(imported,first.values,[target],false)
  assert.equal(second.conflicts,1)
  assert.equal(JSON.parse(second.values.playlists)[0].songs.length,2)
  assert.equal(JSON.parse(second.values.waveHistory).length,1)
  assert.equal(JSON.parse(second.values.listening).tracks['set:716'].time,46)
  assert.deepEqual(JSON.parse(second.values.listening).periods['2026-02'].tracks['set:716'],[46,1])
  assert.equal(second.values.lang,undefined)
  assert.throws(()=>transfer.read('{"version":2}'))
  assert.throws(()=>transfer.read('{"format":"osu-wave-data","version":1}'))
  assert.throws(()=>transfer.read('not JSON'))
})
test('pre-v2 playlist recovery keeps different audio in the same set and coalesces difficulties on one file',()=>{
  const transfer=require('../src/transfer.js')(music,require('../src/shortcuts.js'),require('../src/sound.js'),require('../src/capsule.js'))
  const a={setId:41,mapId:11,title:'A',artist:'Test',source:'lazer',audio:'file:///a',charts:[{mapId:11},{mapId:12}]}
  const b={...a,mapId:13,title:'B',audio:'file:///b',charts:[{mapId:13}]}
  const disk=[a,b]
  const saved=(...songs)=>({playlists:JSON.stringify([{name:'Mix',songs:songs.map(music.ref)}])})
  const old=transfer.pack(saved({...a,mapId:12},b,{...b,mapId:14}),disk)
  const merged=transfer.plan(old,saved(a),disk,false)
  assert.equal(merged.total,3)
  assert.equal(merged.missing,1)
  const songs=JSON.parse(merged.values.playlists)[0].songs
  assert.deepEqual(songs.map(t=>music.index(disk)(t).source),['lazer','lazer','превью'])
  assert.deepEqual(songs.map(t=>t.mapId),[11,13,14])
  const again=transfer.plan(old,merged.values,disk,false)
  assert.equal(again.values.playlists,merged.values.playlists)
  assert.equal(transfer.plan(old,{},[],false).missing,3)
})
test('restore rolls back only its own keys on storage errors',()=>{
  const transfer=require('../src/transfer.js')()
  const data=new Map([['playlists','old'],['account','untouched']])
  const storage={getItem:k=>data.get(k),removeItem:k=>data.delete(k),setItem:(k,v)=>{
    if(v==='overflow')throw Error('quota')
    data.set(k,v)
  }}
  assert.throws(()=>transfer.apply(storage,{playlists:'new',favorites:'overflow'}))
  assert.equal(data.get('playlists'),'old')
  assert.ok(!data.has('favorites'))
  assert.equal(data.get('account'),'untouched')
})
const music=require('../src/music.js')
test('LRC follows source time, supports offset, repeated timestamps, plain text and same-time translations',()=>{
  const {parse,position,pair}=require('../src/lyrics.js')
  const a=parse('\uFEFF[ar:Artist]\r\n[00:02.30][00:05.001]音\n[00:02.30]同時\n[00:04.0]\n[offset:+200]')
  assert.deepEqual(a.lines,[{at:2100,text:'音\n同時'},{at:3800,text:''},{at:4801,text:'音'}])
  assert.equal(position(a.lines,2099),-1)
  assert.equal(position(a.lines,2100),0)
  assert.equal(position(a.lines,4801),2)
  assert.equal(position(a.lines,3801),1)
  assert.equal(pair(a,parse('[00:02.1]sound')).lines[0].secondary,'sound')
  assert.equal(pair(a,parse('[00:02.100]sound')).lines[2].secondary,undefined)
  assert.deepEqual(parse('one\n\ntwo'),{synced:false,lines:[{text:'one'},{text:'two'}]})
  assert.throws(()=>parse('a\n'.repeat(4100)))
})
test('translations follow rounded LRC times and preserve pauses without matching the wrong line',()=>{
  const {pair,parse}=require('../src/lyrics.js')
  const original=parse('[00:01.00]A\n[00:02.00]\n[00:03.00]B')
  const translated=parse('[00:01.12]Первый\n[00:02.40]Лишний\n[00:03.00]Второй')
  assert.deepEqual(pair(translated,original).lines.map(l=>l.secondary),['A',undefined,'B'])
  const paired=pair(parse('Один\nДва'),original)
  assert.ok(paired.synced)
  assert.deepEqual(paired.lines.map(l=>[l.at,l.text]),[[1000,'Один'],[2000,''],[3000,'Два']])
  assert.ok(!pair(parse('Один'),original).synced)
  const crowded=pair(parse('[00:01.08]a\n[00:01.10]b'),original)
  assert.deepEqual(crowded.lines.map(l=>l.secondary),['A',undefined])
  assert.equal(pair(parse('[00:01.1]x'),parse('[00:01]a\n[00:01.2]b')).lines[0].secondary,undefined)
})
test('Enhanced LRC keeps word cues on repeats and offset, approximates unsynced text without modifying it',()=>{
  const {parse,estimate,words,mark}=require('../src/lyrics.js')
  const timed=parse('[offset:100]\n[00:02.00][00:06.00]<00:02.00>a <00:02.50>b<00:03.00>')
  assert.equal(timed.lines[0].text,'a b')
  assert.deepEqual(timed.lines[1].words.map(w=>[w.at,w.end]),[[5900,6400],[6400,6900]])
  assert.equal(estimate(timed,12000),timed)
  const fixed=estimate(timed,12000,[[0,2300],[1,6700]])
  assert.deepEqual(fixed.lines[0].words.map(w=>[w.at,w.end]),[[2300,2850],[2850,3400]])
  assert.equal(fixed.lines[1].words[1].end,7700)
  assert.equal(timed.lines[0].words[0].at,1900)
  assert.equal(words({at:0,text:'one two'},10000).at(-1).end,10000)
  const plain=parse('А\n[section]\nИ снова\n夜明け')
  assert.equal(estimate(plain,NaN),plain)
  const marks=mark(mark([],0,1000),2,7000)
  assert.equal(mark(marks,1,7100),null)
  assert.deepEqual(mark(marks,2,null),[[0,1000]])
  const {lines,approximate}=estimate(plain,10000,marks)
  assert.ok(approximate&&lines[1].at>1000&&lines[1].at<7000&&lines[3].at<10000)
  assert.equal(lines[0].at,1000)
  assert.equal(lines[2].at,7000)
  for(const row of lines){
    const parts=words(row,10000)
    assert.equal(parts.map(w=>w.text).join(''),row.text)
    assert.ok(parts.every(w=>w.at>=row.at&&w.end<=10001))
  }
  assert.equal(plain.lines[0].at,undefined)
})
test('Japanese karaoke follows only real cues, including seeks, gaps and mixed-script lines',()=>{
  const {parse,timeline,activeLine}=require('../src/lyrics.js')
  const raw=parse('はじまり\nSilent break\nまたね')
  const silent=timeline(raw,90000,[],'karaoke')
  assert.ok(!silent.synced&&silent.strict)
  assert.equal(activeLine(silent,60000),-1)
  const manual=timeline(raw,90000,[[0,7200],[2,78000]],'karaoke')
  assert.deepEqual([0,7200,77999,78000,8000].map(t=>activeLine(manual,t)),[-1,0,0,2,0])
  assert.equal(manual.lines[1].at,undefined)
  assert.equal(raw.lines[0].at,undefined)
  assert.ok(timeline(raw,90000,[],'lines').approximate)
  const lrc=parse('[00:03]よる\n[00:20]<00:20.3>あ<00:22>さ<00:23>')
  const timed=timeline(lrc,90000,[],'karaoke')
  assert.ok(timed.strict&&timed.synced)
  assert.equal(timed.lines[0].words,undefined)
  assert.deepEqual(timed.lines[1].words.map(w=>[w.at,w.end]),[[20300,22000],[22000,23000]])
  assert.ok(timeline(parse('A\nB'),90000,[],'karaoke','Track -TV ver.-').strict)
})
test('Karaoke holds during empty cues and long breaks without advancing the following line',()=>{
  const {parse,timeline,activeLine,vocalAt}=require('../src/lyrics.js')
  // Sound Chimera intervals, with synthetic lyrics only.
  const parsed=parse('[01:12.42]One\n[01:13.71]\n[01:44.12]Two\n[02:56.90]Three\n[02:59.40]Four\n[03:25.70]Five\n[03:28.00][Instrumental]\n[04:00.00]Six')
  const data=timeline(parsed,308000,[],'karaoke')
  const active=t=>vocalAt(data.lines[activeLine(data,t)],t)
  assert.deepEqual([72419,72420,73710,80000,104119,104120].map(active),[false,true,false,false,false,true])
  assert.deepEqual([179400,190000,205699,205700,208001,240000,190000].map(active),[true,false,false,true,false,true,false])
  assert.ok(data.lines[4].estimatedEnd)
  assert.equal(parsed.lines[4].end,undefined)
  assert.equal(timeline(parsed,308000,[],'lines').lines[4].end,undefined)
  const explicit=timeline(parse('[00:01]<00:01>Hello<00:12>\n[00:20]Hi'),30000,[],'karaoke')
  assert.equal(vocalAt(explicit.lines[0],11000),true)
  assert.equal(vocalAt(explicit.lines[0],12000),false)
  const wordGap={at:100,words:[{at:250,end:600},{at:1400,end:1600}]}
  assert.deepEqual([110,250,600,1399,1400,1600].map(t=>vocalAt(wordGap,t)),[false,true,false,false,true,false])
})
test('TV version aliases and original titles recover timed results without borrowing the full track',async()=>{
  const {create,select}=require('../src/lyrics-online.cjs')
  const track={title:'Paper Moon -TV ver.-',artist:'Wave'}
  const full={id:1,trackName:'Paper Moon',artistName:'Wave',duration:270,syncedLyrics:'[00:03]月'}
  const tv={...full,id:2,trackName:'Paper Moon (TV Size)',duration:91}
  const calls=[]
  const result=await create(async url=>{
    const name=new URL(url).searchParams.get('track_name')
    calls.push(name)
    return Response.json(name===track.title?[]:[full,tv])
  })(track,90)
  assert.deepEqual(calls,[track.title,'Paper Moon'])
  assert.deepEqual(result.matches.map(m=>[m.id,m.exact]),[[2,true]])
  assert.equal(select([full,{...full,duration:90},{...tv,duration:175}],track,90).status,'missing')
  const other=await create(async url=>Response.json(url.includes('lyrics.ovh')?{lyrics:'月'}:[]))(track,90,true)
  assert.ok(!other.matches[0].exact)
  const unicode={...track,title:'Tsuki',titleUnicode:'月',artistUnicode:'波'}
  const local=await create(async url=>{
    const q=new URL(url).searchParams
    return Response.json(q.get('track_name')==='月'&&q.get('artist_name')==='波'?[{...tv,artistName:'波',trackName:'月'}]:[])
  })(unicode,90)
  assert.ok(local.matches[0].exact&&local.matches[0].data.synced)
})
test('LRCLIB accepts close durations, keeps edits manual, reads word timing and rejects unrelated records',async()=>{
  const {select,create}=require('../src/lyrics-online.cjs')
  const track={title:'Sun',artist:'Wave',audio:'file:///private.wav'}
  const row={id:1,trackName:'Sun',artistName:'Wave',duration:81,plainLyrics:'test'}
  const synced={...row,id:2,trackName:'Sun (edit)',syncedLyrics:'[00:05]A'}
  const data=select([synced,{...row,artistName:'Cover'}, {...row,duration:20},row],track,80)
  assert.deepEqual(data.matches.map(m=>[m.id,m.exact,m.data.synced]),[[1,true,false],[2,false,true]])
  assert.equal(select([{...row,instrumental:true}],track,80).status,'instrumental')
  const wordRow={...row,hasWordSync:true,lyricsfile:'lines:\n- text: Test\n  start_ms: 1000\n  words: [{text: Test, start_ms: 1100, end_ms: 1600}]'}
  assert.equal(select([wordRow],track,80).matches[0].data.lines[0].words[0].end,1600)
  assert.equal(select([{...wordRow,lyricsfile:'lines: ['}],track,80).matches[0].data.synced,false)
  assert.equal(select([{...wordRow,lyricsfile:'lines: ['},{...synced,trackName:'Sun'}],track,80).matches[0].id,2)
  let count=0
  const lookup=create(async(url,options)=>{
    assert.equal(url,'https://lrclib.net/api/search?track_name=Sun&artist_name=Wave')
    assert.equal(options.redirect,'error')
    count++
    return new Response(JSON.stringify([row]))
  })
  for(const title of ['C:\\a.wav','/tmp/sample','https://test.site','']){
    assert.equal((await lookup({...track,title},80)).status,'unsupported')
  }
  await Promise.all([lookup(track,80),lookup(track,80)])
  assert.equal((await lookup(track,80)).matches[0].id,1)
  assert.equal(count,1)
  const limited=create(async()=>new Response('',{status:429}))
  assert.equal((await limited(track,80)).status,'busy')
  assert.equal((await create(async()=>{throw Error() })(track,80)).status,'offline')
})
test('optional fallback respects privacy, exact recordings and instrumental flags',async()=>{
  const {create}=require('../src/lyrics-online.cjs')
  const track={title:'New Sun',artist:'Wave',audio:'file:///private.wav'}
  const calls=[]
  const lookup=entries=>create(async url=>{
    calls.push(url)
    return Response.json(url.startsWith('https://lrclib.net/')?entries:{lyrics:'one\ntwo'})
  })
  const missing=lookup([])
  assert.equal((await missing(track,80)).status,'missing')
  const row={id:1,trackName:track.title,artistName:track.artist,duration:80,plainLyrics:'test'}
  assert.equal((await lookup([row])(track,80,true)).matches[0].id,1)
  assert.equal((await lookup([{...row,instrumental:true}])(track,80,true)).status,'instrumental')
  assert.equal(calls.length,3)
  const [backup]=(await missing(track,80,true)).matches
  assert.equal((await missing(track,80)).status,'missing')
  assert.equal(calls.length,4)
  assert.equal(calls.at(-1),'https://api.lyrics.ovh/v1/Wave/New%20Sun')
  assert.equal(backup.provider,'Lyrics.ovh')
  assert.ok(backup.exact&&!backup.data.synced)
  assert.ok(!(await lookup([])({...track,title:'New Sun (TV size)'},80,true)).matches[0].exact)
})
test('title translation sends only a safe original name and a valid language pair',async()=>{
  const calls=[]
  const translate=require('../src/title-lookup.cjs').create(async url=>{
    calls.push(new URL(url))
    return Response.json({responseStatus:200,responseData:{translatedText:'тест'}})
  })
  const row={title:'Song',artist:'Private',titleUnicode:'てすと',audio:'file:///private.wav'}
  for(const name of ['file:///private.wav','/private.wav','https://example.org','C:\\private.wav']){
    assert.equal(await translate({...row,titleUnicode:name},'日本語','ru'),undefined)
  }
  assert.equal(await translate(row,'日本語','ja'),undefined)
  for(let i=0;i<2;i++)assert.equal(await translate(row,'日本語','ru'),'тест')
  assert.equal(calls.length,1)
  assert.deepEqual(Object.fromEntries(calls[0].searchParams),{q:row.titleUnicode,langpair:'ja|ru'})
})
test('system cursor retains hotspot, bottom-up pixel alpha mask and rejects invisible images',()=>{
  const {resource}=require('../src/system-cursor.cjs')
  const pixels=Buffer.alloc(33*33*4)
  assert.throws(()=>resource(pixels,33,0,0))
  pixels.fill(255,0,12)
  const data=resource(pixels,33,12,24)
  assert.equal(data.readUInt16LE(0),12)
  assert.equal(data.readUInt16LE(2),24)
  assert.equal(data.readInt32LE(12),66)
  assert.equal(data[44+32*33*4],255)
  assert.equal(data[44+pixels.length+32*8],31)
  assert.throws(()=>resource(pixels,33,33,0))
  assert.equal(resource(Buffer.alloc(128*128*4,255),128,64,64).length,67628)
  assert.throws(()=>resource(Buffer.alloc(129*129*4,255),129,64,64))
})
test('Windows cursor session shares skin, hotspot and optional texture without paths',()=>{
  const {sessionInput}=require('../src/system-cursor.cjs')
  const image=n=>{
    const data=Buffer.alloc(33)
    data.writeUInt32BE(n,16)
    data.writeUInt32BE(n,20)
    return 'data:image/png;base64,'+data.toString('base64')
  }
  const nativeImage={createFromDataURL:url=>{
    const size=Buffer.from(url.slice(22),'base64').readUInt32BE(16)
    return {toBitmap:()=>Buffer.alloc(4*size*size,255)}
  }}
  const base={size:128,image:image(128),x:55,y:67,trail:false}
  const [owner,arrow,hand,tail,mode]=sessionInput(nativeImage,base).split('\n')
  assert.equal(+owner,process.pid)
  assert.equal(arrow,hand)
  assert.equal(tail,'dot')
  assert.equal(mode,'plain')
  const payload=sessionInput(nativeImage,{...base,hand:image(26),tail:image(64),trail:true}).split('\n')
  assert.equal(Buffer.from(payload[2],'base64').readUInt16LE(0),13)
  assert.equal(Buffer.from(payload[3],'base64').length,64*64*4)
  assert.equal(payload[4],'trail')
  for(const other of [{tail:'file:///x'},{hand:image(33)},{tail:image(65)},{trail:'yes'},{image:image(16)}])
    assert.throws(()=>sessionInput(nativeImage,{...base,...other}))
})
test('artist sleeve fallbacks use only known beatmap sets, even with no local songs',()=>{
  const artists=require('../src/artists.js')
  for(const {artist} of artists.shelf([])){
    const sets=artists.sleeves(artist)
    assert.equal(sets.length,2)
    const known=artists.identify({artist}).albums.flatMap(a=>a.tracks.flatMap(t=>t.slice(2)))
    assert.ok(sets.every(id=>known.includes(id)))
  }
  assert.deepEqual(artists.sleeves('かめりあ'),artists.sleeves('Camellia'))
  assert.deepEqual(artists.sleeves('Another xi'),[])
})
test('local lyrics remain per recording, private, removable and bounded',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wave-lyrics-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  let input=path.join(root,'user.lrc')
  const manager=require('../src/lyrics-file.cjs').create(root,async()=>input)
  const run=(action,options={})=>manager('file:///song-a',action,{version:'original',...options})
  const source='[00:01.20]hello'
  fs.writeFileSync(input,source)
  assert.deepEqual((await run('get')).files,{})
  assert.equal((await run('import')).files.original,source)
  await run('mark',{line:0,at:990})
  await run('mark',{line:4,at:5200,remote:0})
  await run('mark',{line:6,at:5700,remote:35})
  assert.deepEqual((await run('get')).marks,{original:[[0,990]],'net-0':[[4,5200]],'net-35':[[6,5700]]})
  for(const remote of [0,35])await run('clearMarks',{remote})
  assert.deepEqual((await manager('file:///song-b','get')).files,{})
  const fn=path.join(root,'lyrics',fs.readdirSync(path.join(root,'lyrics'))[0])
  assert.ok(!fs.readFileSync(fn,'utf8').includes('file:///'))
  assert.equal((await run('prefs',{delay:450000})).delay,30000)
  assert.equal((await run('import',{version:'../../other'})).error,true)
  fs.writeFileSync(input,'x'.repeat(150000))
  assert.equal((await run('import')).error,true)
  assert.equal((await run('get')).files.original,source)
  fs.writeFileSync(input,'new')
  assert.equal((await run('import',{version:'english'})).files.english,'new')
  assert.equal((await run('remove',{version:'english'})).version,'original')
  fs.writeFileSync(input,'Текст')
  assert.equal((await run('import',{version:'russian',both:true})).files.russian,'Текст')
  assert.equal((await run('get')).files.original,source)
  assert.equal((await run('remove',{version:'russian'})).version,'original')
  assert.equal((await run('paste',{text:'x'.repeat(140000)})).error,true)
  assert.equal((await run('paste',{text:'one\ntwo'})).files.original,'one\ntwo')
  await run('mark',{line:1,at:4000})
  assert.ok((await run('mark',{line:0,at:5000})).timing)
  assert.deepEqual((await run('get')).marks.original,[[1,4000]])
  assert.deepEqual((await run('paste',{text:'new'})).marks,{})
  assert.deepEqual((await run('remove')).files,{})
  await run('prefs',{delay:1200})
  const saved=await run('get')
  assert.equal(saved.delay,1200)
  assert.deepEqual(saved.files,{})
  await run('prefs',{delay:0})
  assert.equal(fs.readFileSync(input,'utf8'),'Текст')
  assert.ok(!fs.existsSync(fn))
})
test('Wrapped keeps undated history in all-time totals and only counts actual listening for dated charts',()=>{
  const wrapped=require('../src/wrapped.js')
  const old={setId:1,artist:'Test',title:'Old',time:55,plays:1}
  const stats={tracks:{'set:1':old},days:{'2025-5-7':55},modes:{nm:55}}
  assert.deepEqual(wrapped.periods(stats),['all'])
  const song={setId:2,artist:'TEST',title:'One'}
  music.record(stats,{...song,source:'превью'},122,true,'nc',new Date(2024,11,12))
  music.record(stats,old,12,false,'ht',new Date(2025,11,10))
  music.record(stats,old,30,true,'dt',new Date(2025,11,9))
  music.record(stats,song,58,true,'nm',new Date(2026,0,1))
  music.record(stats,song,4,false,'dt',new Date(2026,1,5))
  music.record(stats,{setId:3,title:'Two',artist:'Other'},75,true,'nc',new Date(2026,1,5))
  assert.deepEqual(wrapped.periods(stats),['all','2026','2026-02','2026-01','2025','2025-12'])
  const all=wrapped.summarize(stats,'all'),year=wrapped.summarize(stats,'2026'),dec=wrapped.summarize(stats,'2025-12')
  assert.deepEqual([all.plays,all.seconds,all.days,all.first,all.artist.artist,all.mode],[4,234,5,'2025-12-09','Test','nm'])
  assert.deepEqual([year.seconds,year.plays,year.mode,year.artist.artist,year.days],[137,2,'nc','Other',2])
  assert.deepEqual([dec.seconds,dec.plays,dec.mode,dec.days],[42,1,'dt',2])
  assert.deepEqual([all.peak,dec.peak,all.artists.length],['2026-2-5','2025-12-09',2])
  assert.equal(wrapped.summarize(stats,'2026',data=>[Object.values(data.tracks)[0]]).songs.length,1)
  assert.equal(old.time,97)
})
const artists=require('../src/artists.js')
test('Pinning an artist keeps the whole shelf, prioritizes favorites and removes aliases',()=>{
  const names=pins=>artists.shelf(pins.map(artist=>({artist}))).map(row=>row.artist)
  assert.deepEqual(names([]),artists.featured)
  assert.deepEqual(names(['Camellia']),['Camellia','xi','DJ SHARPNEL','Imperial Circus Dead Decadence','DragonForce','THE ORAL CIGARETTES','Linkin Park','Ado'])
  assert.deepEqual(names(['Camellia','かめりあ','xi','XI']),names(['Camellia']))
  assert.deepEqual(names(['New Artist']),['New Artist',...artists.featured])
  assert.deepEqual(artists.shelf([{artist:'Camellia'}]).map(t=>t.pinned),[true,false,false,false,false,false,false,false])
})
test('spelling rules preserve ambiguous scripts, use tagged languages and keep edits out of shared metadata',()=>{
  const song={artist:'Test',artistUnicode:'夢',title:'Hoshi no Umi',titleUnicode:'星の海',setId:1}
  const ru={...song,title:'Zvezda',titleUnicode:'Звезда'}
  const ua={...ru,charts:[{lang:['Українська']}]}
  const mixed={...song,charts:[{lang:['日本語','English']}]}
  const edits=new Map()
  try{
    music.setNames('languages',true,{languages:['日本語','Русский'],edits,alternate:true})
    assert.equal(music.title(song),song.title)
    assert.equal(music.subtitle(song),song.titleUnicode)
    assert.equal(music.artist(song),'夢')
    assert.equal(music.title(mixed),song.titleUnicode)
    assert.equal(music.title(ru),ru.titleUnicode)
    assert.equal(music.title(ua),ua.titleUnicode)
    assert.equal(music.title({...ru,charts:[{lang:['Русский']}]}),ru.title)
    assert.equal(music.title({...song,titleUnicode:'星'}),'星')
    assert.equal(music.title({...song,titleUnicode:'海のStory'}),'海のStory')
    edits.set(music.nameKey(ru),{language:'Русский'})
    assert.equal(music.title(ru),ru.title)
    edits.set(music.nameKey(song),{title:'Sea of Stars'})
    assert.equal(music.title(song),'Sea of Stars')
    assert.equal(music.ref(song).title,song.title)
    assert.equal(music.title({...song,title:'Another',titleUnicode:'別'}),'別')
    for(const q of ['sea of stars','hoshi','星の海'])assert.ok(music.matches(song,q))
  }finally{music.setNames(false,false)}
})
test('Camellia has one spelling of PLANET//SHAPER in the local and online catalogues',()=>{
  const {readAlbums}=require('../src/artist-links.cjs')
  const read=id=>readAlbums('<span class="artist-album__title">PLANET__SHAPER</span>'+
    '<script id="album-json-1" type="application/json">'+JSON.stringify([{
      id:4,title:'R U Still xxxx?',artist_id:id,album_id:1,preview:'https://assets.ppy.sh/artists/'+id+'/Songs/song.mp3'
    }])+'</script>',id,id===31?'Camellia':'Other')[0].title
  assert.equal(read(31),'PLANET//SHAPER')
  assert.equal(read(32),'PLANET__SHAPER')
})
test('only public artist audio for the selected artist can enter the queue, playlists and likes',async()=>{
  const {readAlbums,songs}=require('../src/artist-links.cjs')
  const track={title:'Aragami',id:5887,artist_id:727,album_id:1215,preview:'https://assets.ppy.sh/artists/727/World Fragments/xi - Aragami.mp3'}
  const group=(key,rows)=>'<script id="'+key+'" type="application/json">'+JSON.stringify(rows)+'</script>'
  const page='<span class="artist-album__title">A &amp; B</span>'+group('album-json-1215',[track,track,
    {...track,id:1,artist_id:587},{...track,id:2,preview:'file:///private.mp3'},{...track,id:3,album_id:12}])+
    group('singles-json-727',[{...track,id:10,album_id:null,title:'Song',version:'(Long Ver.)'}])
  const albums=readAlbums(page,727,'xi')
  assert.deepEqual(albums.map(a=>[a.title,a.songs.length]),[['A & B',1],['',1]])
  assert.equal(albums[1].songs[0].title,'Song (Long Ver.)')
  const row=music.ref(albums[0].songs[0])
  const resolve=music.index([])
  assert.equal(resolve(row).audio,track.preview.replaceAll(' ','%20'))
  for(const audio of ['file:///x.mp3','https://assets.ppy.sh/other.mp3','https://assets.ppy.sh/artists/727/../8/t.mp3',
    'https://assets.ppy.sh@other.test/artists/727/x.mp3','https://assets.ppy.sh/artists/727/file.osz']){
    assert.equal(resolve({...row,audio}),null)
  }
  const local={artist:'xi',title:'Aragami',source:'lazer',audio:'local',setId:225377}
  assert.equal(music.index([local])(row).audio,'local')
  assert.equal(music.index([local,{...local,audio:'other'}])(row).source,'превью')
  let requests=0
  const load=()=>songs('xi',async url=>{
    assert.equal(url,'https://osu.ppy.sh/beatmaps/artists/727')
    requests++
    return {ok:true,text:async()=>page}
  })
  const results=await Promise.all([load(),load()])
  assert.deepEqual(results,[albums,albums])
  await load()
  assert.equal(requests,1)
  assert.equal(await songs('https://example.test/',()=>assert.fail()),undefined)
})
test('the offline Featured Artists directory matches official aliases and counts each local recording once',()=>{
  const entries=require('../src/featured.json')
  artists.install(entries)
  const local={artist:'Cynthoni',artistUnicode:'Sewerslvt',source:'lazer',cover:'image'}
  const list=artists.browse([local,{...local,source:'превью'},{artist:'Test feat. Cynthoni'},{artist:'xi',hidden:true},{artist:'Xion'}],t=>t.hidden)
  assert.equal(list.length,entries.length)
  for(const [id,name] of entries)assert.equal(artists.featuredId(name),id)
  assert.equal(artists.featuredId('CYNTHONI'),169)
  assert.equal(artists.search('Sewerslvt',[]).artist,'Sewerslvt / Cynthoni')
  assert.equal(artists.search('nuphory',[]).artist,'nuphory')
  assert.ok(artists.matches(artists.identify({artist:'Sewerslvt'}),local))
  assert.equal(list.find(a=>a.id===169).count,2)
  assert.equal(list.find(a=>a.id===727).count,0)
  assert.equal(artists.featuredId('AC/DC'),undefined)
})
test('local title translations honour language filters, custom edits, original metadata and backup privacy',()=>{
  const t={setId:41,artist:'Test',title:'Hoshi no Umi',titleUnicode:'星の海'}
  const other={...t,title:'Another',titleUnicode:'あいう'}
  const edits=new Map()
  const use=(target,languages=['日本語'])=>music.setNames('languages',false,{target,languages,edits,alternate:true})
  try{
    use('en')
    assert.equal(music.title(t),'Sea of Stars')
    assert.equal(music.subtitle(t),'星の海')
    assert.equal(music.title(other),'あいう')
    assert.ok(music.matches(t,'sea of stars'))
    assert.ok(music.matches(t,'hoshi'))
    use('ru')
    assert.equal(music.title(t),'Море звёзд')
    use('ru',['English'])
    assert.equal(music.title(t),'星の海')
    use('en')
    edits.set(music.nameKey(t),{translations:{en:'My sea',ru:'Моё море',ja:'file:///private'}})
    assert.equal(music.title(t),'My sea')
    assert.ok(music.matches(t,'моё море'))
    assert.equal(music.ref(t).title,'Hoshi no Umi')
    const transfer=require('../src/transfer.js')(music,require('../src/shortcuts.js'),require('../src/sound.js'),require('../src/capsule.js'))
    const packed=transfer.pack({waveNames:JSON.stringify({mode:'languages',target:'en',edits:[...edits]})},[])
    assert.equal(packed.settings.waveNames.target,'en')
    assert.deepEqual(packed.settings.waveNames.edits[0][1].translations,{ru:'Моё море',en:'My sea'})
    assert.ok(!JSON.stringify(packed).includes('file:///'))
    edits.get(music.nameKey(t)).title='Fixed'
    assert.equal(music.title(t),'Fixed')
  }finally{music.setNames(false,false)}
})
test('xi album order and popularity use matching beatmaps, local audio and hidden tracks',()=>{
  const info=artists.identify(artists.search('XI',[]))
  const {artists:rank}=require('../src/popular.json')
  const track={artist:'xi',title:'Blue Zenith',setId:292301,audio:'local',source:'lazer'}
  const data=artists.page(info,[track],[],new Map(),music,t=>t.setId===39804,null,rank.xi)
  assert.deepEqual(data.albums.map(a=>a.album),['Parousia','World Fragments'])
  assert.deepEqual(data.albums.map(a=>a.songs.map(t=>t.albumNumber)),[[1,2,3,5,6,7,9],[1,2,5]])
  assert.equal(data.popular[0].audio,'local')
  assert.equal(data.popular[0].mapPlays,rank.xi[0].plays)
  assert.ok(!data.popular.some(t=>t.setId===39804))
  assert.ok(!track.mapPlays)
  for(const name of artists.featured){
    const list=rank[name]
    assert.ok(list.length&&list.length<=10)
    assert.ok(list.every((t,i)=>Number.isSafeInteger(t.plays)&&t.plays>0&&(!i||list[i-1].plays>=t.plays)))
    assert.equal(new Set(list.map(t=>t.title.toLowerCase())).size,list.length)
  }
})
test('artist links distinguish sources from search, and only request a known artist on demand',async()=>{
  const {resources,readProfiles}=require('../src/artist-links.cjs')
  const none=()=>assert.fail('unexpected request')
  assert.equal(await resources('file:///example',false,none),undefined)
  const xi=await resources('XI',false,none)
  assert.equal(xi.links[0].url,'https://osu.ppy.sh/beatmaps/artists/727')
  assert.equal(xi.links.filter(l=>l.group==='album').length,2)
  const other=await resources('A & B #C',true,none)
  assert.ok(other.links.every(l=>l.group==='search'&&l.url.endsWith('A%20%26%20B%20%23C')))
  const html=['javascript:alert(0)','https://soundcloud.com.evil.example/a','https://soundcloud.com/valid','https://soundcloud.com/other'].map(url=>'<a class="artist-link-button" href="'+url+'"></a>').join('')
  assert.deepEqual(readProfiles(html),[['SoundCloud','https://soundcloud.com/valid']])
  assert.ok((await resources('nuphory',false,none)).canLoad)
  const data=await resources('nuphory',true,async url=>{
    assert.equal(url,'https://osu.ppy.sh/beatmaps/artists/587')
    return {ok:true,text:async()=>html}
  })
  assert.ok(data.links.some(l=>l.label==='SoundCloud'&&l.group==='profile'))
  assert.deepEqual(await resources('nuphory',false,none),data)
})
test('artist pages resolve local credits and aliases without substring collisions or hidden tracks',()=>{
  const local=(artist,setId)=>({artist,setId,title:'Song',audio:'song'+setId,source:'lazer'})
  const tracks=[local('かめりあ',1),local('Camellia feat. Example',2),local('Camellia2',3),local('Camellia',4)]
  const info=artists.identify(artists.search('CAMELLIA',[]))
  const data=artists.page(info,tracks,[],new Map([[tracks[1].audio,3]]),music,t=>t.setId===4)
  assert.deepEqual(data.local.map(t=>t.setId),[2,1])
  assert.equal(artists.search('icdd',[]).artist,'Imperial Circus Dead Decadence')
  assert.equal(artists.search('DJSharpnel',[]).artist,'DJ SHARPNEL')
  assert.equal(artists.search('No name',[]),undefined)
  assert.equal(artists.identify({artist:'Other'}).albums.length,0)
  const guest=artists.identify(artists.search('example',tracks))
  assert.equal(guest.artist,'Example')
  assert.ok(artists.matches(guest,tracks[1]))
  assert.ok(!artists.matches(guest,tracks[0]))
})
test('albums use a curated map in release order, replace previews after installation and deduplicate OWC slots',()=>{
  const artist='DJ SHARPNEL',info=artists.identify({artist})
  const song={artist,title:'Entangle Night',setId:2216137}
  const other={artist,title:'Gate Openerz',setId:99,source:'stable',audio:'another-edit'}
  const make=all=>artists.page(info,all,[song,song],new Map(),music,()=>false)
  const data=make([other])
  assert.deepEqual(data.albums[0].songs.map(t=>t.albumNumber),[4,11])
  assert.deepEqual(data.albums[0].songs.map(t=>t.source),['превью','превью'])
  assert.equal(data.songs.length,2)
  assert.equal(data.owc.length,1)
  const loaded=make([{...song,source:'lazer',audio:'installed'}])
  assert.equal(loaded.albums[0].songs[1].audio,'installed')
  assert.equal(loaded.owc[0].audio,'installed')
  assert.equal(loaded.songs.length,2)
})
test('expanded albums preserve release order, full versions and shared tracks on different albums',()=>{
  const records=artists.featured.flatMap(artist=>artists.identify({artist}).albums)
  assert.equal(records.length,20)
  const camellia=artists.identify({artist:'かめりあ'}).albums
  assert.deepEqual(camellia.find(r=>r.album==='PLANET//SHAPER').tracks.map(t=>t[0]),[7,11,12,13,14])
  assert.deepEqual(camellia.find(r=>r.album==='Blackmagik Blazing').tracks.map(t=>t[0]),[8,9,12,14])
  for(const record of records){
    assert.ok(record.source.startsWith('https://'))
    let last=0
    for(const [number,title,...sets] of record.tracks){
      assert.ok(number>last&&title&&sets.length&&sets.every(id=>Number.isSafeInteger(id)&&id>0))
      last=number
    }
  }
  const load=(artist,all=[])=>artists.page(artists.identify({artist}),all,[],new Map(),music,()=>false)
  const cut={artist:'Linkin Park',title:'Breaking The Habit (Cut Ver.)',setId:2250721,audio:'cut',source:'lazer'}
  const full={...cut,title:'Breaking The Habit',setId:1113116,audio:'full'}
  assert.equal(load('Linkin Park',[cut]).albums[0].songs[0].source,'превью')
  assert.equal(load('Linkin Park',[cut,full]).albums[0].songs[0].audio,'full')
  const ado=load('Ado')
  assert.equal(ado.songs.length,3)
  assert.deepEqual(ado.albums.map(a=>a.songs[0].albumNumber),[11,1])
  assert.equal(load('かめりあ').albums.find(r=>r.album==='Tera I/O').songs[1].title,'Flamewall')
})
test('artist overview omits duplicate previews without losing different recordings or OWC difficulties',()=>{
  const artist='Camellia',info=artists.identify({artist})
  const local={artist,title:'Flamewall',setId:1533028,mapId:3151177,audio:'local',source:'lazer'}
  const variant={...local,title:'Flamewall (Cut Ver.)',mapId:3151178,audio:'edit'}
  const second={...local,setId:1381606,mapId:2854691,audio:'second'}
  const slot={artist:'CAMELLIA',title:'Flamewall',setId:1302799,mapId:2710000}
  const data=artists.page(info,[local,variant,second],[slot,local],new Map(),music,()=>false)
  assert.deepEqual(data.owc.map(t=>t.audio),['https://b.ppy.sh/preview/1302799.mp3','local'])
  assert.deepEqual(data.songs.filter(t=>t.title==='Flamewall').map(t=>t.audio),['local','second'])
  assert.ok(data.songs.includes(variant))
})
const share=require('../src/share.cjs')
test('playlist exchange only exports public song details, preserves order and never shares local audio',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-share-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const a={title:'Test',artist:'Test',titleUnicode:'曲',artistUnicode:'作者',mapId:8,setId:2}
  const b={title:'Another',artist:'Another'}
  const text=share.encode({name:'Mix',cover:'private',token:'private',songs:[
    {...a,audio:'file:///private',mapper:'private',ref:{profile:'private'}},{...b,audio:'file:///private',setId:-1}]})
  assert.ok(!text.includes('private'))
  const target=path.join(dir,share.filename('Mix'))
  await share.write(target,text)
  assert.deepEqual(await share.read(target),{name:'Mix',songs:[a,{...b,shared:true}]})
  assert.equal(share.encode(share.decode(text)),text)
  assert.equal(share.link(a.setId),'https://osu.ppy.sh/beatmapsets/2')
  assert.equal(share.filename('NUL'),'Playlist.osuwave')
  for(const id of ['../foo',0,-2,1.3,1e16,null])assert.equal(share.link(id),null)
  await assert.rejects(share.write(path.join(dir,'bad.exe'),text))
  await assert.rejects(share.read(path.join(dir,'file.mp3')))
  fs.truncateSync(target,4*1024*1024+1)
  await assert.rejects(share.read(target))
})
test('untrusted playlists cannot supply links, local paths, private fields, invalid IDs or huge lists',()=>{
  const song={title:'Song',artist:'Artist'}
  const data=JSON.parse(share.encode({name:'Test',songs:[song]}))
  for(const bad of [{version:2},{name:'../test'},{songs:[]},{songs:Array(5001).fill(song)},
    {profile:'abc'},...[{setId:'123'},{setId:-1},{title:'file:///path'},{title:'C:\\Music\\song.mp3'},
      {artist:'https://example.com'},{audio:'file:///test'},{title:'a'.repeat(301)},{mapId:45}].map(s=>({songs:[{...song,...s}]}))]){
    assert.throws(()=>share.decode(JSON.stringify({...data,...bad})))
  }
  assert.throws(()=>share.decode('bad JSON'))
})
test('shared entries resolve again when a map is installed, missing IDs only match unique recordings',()=>{
  const bare={title:'Another',artist:'Artist'}
  const a={...bare,setId:2,source:'lazer',audio:'1'}
  const b={...bare,setId:3,source:'lazer',audio:'2'}
  const [row,exact]=share.decode(share.encode({name:'Test',songs:[bare,a]})).songs
  assert.ok(music.key(row))
  assert.equal(music.index([])(row),null)
  assert.equal(music.index([a])(row).audio,'1')
  assert.equal(music.index([a,b])(row),null)
  assert.equal(music.index([b])(exact).source,'превью')
  assert.equal(music.index([b,a])(exact).audio,'1')
})
test('multi-audio rate ladders collapse to one 1× file without dropping different songs or cuts',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wave-rates-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const folder=path.join(root,'Songs','one')
  fs.mkdirSync(folder,{recursive:true})
  const put=(name,bpm,index,options={})=>{
    const audio=options.audio||index+'.mp3'
    const step=60000/bpm
    const notes=Array.from({length:options.count||64},(_,i)=>[i*5%512,120,Math.round(30+i*step),1,0].join(','))
    fs.writeFileSync(path.join(folder,audio),'audio')
    fs.writeFileSync(path.join(folder,index+'.osu'),[
      '[General]','AudioFilename:'+audio,'Mode:0','[Metadata]','Title:'+(options.title||'Wonder (Speed up ver.)'),
      'Artist:'+(options.artist||'Test'),'Version:'+name,'Tags:rock japanese',
      'BeatmapSetID:45','BeatmapID:'+index,'[TimingPoints]','30,'+step+',4,1,0,30,1,0','[HitObjects]',...notes
    ].join('\r\n'))
  }
  for(const [i,n] of [255,225,195,160,235,245,210,180].entries())put(n+' BPM',n,100+i)
  put('TV',130,201,{count:38})
  put('Other',250,202,{artist:'Someone else'})
  put('Extra',220,203,{title:'Wonder (Remix)'})
  for(const [i,n] of [100,125,150].entries())put('Speed '+n/125+'x',n,300+i,{title:'Practice'})
  put('Song A',210,401,{artist:'Various Artists',title:'Pack'})
  put('Song B',270,402,{artist:'Various Artists',title:'Pack'})
  put('140 BPM',140,501,{title:'Original test'})
  put('Original',180,502,{title:'Original test'})
  put('220 BPM',220,503,{title:'Original test'})
  const {tracks}=scan([root])
  const {unique}=music.dedupe(tracks)
  assert.equal(unique.length,8)
  assert.equal(unique.find(t=>t.title==='Original test').mapId,502)
  assert.ok(unique.find(t=>t.title==='Original test').rate.original)
  const main=unique.find(t=>t.versions?.length===8)
  assert.equal(main.mapId,103)
  assert.equal(main.rate.bpm,160)
  assert.equal(unique.find(t=>t.title==='Practice').rate.bpm,125)
  assert.equal(unique.filter(t=>t.title==='Pack').length,2)
  assert.deepEqual(main.charts[0].genre,['Rock'])
  assert.deepEqual(main.charts[0].lang,['日本語'])
})
test('library filters use one difficulty, native timing points and known tags only',()=>{
  const {chartMatch}=require('../src/filters.js')
  const tags=require('../src/chart-tags.cjs')
  const tempo=require('../src/rates.cjs').tempo('[TimingPoints]\n0,500,4,2,1,60,1,0\n250,-50,4,2,1,60,0,0\n500,300,4,2,1,60,1,0\n[HitObjects]')
  assert.deepEqual(tempo,{bpm:120,low:120,high:200})
  const song={charts:[{mode:0,stars:3,name:'Easy',...tempo,...tags('pop japanese')},{mode:3,name:'Another',bpm:240,stars:7}]}
  assert.ok(chartMatch(song,{mode:'0',starsTo:3,name:'easy',bpmFrom:180,genre:'Pop',lang:'日本語'}))
  assert.equal(chartMatch(song,{mode:'0',starsFrom:6}),false)
  assert.equal(chartMatch(song,{mode:'3',lang:'日本語'}),false)
  assert.ok(chartMatch(song,{mode:'3',lang:'?'}))
  assert.equal(chartMatch({title:'星'},{lang:'日本語'}),false)
  assert.equal(chartMatch({charts:[{}]},{starsTo:5}),false)
})
const profile=require('../src/profile.cjs')
test('down by yax03: one library row with both playable sources, shared likes and collection paths',()=>{
  const song={setId:2419109,mapId:5589234,title:'down',artist:'yax03',audioBytes:4123456}
  const stable={...song,source:'stable',audio:'file:///Songs/2419109/audio.ogg',added:30}
  const lazer={...song,source:'lazer',audio:'file:///files/9/9c/9c90',added:10}
  const copy={...song,source:'osu!wave',audio:'file:///OWC/audio.ogg'}
  const preview={...song,source:'превью',audio:'https://b.ppy.sh/preview/2419109.mp3'}
  for(const rows of [[stable,lazer,copy,preview],[preview,copy,lazer,stable]]){
    const {unique,alias}=music.dedupe(rows)
    assert.equal(unique.length,1)
    const [main]=unique
    assert.equal(main.audio,lazer.audio)
    assert.equal(main.added,30)
    assert.equal(music.forSource(main,'stable'),stable)
    assert.equal(music.forSource(main,'lazer').audio,lazer.audio)
    assert.ok(music.sameTrack(main,stable)&&music.sameTrack(stable,main))
    assert.equal(music.key(main),music.key(stable))
    assert.equal(music.index(unique)(music.ref(stable)).audio,main.audio)
    for(const t of [stable,lazer])assert.equal(music.paths(unique).get(t.audio).audio,t.audio)
    for(const t of [stable,copy,preview])assert.equal(alias.get(t.audio),main)
  }
  assert.equal(lazer.stableCopy,undefined)
  assert.deepEqual(music.dedupe([stable]).unique,[stable])
  assert.equal(music.forSource(music.dedupe([lazer]).unique[0],'stable'),undefined)
})
test('different first difficulties of one song match in old caches, unrelated recordings stay separate',()=>{
  const s={setId:1077335,mapId:2254470,title:'Song',artist:'Artist',source:'stable',audio:'s'}
  const l={...s,mapId:2409854,title:' song ',source:'lazer',audio:'l'}
  const {unique}=music.dedupe([s,l])
  assert.equal(unique.length,1)
  assert.equal(music.index(unique)(music.ref(s)).audio,'l')
  assert.equal(music.dedupe([s,{...l,setId:2}]).unique.length,2)
  assert.equal(music.dedupe([s,{...l,title:'Song (Remix)'}]).unique.length,2)
  assert.equal(music.dedupe([s,{...l,artist:'Someone else'}]).unique.length,2)
  assert.equal(music.dedupe([{...s,setId:undefined},{...l,setId:undefined}]).unique.length,2)
  assert.equal(music.dedupe([{...s,audioBytes:20},{...l,audioBytes:21}]).unique.length,2)
})
test('playlists resolve secondary difficulties without guessing between versions of one set',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wave-versions-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const folder=path.join(root,'123')
  fs.mkdirSync(folder)
  for(const [i,name] of ['full','full','cut','cut'].entries()){
    fs.writeFileSync(path.join(folder,name+'.mp3'),'')
    fs.writeFileSync(path.join(folder,i+'.osu'),'[General]\nAudioFilename: '+name+'.mp3\n[Metadata]\nArtist:A\nTitle:B\nBeatmapSetID:123\nBeatmapID:'+(i+1))
  }
  const {tracks}=scan([root])
  assert.equal(tracks.length,2)
  const full=tracks.find(t=>t.audio.endsWith('full.mp3'))
  const cut=tracks.find(t=>t!==full)
  const lazer={...full,source:'lazer',audio:'lazer',mapId:2,charts:[{mapId:2},{mapId:7,setId:333}]}
  const {unique}=music.dedupe([...tracks,lazer])
  assert.equal(unique.length,2)
  const find=music.index(unique)
  const row={title:'B',artist:'A',setId:123}
  for(const id of [1,2])assert.equal(find({...row,mapId:id}).audio,'lazer')
  for(const id of [3,4])assert.equal(find({...row,mapId:id}).audio,cut.audio)
  assert.equal(find({...row,mapId:7,setId:333}).audio,'lazer')
  assert.equal(find({...row,mapId:7}).source,'превью')
  assert.equal(find(row).source,'превью')
  assert.equal(music.index([cut])({...row,mapId:1}).source,'превью')
  assert.equal(music.dedupe([cut,lazer]).unique.length,2)
})
test('multi-audio mapsets pair matching difficulties without dropping other versions',()=>{
  const first={setId:100,mapId:1,artist:'A',title:'B',audio:'s1',source:'stable'}
  const second={...first,audio:'s2',mapId:2}
  const lazer={...first,audio:'l1',source:'lazer'}
  const third={...lazer,audio:'l3',mapId:3}
  const {unique,alias}=music.dedupe([first,second,lazer,third])
  assert.deepEqual(unique.map(t=>t.audio),['s2','l1','l3'])
  assert.equal(alias.size,1)
  assert.equal(alias.get('s1').audio,'l1')
  assert.equal(music.index(unique)(music.ref(second)).audio,'s2')
  assert.ok(!music.sameTrack(second,alias.get('s1')))
})
test('player copy hands off to lazer with a stable favorites and playlist key',()=>{
  const song={setId:2662195,mapId:6030521,title:'The World Stands Frozen',artist:'UNDEAD CORPORATION'}
  const copy={...song,audio:'file:///wave.mp3',source:'osu!wave'}
  const game={...song,audio:'file:///lazer',source:'lazer'}
  const other={...song,setId:1,audio:'file:///other',source:'stable'}
  const {unique,alias}=music.dedupe([copy,game,other])
  assert.deepEqual(unique,[game,other])
  assert.equal(alias.get(copy.audio),game)
  assert.equal(music.key(copy),music.key(game))
  const stored=music.ref(copy)
  assert.equal(music.index(unique)(stored).audio,game.audio)
  assert.equal(music.index([copy])(stored).audio,copy.audio)
  assert.equal(music.index([])(stored).source,'превью')
  assert.deepEqual(music.dedupe([copy,other]).unique,[copy,other])
  const differentAudio={...game,title:'Different track',mapId:53}
  assert.equal(music.dedupe([copy,differentAudio]).unique.length,2)
})
test('public profile lookup accepts links, names and IDs, with a fixed origin for media',()=>{
  assert.equal(profile.userKey('https://osu.ppy.sh/users/123/osu?x=3'),'123')
  assert.equal(profile.userKey('  two words  '),'two%20words')
  assert.equal(profile.userKey('[example]'),'%5Bexample%5D')
  assert.throws(()=>profile.userKey('https://example.com/users/2'))
  assert.throws(()=>profile.userKey('..'))
  const data={user:{id:123,username:'Test',avatar_url:'https://example.com',cover_url:'http://localhost'}}
  const html='<div data-initial-data="'+JSON.stringify(data).replaceAll('"','&quot;')+'"></div>'
  assert.deepEqual(profile.info(html),{id:123,username:'Test',avatar:'https://a.ppy.sh/123',banner:null})
  assert.throws(()=>profile.info(''))
})
test('profile combines difficulties by song and sorts by total plays',()=>{
  const setA={title:'One',id:10},setB={title:'Two',id:20}
  assert.equal(profile.simplify([setA,setB,setB],false).length,2)
  const played=profile.simplify([{beatmapset:setB,count:6},{beatmapset:setA,count:5},
    {beatmapset:setA,count:4},{beatmapset:null,count:44}],true)
  assert.deepEqual(played.map(t=>[t.setId,t.count]),[[10,9],[20,6]])
})
test('listening time uses real elapsed seconds, ignores seeks, pauses and previews, counts once',()=>{
  const state={now:0,position:0,seconds:0,counted:false}
  assert.equal(music.sample(state,30,100,1,100),undefined)
  assert.equal(music.sample(state,30,1500,1,100),undefined)
  assert.deepEqual(music.sample(state,45,11500,1.5,120),{seconds:10,played:false})
  assert.deepEqual(music.sample(state,75,31500,1.5,120),{seconds:20,played:true})
  assert.deepEqual(music.sample(state,78,33500,1.5,120),{seconds:2,played:false})
  const stats={tracks:{},days:{},modes:{}},song={setId:1,title:'a',source:'lazer'}
  music.record(stats,{...song,source:'превью'},8,true,'dt')
  assert.equal(Object.keys(stats.tracks).length,0)
  music.record(stats,song,30,true,'dt',new Date(2026,0,9))
  music.record(stats,song,5,false,'nc',new Date(2026,0,10))
  assert.equal(stats.tracks['set:1'].time,35)
  assert.equal(stats.tracks['set:1'].plays,1)
  assert.equal(stats.days['2026-1-9'],30)
  assert.equal(stats.modes.nc,5)
})
test('every OWC edition has local artwork',()=>{
  const covers=fs.readdirSync(path.join(__dirname,'../src/assets/owc'))
  for(const year of new Set(require('../src/owc.json').rows.map(t=>t.year)))
    assert.equal(covers.filter(name=>name.startsWith(year+'.')).length,1)
})
test('OAuth accepts only the matching loopback response and requests identity only',async()=>{
  const {identify,redirect}=require('../src/oauth.cjs')
  const calls=[]
  let challenge
  const open=async url=>{
    const auth=new URL(url)
    assert.equal(auth.origin,'https://osu.ppy.sh')
    assert.equal(auth.pathname,'/oauth/authorize')
    assert.equal(auth.searchParams.get('scope'),'identify')
    assert.equal(auth.searchParams.has('client_secret'),false)
    assert.equal(auth.searchParams.get('redirect_uri'),redirect)
    challenge=auth.searchParams.get('code_challenge')
    const invalid=await fetch(redirect+'?state=bad&code=bogus')
    assert.equal(invalid.status,400)
    const good=await fetch(redirect+'?state='+auth.searchParams.get('state')+'&code=test-code')
    assert.equal(good.status,200)
  }
  const request=async(url,params)=>{
    assert.equal(new URL(url).origin,'https://osu.ppy.sh')
    assert.equal(params.redirect,'error')
    calls.push(new URL(url).pathname)
    if(url.endsWith('/oauth/token')){
      assert.equal(params.body.get('code'),'test-code')
      assert.equal(require('node:crypto').createHash('sha256').update(params.body.get('code_verifier')).digest('base64url'),challenge)
      return Response.json({access_token:'fake-token',refresh_token:'unused'})
    }
    assert.equal(params.headers.Authorization,'Bearer fake-token')
    return Response.json({id:42,username:'Test',email:'excluded'})
  }
  assert.deepEqual(await identify({id:'123',secret:'test-only-not-real'},open,AbortSignal.timeout(6000),request),{id:42,username:'Test'})
  assert.deepEqual(calls,['/oauth/token','/api/v2/me','/api/v2/oauth/tokens/current'])
})
test('identity link cannot be made from a lookup, swapped on refresh or restored after logout',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-test-id-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const crypto={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:s=>s.toString()}
  const factory=require('../src/identity.cjs')
  const user={id:25,username:'Example'}
  const init=()=>factory(dir,crypto,()=>{},async()=>user,async()=>({id:39,username:'Other'}))
  const id=init()
  assert.equal((await id('info')).account,null)
  assert.ok((await id('search','mrekk')).error)
  assert.equal((await id('login',{})).account.id,25)
  assert.equal((await init()('info')).account.username,'Example')
  assert.ok((await id('refresh')).error)
  assert.equal((await id('info')).account.id,25)
  await id('logout')
  assert.equal((await init()('info')).account,null)
})
test('storyboard handles animation frames, layer selection, loops, curves and seeks',()=>{
  const {parse,frame,at,value,ease}=require('../src/storyboard.js')
  const board=parse('[Events]\nVideo,-45,"clip.mp4"\nSprite,Fail,Centre,"skip.png",0,0\n F,0,0,50,0,1\nAnimation,Foreground,Centre,"sb\\art.jpg",320,240,3,100,LoopOnce\n L,1000,3\n  F,0,0,400,0,1\n  R,0,0,400,0,3\n M,0,1000,2200,320,240,360,240')
  assert.equal(board.video.offset,-45)
  assert.equal(board.sprites.length,1)
  const s=board.sprites[0]
  assert.equal(s.start,1000)
  assert.equal(s.end,2200)
  assert.equal(frame(s,1000),'sb/art0.jpg')
  assert.equal(frame(s,1900),'sb/art2.jpg')
  assert.equal(value(at(s.channels.F,2000),2000),.5)
  assert.equal(value(at(s.channels.F,1100),1100),.25)
  assert.equal(value(at(s.channels.M,1600),1600),340)
  for(let i=0;i<=34;i++)assert.ok(Number.isFinite(ease(i,.75)))
})
test('stable exposes local storyboard media only, not paths in untrusted events',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-test-sb-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const map=path.join(dir,'test.osu')
  fs.writeFileSync(map,'[General]\nWidescreenStoryboard: 1\n[Events]\nVideo,0,"clip.webm"\n[HitObjects]\n')
  fs.writeFileSync(path.join(dir,'demo.osb'),'[Events]\nSprite,Background,Centre,"../a.png",0,0')
  fs.writeFileSync(path.join(dir,'clip.webm'),'video')
  fs.writeFileSync(path.join(dir,'not-media.txt'),'test')
  const {get}=require('../src/story-files.cjs')
  const track={map:require('node:url').pathToFileURL(map).href,source:'stable'}
  assert.equal(await get(track,false),true)
  const result=await get(track,true)
  assert.equal(result.wide,true)
  assert.deepEqual(Object.keys(result.urls),['clip.webm'])
})
test('no floating fallback is created for a hidden, moved or missing taskbar',()=>{
  const display={bounds:{x:0,y:0,width:1920,height:1080},workArea:{x:0,y:0,width:1920,height:1080}}
  assert.equal(placement(display,null),null)
  assert.equal(placement(display,{x:1200,y:1078,width:500,height:48}),null)
  assert.equal(placement(display,{x:1200,y:950,width:500,height:40}),null)
  assert.equal(placement(display,{x:1200,y:1032,width:500,height:48}).y,1040)
})
test('capsule snaps to a free gap without covering centred Start, task buttons or the tray',()=>{
  const {positionCapsule}=require('../src/taskbar.cjs')
  const display={bounds:{x:0,y:0,width:1920,height:1080},workArea:{x:0,y:0,width:1920,height:1032}}
  const screen={getPrimaryDisplay:()=>display,screenToDipRect:(_,rect)=>rect}
  let visible=false,bounds,layout
  const win={setBounds:b=>{bounds=b},getBounds:()=>bounds,isVisible:()=>visible,
    showInactive:()=>{visible=true},hide:()=>{visible=false},webContents:{send:(_,r)=>{layout=r}},
    isAlwaysOnTop:()=>true}
  const run=(ranges,options)=>positionCapsule(win,screen,'0 1032 1694 1080 0 '+ranges,options)
  const gaps='60 650 1100 1694'
  run(gaps,{align:'left'})
  assert.equal(bounds.x,68)
  run(gaps,{align:'right'})
  assert.equal(bounds.x,1524)
  run(gaps,{align:'center'})
  assert.equal(bounds.x,480)
  assert.equal(Math.round(layout.position),31)
  run(gaps,{align:'free',position:61})
  assert.equal(bounds.x,1108)
  run('60 650 1600 1694',{align:'right'})
  assert.equal(bounds.x,480)
  run('60 191 1600 1694',{align:'right'})
  assert.equal(bounds.width,115)
  for(const ranges of ['60 138 1600 1694','30 380 270 900','50 2000','bad 123','30 270 340']){
    run(ranges,{align:'right'})
    assert.equal(visible,false)
  }
})
test('capsule hides immediately on missing bounds and reappears without stealing focus',()=>{
  const {positionCapsule}=require('../src/taskbar.cjs')
  const screen={getPrimaryDisplay:()=>({bounds:{x:0,y:0,width:1920,height:1080},workArea:{x:0,y:0,width:1920,height:1032}}),
    screenToDipRect:(_,rect)=>rect}
  let showing=false,bounds,shows=0
  const win={setBounds:b=>{bounds=b},getBounds:()=>bounds,isVisible:()=>showing,
    showInactive:()=>{shows++;showing=true},hide:()=>{showing=false},webContents:{send:()=>{}},
    isAlwaysOnTop:()=>true,moveTop(){},setAlwaysOnTop(){}}
  const signal=s=>positionCapsule(win,screen,s)
  signal('missing')
  assert.equal(showing,false)
  signal('1181 1032 1694 1080 1')
  assert.equal(showing,true)
  signal('missing')
  assert.equal(showing,false)
  signal('missing')
  assert.equal(shows,1)
  signal('1181 1032 1694 1080 0')
  assert.equal(showing,true)
  assert.equal(shows,2)
})
test('capsule tells the visibility probe its actual centre at 150% scaling',()=>{
  const {positionCapsule}=require('../src/taskbar.cjs')
  const screen={getPrimaryDisplay:()=>({bounds:{x:0,y:0,width:1280,height:720},workArea:{x:0,y:0,width:1280,height:688}}),
    screenToDipRect:(_,r)=>({x:r.x/1.5,y:r.y/1.5,width:r.width/1.5,height:r.height/1.5})}
  let bounds,layout
  const win={setBounds:b=>{bounds=b},getBounds:()=>bounds,isVisible:()=>true,isAlwaysOnTop:()=>true,
    webContents:{send:(event,rect)=>{assert.equal(event,'pill-layout');layout=rect}}}
  const left=positionCapsule(win,screen,'900 1032 1650 1080 0',{align:'left',size:'small'})
  assert.equal(left,1008)
  assert.deepEqual(layout,{left:0,top:0,width:128,height:28,travel:356})
  const right=positionCapsule(win,screen,'900 1032 1650 1080 0',{align:'right',size:'small'})
  assert.equal(right-left,layout.travel*1.5)
})
test('direct sign-in needs an authenticated official session and extracts only the current ID and name',async()=>{
  const {official,verifiedUser,currentProfile}=require('../src/site-login.cjs')
  assert.ok(official('https://osu.ppy.sh/'))
  for(const url of ['https://osu.ppy.sh.example.com/','http://osu.ppy.sh/','https://osu.ppy.sh@other.com/','file:///test'])assert.equal(official(url),false)
  const html='<script id="json-current-user" type="application/json">{"id":12,"username":"Example","other":"ignored"}</script>'
  assert.equal(currentProfile('<script id="json-current-user">{}</script>'),null)
  assert.equal(currentProfile('<script id="json-profile">{"id":42,"username":"Someone"}</script>'),null)
  const session={fetch:async(url,options)=>{
    assert.equal(options.redirect,'error')
    assert.equal(url,'https://osu.ppy.sh/')
    return new Response(html,{status:session.status})
  }}
  session.status=401
  assert.equal(await verifiedUser(session),null)
  session.status=200
  assert.deepEqual(await verifiedUser(session),{id:12,username:'Example'})
})
test('empty storyboard templates do not enable playback',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-empty-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const map=path.join(dir,'empty.osu')
  fs.writeFileSync(map,'[Events]\n0,0,"bg.jpg"\n')
  fs.writeFileSync(path.join(dir,'empty.osb'),'[Events]\n//Storyboard Layer 0 (Background)')
  assert.equal(await require('../src/story-files.cjs').get({map:require('node:url').pathToFileURL(map).href,source:'stable'},false),false)
})
test('only map events with available media enable visuals, regardless of tournament',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-scenes-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const map=path.join(dir,'track.osu')
  const track={map:require('node:url').pathToFileURL(map).href,source:'stable',setId:2665984}
  const {get}=require('../src/story-files.cjs')
  fs.writeFileSync(path.join(dir,'extra.mp4'),'unreferenced')
  fs.writeFileSync(map,'[Events]\n0,0,"bg.jpg"\n[HitObjects]\n1,2,3,4,5')
  assert.equal(await get(track,false),false)
  fs.writeFileSync(map,'[Events]\nVideo,0,"missing.mp4"')
  assert.equal(await get(track,false),false)
  fs.writeFileSync(map,'[Events]\n0,0,"bg.jpg"')
  fs.writeFileSync(path.join(dir,'story.osb'),'[Events]\nSprite,Foreground,Centre,"SB\\Art.png",320,240\n F,0,0,100,0,1')
  assert.equal(await get(track,false),false)
  fs.mkdirSync(path.join(dir,'SB'))
  fs.writeFileSync(path.join(dir,'SB','Art.png'),'image')
  assert.equal(await get({...track,setId:1},false),true)
})
test('cover export preserves exact bytes from extensionless lazer files and rejects other sources',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-cover-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const {save,format}=require('../src/cover.cjs')
  const src=path.join(dir,'hash'),dst=path.join(dir,'saved.png')
  const cover=require('node:url').pathToFileURL(src).href
  const track={artist:'Artist',title:'Title / Test',cover}
  const bytes=Buffer.from('89504e470d0a1a0a0000000d49484452','hex')
  fs.writeFileSync(src,bytes)
  assert.equal(await save(track,cover,(name,ext)=>{
    assert.equal(ext,'png')
    assert.equal(name,'Artist - Title _ Test - cover.png')
    return dst
  }),'saved')
  assert.deepEqual(fs.readFileSync(dst),bytes)
  assert.equal(await save(track,cover,()=>undefined),'cancel')
  assert.equal(await save(track,cover+'other',()=>assert.fail()),'error')
  assert.equal(await save(track,cover,()=>dst+'.exe'),'error')
  assert.equal(format(Buffer.from('ffd8ffe0','hex')),'jpg')
  assert.equal(format(Buffer.from('RIFF1234WEBP')),'webp')
  assert.equal(format(Buffer.from('invalid')),undefined)
})

test('media artwork is a small JPEG data URL of a known local cover only',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-artwork-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const {thumbnail}=require('../src/cover.cjs')
  const src=path.join(dir,'bg.jpg'),cover=require('node:url').pathToFileURL(src).href
  fs.writeFileSync(src,Buffer.from('ffd8ffe000104a464946','hex'))
  let resized
  const images={createFromBuffer:()=>({
    isEmpty:()=>false,getSize:()=>({width:1920,height:1080}),
    resize:size=>{resized=size;return {toJPEG:q=>Buffer.from('jpeg'+q)}},
    toJPEG:()=>assert.fail('not resized')
  })}
  const track={cover}
  assert.deepEqual(await thumbnail(track,cover,images),
    {src:'data:image/jpeg;base64,'+Buffer.from('jpeg85').toString('base64'),sizes:'512x288',type:'image/jpeg'})
  assert.deepEqual(resized,{width:512,height:288,quality:'good'})
  assert.equal(await thumbnail(track,cover+'x',images),null)
  assert.equal(await thumbnail({cover:'https://a/b.jpg'},'https://a/b.jpg',images),null)
  fs.writeFileSync(src,'not an image')
  assert.equal(await thumbnail(track,cover,images),null)
})

test('Windows media sessions get a named Start menu shortcut with a fixed app ID',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-identity-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const {id,shortcut,register}=require('../src/app-identity.cjs')
  const launcher=path.join(dir,'osu!wave V2.exe')
  fs.writeFileSync(launcher,'')
  let ids=[],written=[]
  const app=(packaged)=>({isPackaged:packaged,getAppPath:()=>path.join(dir,'repo'),getPath:()=>dir,setAppUserModelId:v=>ids.push(v)})
  const shell={readShortcutLink:()=>assert.fail('no shortcut yet'),writeShortcutLink:(...a)=>{written.push(a);return true}}
  assert.deepEqual(shortcut(app(true),launcher,'C:\\app\\osu-wave.exe'),
    {target:launcher,args:'',icon:launcher,iconIndex:0,appUserModelId:id,description:'osu!wave'})
  const dev=shortcut(app(false),undefined,'C:\\electron.exe')
  assert.equal(dev.target,'C:\\electron.exe')
  assert.equal(dev.args,'"'+path.join(dir,'repo')+'"')
  assert.equal(register(app(true),shell,launcher,'linux'),false)
  assert.deepEqual(ids,[])
  assert.equal(register(app(true),shell,launcher,'win32'),true)
  assert.deepEqual(ids,[id])
  assert.equal(written[0][0],path.join(dir,'Microsoft','Windows','Start Menu','Programs','osu!wave.lnk'))
  assert.equal(written[0][1],'create')
  assert.equal(written[0][2].appUserModelId,id)
})

test('site login persists immediately and stays linked if public collections fail',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-login-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const crypto={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:s=>s.toString()}
  let requests=0
  const init=()=>require('../src/identity.cjs')(dir,crypto,()=>{},undefined,
    async()=>{requests++;throw Error('offline')},async()=>({id:62,username:'TestUser'}))
  const id=init()
  const {account}=await id('site')
  assert.equal(requests,0)
  assert.equal(account.username,'TestUser')
  assert.equal(account.updated,0)
  await assert.rejects(id('refresh'),/offline/)
  assert.equal((await init()('info')).account.id,62)
  await id('logout')
  assert.equal((await init()('info')).account,null)
})
test('login window reads a fresh verified session, never the profile being viewed',async()=>{
  const {windowUser}=require('../src/site-login.cjs')
  const vm=require('node:vm')
  let status=401,requests=0
  const origin='https://osu.ppy.sh'
  const wc={getURL:()=>origin+'/users/99',executeJavaScriptInIsolatedWorld:(world,[{code}])=>{
    assert.equal(world,1001)
    return vm.runInNewContext(code,{location:{origin},AbortSignal,fetch:async(url,opt)=>{
      assert.equal(opt.credentials,'same-origin')
      assert.equal(opt.redirect,'error')
      requests++
      assert.equal(url,origin+'/')
      if(status!==200)return new Response('Verification required',{status})
      return new Response('<script id="json-current-user">{"id":12,"username":"Example","private":"ignored"}</script>')
    }})
  }}
  assert.equal(await windowUser(wc),null)
  assert.equal(requests,1)
  status=200
  assert.deepEqual({...await windowUser(wc)},{id:12,username:'Example'})
  wc.getURL=()=> 'https://other.invalid/'
  assert.equal(await windowUser(wc),null)
  assert.equal(requests,2)
})

test('repeat sign-in restores the same window and rechecks the pending session',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-resume-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const crypto={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s)}
  const calls=[]
  const win={isDestroyed:()=>false,isMinimized:()=>true,restore:()=>calls.push('restore'),
    show:()=>calls.push('show'),focus:()=>calls.push('focus')}
  const id=require('../src/identity.cjs')(dir,crypto,null,undefined,undefined,(signal,ready)=>new Promise(resolve=>{
    ready(()=>require('../src/site-login.cjs').resumeLogin(win,()=>{
      calls.push('check')
      resolve({id:42,username:'Test'})
    }))
  }))
  const pending=id('site')
  await id('resume')
  assert.equal((await pending).account.id,42)
  await id('resume')
  assert.deepEqual(calls,['restore','show','focus','check'])
})
