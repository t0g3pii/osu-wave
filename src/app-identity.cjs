// Windows names a media session after the Start menu shortcut whose
// AppUserModelID matches the playing process. Without one, the media flyout and
// apps reading the session show "Unknown app". Electron's default ID has no
// shortcut, so set a fixed ID and keep a per-user shortcut that carries it.
const fs=require('node:fs'),path=require('node:path')
const id='io.github.tohrumeow.osuwave'
function shortcut(app,launcher,exe=process.execPath){
  const portable=!!launcher&&path.isAbsolute(launcher)&&/\.exe$/i.test(launcher)&&fs.existsSync(launcher)
  const target=portable?launcher:exe
  // An unpackaged run (npm start) starts electron.exe with the app folder.
  const args=portable||app.isPackaged?'':'"'+app.getAppPath()+'"'
  const devIcon=path.join(app.getAppPath(),'dist','osu-wave.ico')
  const icon=portable||app.isPackaged||!fs.existsSync(devIcon)?target:devIcon
  return {target,args,icon,iconIndex:0,appUserModelId:id,description:'osu!wave'}
}
function register(app,shell,launcher,platform=process.platform,exe=process.execPath){
  if(platform!=='win32')return false
  app.setAppUserModelId(id)
  const link=path.join(app.getPath('appData'),'Microsoft','Windows','Start Menu','Programs','osu!wave.lnk')
  const details=shortcut(app,launcher,exe)
  try{
    const current=fs.existsSync(link)?shell.readShortcutLink(link):null
    if(current&&current.target===details.target&&current.args===details.args&&current.appUserModelId===id)return true
    return shell.writeShortcutLink(link,current?'replace':'create',details)
  }catch{return false}
}
module.exports={id,shortcut,register}
