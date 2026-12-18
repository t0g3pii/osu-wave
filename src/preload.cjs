const {contextBridge,ipcRenderer:ipc}=require('electron')
// The renderer writes default preferences during startup, even with no songs.
const emptyStorage=process.isMainFrame&&location.protocol==='file:'&&localStorage.length===0
if(process.isMainFrame&&location.protocol==='file:'&&localStorage.getItem('waveBackupV2')!=='1'){
  const data={}
  for(const key of ['appearance','autoUpdates','design','designs','discordPresence','favorites','global',
    'globalTyping','keys','lang','last','listening','miniDisplay','ncDrums','order','playlists',
    'previewLikes','speed','volume']){
    const value=localStorage.getItem(key)
    if(value!==null)data[key]=value
  }
  ipc.invoke('backup-v2',data).then(ok=>{
    if(ok)localStorage.setItem('waveBackupV2','1')
  }).catch(()=>{})
}
contextBridge.exposeInMainWorld('player',{
  platform:process.platform,
  firstRun:async()=>emptyStorage&&await ipc.invoke('first-run'),
  library:(action,previous)=>ipc.invoke('library',action,previous),
  tempoBatch:action=>ipc.invoke('tempo-batch',action),
  findSources:()=>ipc.invoke('find-sources'),
  setup:(lang,keys)=>ipc.invoke('setup',lang,keys),
  updates:(action,revision)=>ipc.invoke('updates',action,revision),
  catalogue:()=>ipc.invoke('catalogue'),
  artistData:(action,name,entry)=>ipc.invoke('artist-data',action,name,entry),
  gallery:(action,group,index)=>ipc.invoke('gallery',action,group,index),
  lastfm:(action,value)=>ipc.invoke('lastfm',action,value),
  profile:key=>ipc.invoke('profile',key),
  identity:(action,value)=>ipc.invoke('identity',action,value),
  saveCover:(audio,cover)=>ipc.invoke('save-cover',audio,cover),
  mediaArtwork:(audio,cover)=>ipc.invoke('media-artwork',audio,cover),
  startup:(enabled,view)=>ipc.invoke('startup',enabled,view),
  hitSkins:()=>ipc.invoke('hit-skins'),
  hits:(audio,index,skin)=>ipc.invoke('hit-objects',audio,index,skin),
  saveWrapped:png=>ipc.invoke('save-wrapped',png),
  lyrics:(audio,action,prefs)=>ipc.invoke('lyrics',audio,action,prefs),
  translateTitle:(audio,language,target)=>ipc.invoke('translate-title',audio,language,target),
  copyMap:id=>ipc.invoke('copy-map',id),
  roomHash:url=>ipc.invoke('room-hash',url),
  copyRoom:code=>ipc.invoke('room-copy',code),
  transfer:(action,payload)=>ipc.invoke('transfer',action,payload),
  playlistFile:(action,data)=>ipc.invoke('playlist-file',action,data),
  story:(audio,load)=>ipc.invoke('story',audio,load),
  map:(action,id)=>ipc.invoke('map',action,id),
  preview:id=>ipc.invoke('preview',id),
  wallpaper:()=>ipc.invoke('wallpaper'),
  listCursors:()=>ipc.invoke('list-cursors'),
  systemCursor:(action,value)=>ipc.invoke('system-cursor',action,value),
  pickCursor:index=>ipc.invoke('pick-cursor',index),
  status:state=>ipc.send('status',state),
  presence:(track,receive=false)=>ipc.send('discord',track,receive),
  appearance:(enabled,cursor)=>ipc.send('appearance',enabled,cursor),
  capsuleDisplay:value=>ipc.send('capsule-display',value),
  miniSupport:()=>ipc.invoke('mini-support'),
  miniPass:key=>ipc.invoke('mini-pass',key),
  miniInside:over=>ipc.send('mini-inside',over),
  miniDelay:(ms,pinned,width,alpha,action,hide)=>ipc.send('mini-delay',ms,pinned,width,alpha,action,hide),
  window:cmd=>ipc.send('window',cmd),
  listen:fn=>ipc.on('action',(_,id,value)=>fn(id,value))
})
