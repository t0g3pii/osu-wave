const fs=require('node:fs/promises')
const path=require('node:path')
const {fileURLToPath}=require('node:url')

function format(bytes){
  if(bytes.subarray(0,3).toString('hex')==='ffd8ff')return 'jpg'
  if(bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return 'png'
  if(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return 'webp'
  if(/^GIF8[79]a/.test(bytes.toString('ascii',0,6)))return 'gif'
}
async function save(track,cover,choose){
  if(!track?.cover||track.cover!==cover||!cover.startsWith('file:///'))return 'error'
  const source=fileURLToPath(cover)
  const handle=await fs.open(source,'r')
  const header=Buffer.alloc(12)
  try{await handle.read(header,0,12,0)}finally{await handle.close()}
  const ext=format(header)
  if(!ext)return 'error'
  const title=[track.artist,track.title].filter(Boolean).join(' - ').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,130)
  const destination=await choose((title||'osu!wave')+' - cover.'+ext,ext)
  if(!destination)return 'cancel'
  if(path.extname(destination).toLowerCase()!=='.'+ext)return 'error'
  if(path.resolve(destination).toLowerCase()!==source.toLowerCase())await fs.copyFile(source,destination)
  return 'saved'
}
// A small JPEG data URL of a local cover for the OS media session, which does
// not accept file:// artwork. Same source checks as save().
async function thumbnail(track,cover,images,size=512){
  if(!track?.cover||track.cover!==cover||!cover.startsWith('file:///'))return null
  const source=fileURLToPath(cover)
  if((await fs.stat(source)).size>32*1024*1024)return null
  const bytes=await fs.readFile(source)
  if(!['jpg','png'].includes(format(bytes)))return null
  let image=images.createFromBuffer(bytes)
  if(image.isEmpty())return null
  const {width,height}=image.getSize()
  const scale=Math.min(1,size/Math.max(width,height))
  const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale))
  if(scale<1)image=image.resize({width:w,height:h,quality:'good'})
  return {src:'data:image/jpeg;base64,'+image.toJPEG(85).toString('base64'),sizes:w+'x'+h,type:'image/jpeg'}
}
module.exports={save,format,thumbnail}
