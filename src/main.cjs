const {app,BrowserWindow,Tray,Menu,nativeImage,ipcMain,dialog,screen,shell,clipboard,globalShortcut,safeStorage,session,powerMonitor}=require('electron')
const miniWindow=require('./mini-window.cjs')
const fs=require('node:fs'),path=require('node:path')
const createLibrary=require('./library.cjs')
const {distinctRoots,findGameFolders}=require('./sources.cjs')
const {pathToFileURL}=require('node:url')
const join=path.join
let win,tray,view='full',fullBounds,roots,autoDiscover=false
let pill,pillReady=false,detachBar,customCursor=true
const hasTaskbar=process.platform==='win32'
let barMode=hasTaskbar?'auto':'off'
const capsuleView=require('./capsule.js')
let capsuleDisplay=capsuleView.read()
let media={label:'osu!wave',playing:false,speed:'nm',volume:40}
let menuKey
const library=createLibrary(()=>send('sync'))
const config=join(app.getPath('userData'),'folders.json')
const cache=join(app.getPath('userData'),'library-v1.json')
const keys=require('./shortcuts.js')
const {tr,setLanguage,language}=require('./i18n.js')
const downloads=join(app.getPath('userData'),'OWC')
// Snapshot before the first library scan or migration writes to disk.
const freshProfile=![config,cache,downloads,...['profile.bin','before-v2.json','mini-position.json']
  .map(file=>join(app.getPath('userData'),file))].some(file=>fs.existsSync(file))
const registered=new Set()
let hideAfterMini=false,fullShortcut=''
function runKey(id){
  if(id==='bar'&&!hasTaskbar)return
  if(id==='bar')return barMode==='visible'?send('taskbar',false):showBar()
  if(id==='mini'){
    if(view==='mini'&&win.isVisible()&&!win.isMinimized())return hideAfterMini?win.hide():mode('full')
    hideAfterMini=!win.isVisible()||win.isMinimized()
    return mode('mini')
  }
  if(id==='full')return mode('full')
  send(id)
}
function releaseKeys(){
  restoreClicks()
  fullShortcut=''
  for(const combo of registered)globalShortcut.unregister(combo)
  registered.clear()
}
app.on('will-quit',releaseKeys)
ipcMain.handle('setup',(event,lang,bindings)=>{
  if(!trusted(event))return Object.keys(keys.defaults)
  setLanguage(lang)
  releaseKeys()
  const failed=[]
  for(const id of Object.keys(keys.defaults)){
    if(id==='bar'&&!hasTaskbar)continue
    const combo=bindings?.[id]
    if(!combo)continue
    try{
      const invoke=()=>keys.mediaKey(combo)?send('mediaKey',combo):runKey(id)
      if(keys.valid(combo)&&!registered.has(combo)&&globalShortcut.register(combo,invoke)){
        registered.add(combo)
        if(id==='full'&&!keys.systemKey(combo))fullShortcut=combo
        continue
      }
    }catch{}
    failed.push(id)
  }
  menuKey=null
  syncBar()
  updateTray()
  return failed
})
let identity,libraryIndex=new Map()
let lastfm
ipcMain.handle('lastfm',(event,action,value)=>trusted(event)&&lastfm?lastfm.handle(action,value):null)
const trusted=event=>win&&!win.isDestroyed()&&event.sender===win.webContents&&event.senderFrame===win.webContents.mainFrame
const roomHash=require('./room-file.cjs').create(()=>libraryIndex)
ipcMain.handle('room-hash',(event,url)=>trusted(event)?roomHash(url):undefined)
ipcMain.handle('room-copy',(event,code)=>{
  if(!trusted(event)||!require('./room.js').validCode(code))return false
  clipboard.writeText(require('./room.js').displayCode(code))
  return true
})
ipcMain.handle('first-run',event=>trusted(event)&&freshProfile)
const discord=require('./discord.cjs').createPresence('1582377552784261264',state=>send('discordState',state),{
  onJoin:code=>{mode('full');send('roomJoin',code)}
})
ipcMain.on('discord', (event,track,receive)=>{
  if(trusted(event))discord.update(track,receive)
})
ipcMain.handle('backup-v2',(event,data)=>{
  if(!trusted(event))return false
  try{
    require('./backup.cjs').saveBackup(app.getPath('userData'),data,roots)
    return true
  }catch{return false}
})
const {createChecker,buildLabel,createUpdateAlerts}=require('./updates.cjs')
const openRelease=()=>shell.openExternal('https://github.com/tohrumeow/osu-wave/releases/latest')
let updateAlerts
// Gives the Windows media flyout and session readers the name osu!wave.
require('./app-identity.cjs').register(app,shell,process.env.OSUWAVE_LAUNCHER)
const startup=require('./startup.cjs').create(app,process.env.OSUWAVE_LAUNCHER)
ipcMain.handle('startup',(event,enabled,view)=>{
  if(!trusted(event))return {supported:false}
  return enabled===undefined?startup.read():startup.write(enabled,view)
})
const updates=createChecker({...require('../package.json'),platform:process.platform,arch:process.arch},process.env.OSUWAVE_LAUNCHER)
delete process.env.OSUWAVE_LAUNCHER
ipcMain.handle('updates',async(event,action,revision)=>{
  if(!trusted(event))return
  if(action==='version')return buildLabel(require('../package.json'))
  if(action==='check')return updateAlerts.remember(await updates())
  if(action==='notify')return updateAlerts.notify(revision)
  if(action==='open')return openRelease()
})
ipcMain.handle('identity',async(event,action,value)=>{
  if(!trusted(event))return
  try{
    const result=await identity(action,value)
    if((action==='site'||action==='login')&&result?.account&&!win.isDestroyed()){
      mode('full')
      win.focus()
    }
    return result
  }
  catch{return {error:'failed'}}
})
ipcMain.handle('copy-map',(event,id)=>{
  if(!trusted(event))return false
  const url=require('./share.cjs').link(id)
  if(!url)return false
  try{clipboard.writeText(url);return true}catch{return false}
})
ipcMain.handle('transfer',async(event,action,payload)=>{
  if(!trusted(event))return {error:true}
  const filters=[{name:'osu!wave',extensions:['wavebackup']}]
  const last=join(app.getPath('userData'),'before-transfer.wavebackup')
  const max=24*1024*1024
  try{
    if(action==='has')return fs.existsSync(last)
    if(action==='hasLegacy')return fs.existsSync(join(app.getPath('userData'),'before-v2.json'))
    if(action==='legacy')return await require('./backup.cjs').readBackup(app.getPath('userData'))
    if(action==='import'||action==='restore'){
      const file=action==='restore'?last:(await dialog.showOpenDialog(win,{title:tr('Импорт'),filters,properties:['openFile']})).filePaths[0]
      if(!file)return
      const stat=await fs.promises.lstat(file)
      if(!stat.isFile()||stat.size>max||!file.toLowerCase().endsWith('.wavebackup'))return {error:true}
      return {data:await fs.promises.readFile(file,'utf8')}
    }
    if(typeof payload!=='string'||Buffer.byteLength(payload)>max||JSON.parse(payload)?.format!=='osu-wave-data')return {error:true}
    if(action==='backup'){
      const tmp=last+'.'+require('node:crypto').randomUUID()+'.tmp'
      try{
        await fs.promises.writeFile(tmp,payload,{mode:0o600,flag:'wx'})
        await fs.promises.rename(tmp,last)
      }finally{await fs.promises.unlink(tmp).catch(()=>{})}
      return {saved:true}
    }
    if(action==='export'){
      const result=await dialog.showSaveDialog(win,{title:tr('Экспорт'),filters,properties:['showOverwriteConfirmation'],
        defaultPath:join(app.getPath('documents'),'osu-wave.wavebackup')})
      if(result.canceled)return
      if(!result.filePath.toLowerCase().endsWith('.wavebackup'))return {error:true}
      await fs.promises.writeFile(result.filePath,payload,{mode:0o600})
      return {saved:true}
    }
  }catch{return {error:true}}
})
ipcMain.handle('playlist-file',async(event,action,data)=>{
  if(!trusted(event))return
  const share=require('./share.cjs'),filters=[{name:'osu!wave',extensions:['osuwave']}]
  try{
    if(action==='import'){
      const {filePaths,canceled}=await dialog.showOpenDialog(win,{title:tr('Импорт плейлиста'),properties:['openFile'],filters})
      if(!canceled)return await share.read(filePaths[0])
    }else if(action==='export'){
      const payload=share.encode(data)
      const {filePath,canceled}=await dialog.showSaveDialog(win,{title:tr('Поделиться плейлистом'),
        defaultPath:join(app.getPath('downloads'),share.filename(data.name)),filters,properties:['showOverwriteConfirmation']})
      if(canceled)return
      await share.write(filePath,payload)
      return {saved:true}
    }
  }catch{return {error:true}}
})
let lyricFiles,lookupLyrics
let translateTitle
ipcMain.handle('translate-title',(event,audio,language,target)=>{
  if(!trusted(event)||!libraryIndex.has(audio)||!audio.startsWith('file:'))return
  translateTitle??=require('./title-lookup.cjs').create()
  return translateTitle(libraryIndex.get(audio),language,target)
})
ipcMain.handle('lyrics',async(event,audio,action,options)=>{
  if(!trusted(event)||!libraryIndex.has(audio)||!audio.startsWith('file:'))return {error:true}
  if(action==='lookup'){
    lookupLyrics??=require('./lyrics-online.cjs').create()
    return lookupLyrics(libraryIndex.get(audio),options?.duration,options?.backup===true)
  }
  lyricFiles??=require('./lyrics-file.cjs').create(app.getPath('userData'),async()=>{
    const result=await dialog.showOpenDialog(win,{title:tr('Текст песни'),properties:['openFile'],
      filters:[{name:'LRC / TXT',extensions:['lrc','txt']}]})
    if(!result.canceled)return result.filePaths[0]
  })
  return lyricFiles(audio,action,options)
})
ipcMain.handle('save-wrapped',async(event,png)=>{
  if(!trusted(event)||typeof png!=='string'||png.length>9*1024*1024||!png.startsWith('data:image/png;base64,'))return 'error'
  try{
    const data=Buffer.from(png.slice(22),'base64')
    if(data.toString('hex',0,16)!=='89504e470d0a1a0a0000000d49484452'||data.readUInt32BE(16)!==1080||data.readUInt32BE(20)!==1350)return 'error'
    const result=await dialog.showSaveDialog(win,{
      title:tr('Сохранить PNG'),defaultPath:join(app.getPath('pictures'),'osu-wave-wrapped.png'),
      filters:[{name:'PNG',extensions:['png']}],properties:['showOverwriteConfirmation']
    })
    if(result.canceled)return
    if(path.extname(result.filePath).toLowerCase()!=='.png')return 'error'
    await fs.promises.writeFile(result.filePath,data)
    return 'saved'
  }catch{return 'error'}
})
ipcMain.handle('save-cover',async(event,audio,cover)=>{
  if(!trusted(event))return 'error'
  try{
    return await require('./cover.cjs').save(libraryIndex.get(audio),cover,async(name,ext)=>{
      const result=await dialog.showSaveDialog(win,{
        title:tr('Сохранить оригинал'),defaultPath:join(app.getPath('pictures'),name),
        filters:[{name:ext.toUpperCase(),extensions:[ext]}]
      })
      if(!result.canceled)return result.filePath
    })
  }catch{return 'error'}
})
ipcMain.handle('media-artwork',async(event,audio,cover)=>{
  if(!trusted(event))return null
  try{return await require('./cover.cjs').thumbnail(libraryIndex.get(audio),cover,nativeImage)}catch{return null}
})
let hitSkins=new Map()
ipcMain.handle('hit-skins',async event=>{
  if(!trusted(event))return []
  const current=roots
  const found=await require('./hitsounds.cjs').installed(current,library.skins())
  if(current!==roots)return []
  hitSkins=found
  return Array.from(hitSkins.keys()).sort((a,b)=>a.localeCompare(b))
})
ipcMain.handle('hit-objects',async(event,audio,index,skin)=>{
  if(!trusted(event)||!libraryIndex.has(audio))return
  try{return await require('./hitsounds.cjs').load(libraryIndex.get(audio),index,hitSkins.get(skin))}catch{}
})
ipcMain.handle('story',async(event,audio,load)=>{
  if(!trusted(event)||!libraryIndex.has(audio))return
  try{return await require('./story-files.cjs').get(libraryIndex.get(audio),load===true)}
  catch{return null}
})
let syncing=false
ipcMain.handle('profile',async(event,key)=>{
  if(!trusted(event)||syncing||typeof key!=='string'||key.length>200)return
  syncing=true
  try{return await require('./profile.cjs').connect(key)}
  catch{return null}
  finally{syncing=false}
})
ipcMain.handle('gallery',async(event,action,group,index)=>{
  if(!trusted(event))return
  const gallery=require('./gallery.cjs')
  if(action==='list')return gallery.catalog
  const url=gallery.link(action,group,index)
  if(!url)return false
  try{await shell.openExternal(url);return true}catch{return false}
})
ipcMain.handle('artist-data',async(event,action,name,entry)=>{
  if(!trusted(event))return
  if(action==='popular')return require('./popular.json')
  if(action==='directory')return require('./featured.json')
  if(!['links','more','open','songs'].includes(action))return
  try{
    if(action==='songs')return await require('./artist-links.cjs').songs(name)
    const data=await require('./artist-links.cjs').resources(name,action==='more')
    if(action!=='open')return data
    const target=data?.links.find(t=>t.group===entry?.group&&t.label===entry?.label)
    if(!target)return false
    await shell.openExternal(target.url)
    return true
  }catch{return false}
})
ipcMain.handle('catalogue',()=>require('./owc.json').rows)
ipcMain.handle('map',async(_,action,id)=>{
  const t=require('./owc.json').rows.find(row=>row.mapId===id)
  if(action==='set'&&Number.isSafeInteger(id)&&id>0)
    return shell.openExternal('https://osu.ppy.sh/beatmapsets/'+id)
  if(action==='site' && t){
    await shell.openExternal('https://osu.ppy.sh/beatmapsets/'+t.setId+'#osu/'+t.mapId)
    return true
  }
  if(action==='folder' && fs.existsSync(downloads))return shell.openPath(downloads)
  return false
})
// Reassert the capsule's z-order while Explorer animates the main window.
function keepCapsule(){
  if(!pill || pill.isDestroyed() || !pill.isVisible())return
  pill.moveTop()
}
function guardTransition(){
  keepCapsule()
  for(const ms of [35,110,220,350,520])setTimeout(keepCapsule,ms)
}
function logo(){
  const file=join(__dirname,'..','wave.png')
  return nativeImage.createFromPath(fs.existsSync(file)?file:join(__dirname,'..','dist','wave.png'))
}
// The draggable area of the mini window does not receive DOM mouse events.
let hoverTimer,miniDelay=1600,miniPinned=true,miniLayout,fullMaximized=false
let dimensions=miniWindow.size(),passing=false,inside=false
let fullscreenMonitor,hideFullscreen=false,pinRecovery
const wayland=process.platform==='linux'&&app.commandLine.getSwitchValue('ozone-platform')!=='x11'&&
  (process.env.XDG_SESSION_TYPE==='wayland'||!!process.env.WAYLAND_DISPLAY)
const alphaSupported=process.platform==='win32'||process.platform==='darwin'
ipcMain.handle('mini-support',()=>({alpha:alphaSupported,position:!wayland,pass:!wayland,fullscreen:hasTaskbar}))
function watchFullscreen(){
  if(view==='mini'&&hideFullscreen)fullscreenMonitor?.watch()
}
function applyPin(){
  if(view!=='mini'||win.isDestroyed()||wayland)return
  if(hasTaskbar&&miniPinned)miniWindow.pin(win)
  else win.setAlwaysOnTop(miniPinned,'floating')
  if(miniPinned)pinRecovery?.schedule()
  else pinRecovery?.cancel()
}
function restoreClicks(){
  if(!passing)return
  passing=false
  if(win.isDestroyed())return
  win.setIgnoreMouseEvents(false)
  updateTray()
  watchMini()
}
ipcMain.handle('mini-pass',(event,expected)=>{
  if(!trusted(event)||wayland||view!=='full'||!fullShortcut||expected!==fullShortcut||
    !registered.has(fullShortcut)||!globalShortcut.isRegistered(fullShortcut))return false
  mode('mini')
  try{
    win.setIgnoreMouseEvents(true)
    passing=true
    updateTray()
    watchMini()
    win.blur()
    return true
  }catch{
    mode('full')
    return false
  }
})
ipcMain.on('mini-inside',(event,over)=>{
  if(wayland&&trusted(event))inside=over===true
})
ipcMain.on('mini-delay',(event,ms,pinned,width,alpha,action,hide)=>{
  if(!trusted(event)||!Number.isInteger(ms)||ms< -1||ms>10000)return
  const prev=dimensions
  if(hasTaskbar&&typeof hide==='boolean'&&hide!==hideFullscreen){
    hideFullscreen=hide
    if(hide)watchFullscreen()
    else fullscreenMonitor.stop(true)
  }
  dimensions=miniWindow.size(width,alpha)
  if(action==='reset')miniLayout.reset()
  if(view==='mini'){
    if(dimensions.width!==prev.width||action==='reset')miniLayout.apply(dimensions.width,action)
    if(alphaSupported&&dimensions.alpha!==prev.alpha)win.setOpacity(dimensions.alpha/100)
  }
  const changed=miniDelay!==ms
  miniDelay=ms
  if(typeof pinned==='boolean'&&miniPinned!==pinned){
    miniPinned=pinned
    applyPin()
  }
  if(view==='mini'&&changed)watchMini()
})
function watchMini(){
  clearInterval(hoverTimer)
  send('miniIdle',passing?'pass':false)
  if(passing)return
  if(miniDelay<0||view!=='mini'||!win.isVisible()||win.isMinimized())return
  let outside=Date.now(),idle=false
  hoverTimer=setInterval(()=>{
    if(win.isDestroyed())return clearInterval(hoverTimer)
    let over=inside
    if(!wayland){
      const p=screen.getCursorScreenPoint(),b=win.getBounds()
      over=p.x>=b.x&&p.x<b.x+b.width&&p.y>=b.y&&p.y<b.y+b.height
    }
    if(over)outside=Date.now()
    const next=!over&&Date.now()-outside>=miniDelay
    if(idle!==next){idle=next;send('miniIdle',idle)}
  },75)
}
function mode(next){
  restoreClicks()
  if(next!=='mini')pinRecovery?.cancel()
  if(next!=='mini'||fullscreenMonitor?.hidden())fullscreenMonitor?.stop()
  if(next==='bar'){
    if(!hasTaskbar)return
    showBar()
    win.hide()
    return
  }
  if(win.isMinimized())win.restore()
  if(view===next){
    if(next==='mini'&&!wayland)win.showInactive()
    else win.show()
    applyPin()
    watchFullscreen()
    return
  }
  if(view==='full'){
    fullMaximized=win.isMaximized()
    fullBounds=win.getNormalBounds()
    if(fullMaximized)win.unmaximize()
  }else miniLayout.leave()
  view=next
  win.setMinimumSize(1,1)
  win.setResizable(true)
  if(!wayland)win.setAlwaysOnTop(false)
  if(next==='mini'){
    miniLayout.apply(dimensions.width)
    if(alphaSupported)win.setOpacity(dimensions.alpha/100)
    win.setResizable(false)
  }else{
    if(alphaSupported)win.setOpacity(1)
    if(wayland)win.setSize(fullBounds.width,fullBounds.height)
    else win.setBounds(miniWindow.restoreLibrary(fullBounds,screen.getAllDisplays(),screen.getDisplayMatching(win.getBounds())))
    win.setMinimumSize(820,550)
    if(fullMaximized)win.maximize()
  }
  if(next==='mini'&&!wayland)win.showInactive()
  else win.show()
  watchMini()
  applyPin()
  watchFullscreen()
}
function send(action,value){
  if(win && !win.isDestroyed())win.webContents.send('action',action,value)
}

function showBar(){
  if(barMode==='off')return send('taskbar',true)
  barMode='visible'
  syncBar()
  updateTray()
}
function stopProbe(){
  detachBar?.()
  detachBar=null
}

// Keep playback and library in the original window. Start the lightweight
// controller and the geometry probe only when the capsule is actually needed.
function syncBar(){
  if(!hasTaskbar)return
  if(barMode!=='visible'){
    if(pill && !pill.isDestroyed())pill.destroy()
    return
  }
  if(!pill){
    pill=new BrowserWindow({width:162,height:32,minWidth:1,minHeight:1,show:false,frame:false,resizable:false,
      focusable:false,skipTaskbar:true,hasShadow:false,thickFrame:false,roundedCorners:false,
      transparent:true,backgroundColor:'#00000000',
      webPreferences:{preload:join(__dirname,'pill-preload.cjs'),sandbox:true}})
    pill.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    pill.webContents.on('will-navigate',e=>e.preventDefault())
    pill.webContents.once('did-finish-load',()=>{pillReady=true;syncBar()})
    pill.on('closed',()=>{
      stopProbe()
      pillReady=false
      pill=null
    })
    pill.loadFile(join(__dirname,'pill.html'))
  }
  if(pillReady){
    pill.webContents.send('media',{...media,customCursor,language:language(),capsuleDisplay})
    detachBar??=require('./taskbar.cjs').attach(pill,screen,()=>capsuleDisplay)
  }
}
ipcMain.on('capsule-display',(event,prefs)=>{
  if(!hasTaskbar||!trusted(event))return
  const previous=capsuleDisplay
  capsuleDisplay=capsuleView.read(prefs)
  if(previous.align!==capsuleDisplay.align&&tray)updateTray()
  if(previous.size!==capsuleDisplay.size||previous.position!==capsuleDisplay.position)detachBar?.relayout()
  if(pillReady)pill.webContents.send('pill-style',capsuleDisplay)
})
ipcMain.on('pill',(event,id,value)=>{
  if(event.sender!==pill?.webContents)return
  if(id==='position'&&Number.isInteger(value)&&value>=0&&value<=100)send('capsulePosition',value)
  if(['play','prev','next'].includes(id))send(id)
  if(id==='volume' && Number.isInteger(value) && value>=0 && value<=100)send(id,value)
  if(id==='full'||id==='mini')mode(id)
  if(id==='hide')send('taskbar',false)
  if(id==='menu')tray.popUpContextMenu()
})
ipcMain.on('appearance',(_,enabled,cursor)=>{
  customCursor=cursor
  if(!hasTaskbar)return
  if(!enabled)barMode='off'
  else if(barMode==='off')barMode='visible'
  syncBar()
  updateTray()
})
function status(_,state){
  media=state
  media.label=String(media.label||'osu!wave').slice(0,120)
  // Leave the play control available on pause. Hiding it is persistent.
  if(media.playing && barMode==='auto')barMode='visible'
  syncBar()
  updateTray()
}
function updateTray(){
  const {label,playing,speed}=media
  const key=JSON.stringify([label,playing,speed,barMode,media.rate,passing,capsuleDisplay.align])
  if(key===menuKey)return
  menuKey=key
  win.webContents.send('action','barState',barMode==='visible')
  tray.setToolTip(label)
  tray.setContextMenu(Menu.buildFromTemplate([
    {label,enabled:false},
    ...passing?[{label:tr('Вернуть управление'),click:restoreClicks}]:[],
    ...[['Назад','prev'],[playing?'Пауза':'Играть','play'],['Дальше','next']].map(([label,id])=>({label:tr(label),click:()=>send(id)})),
    {type:'separator'},
    ...[['DC   ×0.75','dc'],['HT   ×0,75','ht'],['Обычная   ×1','nm'],['DT   ×1,5','dt'],['NC   ×1,5','nc'],
      ...speed==='custom'?[[media.rate+'×','custom']]:[]].map(([label,id])=>({
      label:tr(label),type:'radio',checked:(speed||'nm')===id,click:()=>send(id)
    })),
    {type:'separator'},{label:tr('Библиотека'),click:()=>mode('full')},
    {label:tr('Мини-плеер'),click:()=>mode('mini')},
    {label:tr('Настроить мини-плеер'),click:()=>{mode('full');send('miniSettings')}},
    ...hasTaskbar?[barMode==='visible'
      ? {label:tr('Скрыть с панели задач'),click:()=>send('taskbar',false)}
      : {label:tr('Показать на панели задач'),click:showBar},
    {label:tr('Оставить только капсулу'),click:()=>mode('bar')},
    {label:tr('Положение капсулы'),submenu:Object.entries({left:'Слева',center:'По центру',right:'Справа',free:'Свободно'})
      .map(([align,title])=>({type:'radio',label:tr(title),checked:align===capsuleDisplay.align,
        click:()=>send('capsuleAlign',align)}))},
    {label:tr('Настроить капсулу'),click:()=>{mode('full');send('capsuleOpen')}}]:[],
    {type:'separator'},{label:tr('Выход'),click:()=>app.quit()}
  ]))
}
const findSources=()=>findGameFolders({appData:app.getPath('appData'),home:app.getPath('home')},roots)
ipcMain.handle('find-sources',event=>trusted(event)?findSources():[])
ipcMain.handle('tempo-batch',(event,action)=>trusted(event)?library.tempoBatch(action,cache):undefined)
ipcMain.handle('library',async(event,action,previous)=>{
  if(!trusted(event))return
  // Old OWC downloads can be opened in Explorer to install in osu!. They
  // are no longer a desktop playback source, including after a cache restore.
  const visibleLibrary=result=>{
    if(!result)return
    const hasDownloads=fs.existsSync(downloads)
    const {visible,transport}=require('./media-index.cjs')
    libraryIndex=new Map()
    const tracks=result.tracks.map(t=>{
      libraryIndex.set(t.audio,t)
      return visible(t)
    })
    return transport({...result,tracks,roots,hasDownloads},previous)
  }
  if(action==='cache'){
    if(autoDiscover)roots=(await findSources()).map(s=>s.root)
    const saved=await library.restore(roots,cache)
    return visibleLibrary(saved)
  }
  let next=roots
  if(action==='refresh'&&autoDiscover&&!roots.length){
    const found=await findSources()
    if(found.length)next=found.map(s=>s.root)
  }
  if(action==='add'){
    const result=await dialog.showOpenDialog(win,{title:tr('Папка Songs или папка с client.realm'),properties:['openDirectory']})
    if(result.canceled)return
    next=distinctRoots([...roots,...result.filePaths],downloads)
    if(next.length===roots.length)return {notice:'Эта папка уже подключена'}
  }else if(typeof action?.connect==='string'){
    const found=(await findSources()).find(s=>s.root===action.connect)
    if(!found)return {notice:'Папка недоступна. Повторите поиск.'}
    next=distinctRoots([...roots,found.root],downloads)
  }else if(typeof action?.disconnect==='string'){
    next=roots.filter(p=>p!==action.disconnect)
  }
  // A new listener may install osu! after starting the player for the first
  // time. Only persist an empty list when the user explicitly disconnects.
  const updated=next!==roots
  if(updated){hitSkins.clear();cursorFiles=[]}
  if(updated||roots.length&&!fs.existsSync(config)){
    fs.writeFileSync(config+'.tmp',JSON.stringify(next))
    fs.renameSync(config+'.tmp',config)
    roots=next
    autoDiscover=false
  }
  const paths=roots
  const incremental=updated||action==='auto'
  const result=await library.refresh(paths,incremental)
  if(result && !result.errors.length)await library.save(paths,cache).catch(()=>{})
  return visibleLibrary(result)
})
let cursorFiles=[]
let systemCursor
ipcMain.handle('system-cursor',(event,action,value)=>{
  if(!trusted(event)||!hasTaskbar)return 'error'
  if(action==='test'&&!win.isFocused())return 'error'
  systemCursor??=require('./system-cursor.cjs').create(nativeImage)
  return systemCursor.handle(action,value)
})
app.on('before-quit',()=>systemCursor?.stop())
ipcMain.handle('list-cursors',async event=>{
  if(!trusted(event))return []
  const current=roots,cursors=require('./skin-cursor.cjs')
  const found=await cursors.installedCursors(current,library.skins())
  if(current!==roots)return []
  cursorFiles=found
  return cursors.labels(found)
})
ipcMain.handle('pick-cursor',async(event,index)=>{
  if(!trusted(event))return
  if(index!==undefined){
    if(!Number.isInteger(index)||!cursorFiles[index])return {error:true}
    try{return await require('./skin-cursor.cjs').readInstalled(cursorFiles[index])}
    catch{return {error:true}}
  }
  const stable=roots.find(folder=>path.basename(folder).toLowerCase()==='songs')
  const skins=stable&&path.join(path.dirname(stable),'Skins')
  const result=await dialog.showOpenDialog(win,{
    title:tr('Выбрать курсор'),properties:['openFile'],
    defaultPath:skins&&fs.existsSync(skins)?skins:undefined,
    filters:[{name:'osu! / PNG',extensions:['osk','png']}]
  })
  if(result.canceled)return
  try{return await require('./skin-cursor.cjs').readCursor(result.filePaths[0])}
  catch{return {error:true}}
})
ipcMain.handle('wallpaper',async()=>{
  const result=await dialog.showOpenDialog(win,{title:tr('Фон мини-плеера'),properties:['openFile'],
    filters:[{name:tr('Изображения'),extensions:['png','jpg','jpeg','webp']}]})
  if(result.canceled)return
  return pathToFileURL(result.filePaths[0]).href
})
ipcMain.handle('preview',async(_,id)=>{
  if(!/^\d{1,10}$/.test(id))return
  const url='https://osu.ppy.sh/beatmapsets/'+id
  const html=await (await fetch(url,{signal:AbortSignal.timeout(9000),redirect:'error'})).text()
  for(const [,body] of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)){
    if(!body.includes('"preview_url"'))continue
    const data=JSON.parse(body)
    if(data.id===Number(id) && data.preview_url)return {
      artist:data.artist,title:data.title,artistUnicode:data.artist_unicode,titleUnicode:data.title_unicode,
      mapper:data.creator,setId:Number(id),source:'превью',
      audio:'https://b.ppy.sh/preview/'+id+'.mp3',
      cover:'https://assets.ppy.sh/beatmaps/'+id+'/covers/cover.jpg'
    }
  }
})
ipcMain.on('status',status)
ipcMain.on('window',(event,cmd)=>{
  if((cmd==='website'||cmd==='repository'||cmd==='osu')&&trusted(event)){
    const url=cmd==='osu'?'https://osu.ppy.sh/':cmd==='website'?'https://tohrumeow.github.io/osu-wave/':'https://github.com/tohrumeow/osu-wave'
    shell.openExternal(url).catch(()=>dialog.showErrorBox('osu!wave',url))
    return
  }
  if(cmd==='telegram' && event.sender===win?.webContents){
    const url='https://t.me/osuwave'
    shell.openExternal(url).catch(()=>dialog.showErrorBox('Telegram · @osuwave',url))
  }
  if(cmd==='mini')mode(view==='mini'?'full':'mini')
  if(cmd==='bar'||cmd==='full')mode(cmd)
  if(cmd==='hide'){fullscreenMonitor?.stop();win.hide()}
  if(cmd==='toggleBar')runKey('bar')
  if(cmd==='min'){keepCapsule();win.minimize()}
  if(cmd==='quit')app.quit()
})
if(!app.requestSingleInstanceLock())app.quit()
else app.whenReady().then(()=>{
  lastfm=require('./lastfm.cjs').create({dir:app.getPath('userData'),storage:safeStorage,sharedAccess:true,
    open:url=>shell.openExternal(url),notify:state=>send('lastfm',state)})
  app.on('before-quit',()=>lastfm?.stop())
  const openBrowser=url=>shell.openExternal(url)
  identity=require('./identity.cjs')(app.getPath('userData'),safeStorage,openBrowser,undefined,undefined,
    (signal,ready)=>require('./oauth.cjs').sharedLogin(openBrowser,signal,ready))
  const ses=session.defaultSession
  const playerPage=pathToFileURL(join(__dirname,'index.html')).href
  const localPlayer=wc=>!!wc&&wc===win?.webContents&&wc.getURL()===playerPage
  ses.setPermissionRequestHandler((wc,permission,done,details)=>
    done(permission==='fullscreen'&&details.isMainFrame&&localPlayer(wc)))
  ses.setPermissionCheckHandler((wc,permission,origin,details)=>
    ['speaker-selection','fullscreen'].includes(permission)&&details.isMainFrame&&origin.startsWith('file:')&&localPlayer(wc))
  ses.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(details,done)=>{
    const url=new URL(details.url)
    const allowed=url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&
      (['a.ppy.sh','assets.ppy.sh','b.ppy.sh'].includes(url.hostname)||
        (details.resourceType==='image'&&url.hostname==='osu.ppy.sh'&&url.pathname.startsWith('/wiki/images/shared/news/')))&&
      details.method==='GET'
    done({cancel:!allowed})
  })
  app.on('before-quit',()=>{discord.stop();identity('cancel');require('./story-files.cjs').clear()})
  const icon=logo()
  try{
    const saved=JSON.parse(fs.readFileSync(config,'utf8'))
    if(!Array.isArray(saved))throw Error('Invalid folders')
    roots=distinctRoots(saved,downloads)
  }catch{roots=[];autoDiscover=true}
  const initialView=startup.atLogin()
  win=new BrowserWindow({width:1160,height:760,minWidth:820,minHeight:550,frame:false,icon,show:!initialView,
    backgroundColor:'#141416',webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,backgroundThrottling:false}})
  miniLayout=miniWindow.layout(win,screen,join(app.getPath('userData'),'mini-position.json'),wayland)
  if(hasTaskbar){
    fullscreenMonitor=require('./mini-fullscreen.cjs').monitor(win,screen)
    pinRecovery=miniWindow.pinRecovery(win,()=>view==='mini'&&miniPinned)
  }
  win.on('move',()=>{
    if(view==='mini'){
      miniLayout.moved()
      fullscreenMonitor?.check()
    }
  })
  win.on('close',miniLayout.flush)
  function refit(){
    if(win.isDestroyed()||view!=='mini'||win.isMinimized())return
    miniLayout.apply(dimensions.width)
    applyPin()
    watchFullscreen()
  }
  for(const name of ['display-added','display-removed','display-metrics-changed'])screen.on(name,refit)
  powerMonitor.on('suspend',()=>send('suspend'))
  powerMonitor.on('resume',()=>{restoreClicks();refit();send('resume')})
  win.on('hide',()=>{
    if(fullscreenMonitor?.hidden())return
    fullscreenMonitor?.stop()
    restoreClicks()
  })
  win.on('minimize',()=>{fullscreenMonitor?.stop();restoreClicks()})
  win.on('closed',()=>fullscreenMonitor?.stop())
  for(const name of ['did-start-loading','render-process-gone'])win.webContents.on(name,restoreClicks)
  for(const name of ['did-start-loading','render-process-gone','destroyed'])win.webContents.on(name,()=>systemCursor?.stop())
  for(const name of ['show','restore','hide','minimize'])win.on(name,watchMini)
  // Audio scheduling stays live in the tray. Notify only the visual layers.
  const visibility=()=>send('windowVisible',win.isVisible()&&!win.isMinimized())
  for(const name of ['show','restore','hide','minimize'])win.on(name,visibility)
  win.webContents.on('did-finish-load',visibility)
  win.on('show',applyPin)
  win.on('show',watchFullscreen)
  win.on('restore',refit)
  win.on('closed',()=>clearInterval(hoverTimer))
  win.on('minimize',guardTransition)
  win.on('restore',guardTransition)
  win.on('hide',guardTransition)
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',e=>e.preventDefault())
  win.webContents.on('render-process-gone',()=>discord.stop())
  win.webContents.on('did-start-loading',()=>discord.stop())
  win.on('closed',()=>{stopProbe();library.close();app.quit()})
  tray=new Tray(icon)
  updateAlerts=createUpdateAlerts({platform:process.platform,tray,Notification:require('electron').Notification,icon,tr,open:openRelease})
  tray.on('click',()=>mode(win.isVisible() && view==='full'?'mini':'full'))
  updateTray()
  app.on('second-instance',(_,args)=>{if(!args.includes('--wave-login'))mode('full')})
  if(initialView)win.webContents.once('did-finish-load',()=>{
    if(win.isVisible())return
    // Keep an empty/new library reachable for setup and never call play on login.
    if(!freshProfile&&initialView==='bar'&&hasTaskbar){
      barMode='visible'
      syncBar()
      updateTray()
    }else if(!freshProfile&&initialView==='mini')mode('mini')
    else win.showInactive()
  })
  win.loadFile(join(__dirname,'index.html'))
})
