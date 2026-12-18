const $=id=>document.getElementById(id)
const editSongName=bindNameSettings()
document.querySelectorAll('[data-win]').forEach(el=>el.onclick=()=>player.window(el.dataset.win))
document.querySelectorAll('.exit').forEach(el=>el.onclick=()=>el.parentNode.close())

let all=[],visible=[],current,filter='Все',busy=false,pending=false,timer
let handleMedia,roomSession
const journal=createListening(localStorage,music,()=>toast(tr('Не удалось сохранить изменения')))
const chartFilters=bindChartFilters()
const lineup=createPlayOrder()
let matchTimer
function applyMatches(){
  clearTimeout(matchTimer)
  // Don't rebuild the list in the middle of a click, drag or menu action.
  if(busy||document.querySelector('dialog[open],:popover-open,.lifting,.row:active,.queueItem:active')){
    matchTimer=setTimeout(applyMatches,400)
    return
  }
  load('matches')
}
const audioMatches=recordings.create(localStorage,surface.samples,applyMatches)
audioMatches.pause(surface.saving())
window.addEventListener('wave-power',()=>{
  audioMatches.pause(surface.saving())
  publish()
})
const queuePanel=createQueuePanel(lineup)
let hasDownloads=false
let order=localStorage.order||'recent'
const fav=new Set(JSON.parse(localStorage.favorites||'[]'))
const previewLikes=JSON.parse(localStorage.previewLikes||'{}')
const speeds={ht:.75,nm:1,dt:1.5,nc:1.5,dc:.75,custom:playbackRate(localStorage.customRate)}
const nightcore=createNightcore(audio,$('drums'),()=>outputs.effects())
const hitPlayer=createHitPlayer(audio,()=>outputs.effects())
const outputs=createAudioOutput({
  audio,media:navigator.mediaDevices,storage:localStorage,makeContext:()=>new AudioContext(),
  canRoute:typeof AudioContext!=='undefined'&&typeof AudioContext.prototype.setSinkId==='function',
  changed:outputRenderer(),notice:key=>toast(tr(key))
})
const segment=bindSegment()
const tonePrefs=wavePitch.preferences(localStorage,()=>toast(tr('Недостаточно места')))
audio.init({
  context:()=>outputs.effects(),changed:()=>{nightcore.sync();hitPlayer.sync();drawTone()},
  unavailable:()=>toast(tr('Обработка звука недоступна')),
  pitch:next=>tonePrefs.value(next?lineup.nextTrack():current),
  level:surface.level,analyze:surface.analyze,
  next:()=>lineup.nextTrack()?.audio,advance:()=>step(1),
  segment:()=>$('enableAB').checked||roomSession?.hosting()
})
bindSoundMenus()
let speed=Object.hasOwn(speeds,localStorage.speed)?localStorage.speed:'nm'
function toast(s,undo){
  $('toast').textContent=s
  $('toast').hidden=false
  if(undo){
    const b=tag('button',tr('Отменить'))
    b.onclick=()=>{$('toast').hidden=true;undo()}
    $('toast').append(b)
  }
  clearTimeout(timer)
  timer=setTimeout(()=>$('toast').hidden=true,4200)
}
function restoreTrack(row){
  if(!journal.restore(row))return
  if(!current)restoreSession()
  render(true)
  toast(tr('Трек восстановлен'))
}
function hideTrack(t){
  const row=journal.hide(t)
  if(!row)return
  const next=lineup.exclude(journal.hidden)
  if(current&&journal.hidden(current))select(next,!!next&&!audio.paused)
  else{saveOrder();queuePanel.draw()}
  render(true)
  toast(tr('Трек скрыт'),()=>restoreTrack(row))
}
function tag(name,text,cls=''){
  const el=document.createElement(name)
  el.textContent=text||''
  el.className=cls
  return el
}
function favorite(t){
  if(!t)return
  const key=music.favoriteKey(t)
  if(music.contains(fav,t)){
    for(const id of music.keys(t)){
      fav.delete(id)
      delete previewLikes[id]
    }
  }else{
    fav.add(key)
    if((t.setId||t.featureId)&&t.source==='превью')previewLikes[key]=music.ref(t)
  }
  localStorage.previewLikes=JSON.stringify(previewLikes)
  localStorage.favorites=JSON.stringify([...fav])
  if(filter==='fav'||filter==='profile'||filter==='artist')render(true)
  update()
}
function drawRow(t,index){
  if(!t.hiddenRef)audioMatches.request(t)
  const row=tag('div','','row')
  row.tabIndex=0
  row.track=t
  row.dataset.index=index
  row.style.top=index*rowHeight+'px'
  row.classList.toggle('selected',music.sameTrack(t,current))
  row.title=[music.artist(t)+' — '+music.title(t),t.mapper].filter(Boolean).join(' · ')
  const number=tag('span',String(t.albumNumber||index+1).padStart(2,'0'),'index')
  const thumb=tag('span','','thumb')
  row.append(number,thumb)
  if(t.cover){
    const img=new Image()
    img.alt=''
    img.decoding='async'
    img.onerror=()=>img.remove()
    img.src=t.pool&&t.source==='превью'?t.cover.replace('cover.jpg','list.jpg'):t.cover
    thumb.append(img)
  }
  const meta=tag('div','','meta'),heart=tag('button')
  meta.append(tag('div',music.title(t)),tag('small',music.artist(t)))
  if((t.recordings||t.rate&&t.versions)&&!t.pool){
    const ratio=t.recordings?recordingRate(t):''
    const details=t.recordings?clock(t.seconds)+(ratio?' · '+ratio:''):t.rate.bpm+' BPM'+(t.rate.original?' · 1×':'')
    const artist=tag('span',music.artist(t)+(t.split&&t.mapper?' · '+t.mapper:''))
    meta.lastChild.className='recordingLine'
    meta.lastChild.replaceChildren(artist,' · '+details)
  }
  if(filter==='artist'&&(t.mapPlays||t.myPlays)){
    const amount=t.mapPlays||t.myPlays
    const count=new Intl.NumberFormat(language(),{notation:'compact',maximumFractionDigits:1}).format(amount)
    meta.lastChild.className='recordingLine'
    meta.lastChild.replaceChildren(tag('span',music.artist(t)),' · '+count)
    row.title+=' · '+tr(t.mapPlays?'Игры на карте osu!':'Мои прослушивания')+' '+amount.toLocaleString(language())
  }
  if(t.hiddenRef){
    row.tabIndex=-1
    const restore=tag('button',tr('Восстановить'),'restoreTrack')
    restore.setAttribute('aria-label',restore.textContent+' · '+music.title(t))
    restore.onclick=()=>restoreTrack(t.hiddenRef)
    row.append(meta,restore)
    return row
  }
  heart.innerHTML=icon('heart')
  heart.title=tr('В любимые')
  heart.setAttribute('aria-label',heart.title)
  heart.classList.toggle('active',music.contains(fav,t))
  heart.onclick=e=>{e.stopPropagation();favorite(t)}
  row.onclick=()=>{
    if(music.sameTrack(t,current) && !audio.paused)return audio.pause()
    if(t.audio===current?.audio && t.pool===current.pool){
      const from=shelf.queueOrigin(t)
      if(lineup.active()?.playlist!==t.playlist||lineup.active()?.pool!==t.pool||!sessionReady||
        JSON.stringify(lineup.origin())!==JSON.stringify(from)){
        lineup.start(visible,t,from)
        saveOrder()
        queuePanel.draw(true)
      }
      start()
    }else startList(visible,t)
  }
  row.onkeydown=e=>{
    if(e.target!==row)return
    if(e.key==='Enter')row.click()
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault()
      const next=index+(e.key==='ArrowDown'?1:-1)
      if(!visible[next])return
      list.querySelector('[data-index="'+next+'"]')?.focus()
    }
  }
  if(t.pool)tournaments.decorate(row,t,meta)
  else{
    if(t.ref?.count&&filter==='profile')meta.lastChild.textContent+=' · ×'+t.ref.count
    const source=(t.stableCopy||t.lazerCopy)&&!['lazer','stable'].includes(filter)?'stable · lazer':tr(t.source)
    row.append(meta,tag('small',source))
    if(t.source==='превью'&&t.setId)row.append(tournaments.button('site','Открыть на osu!',()=>player.map('set',t.setId)))
    if(t.featureId)row.append(tournaments.button('site','Открыть на osu!',()=>player.artistData('open',t.artist,{group:'profile',label:'osu! Featured Artist'})))
    heart.classList.add('heart')
    row.append(heart)
  }
  const versions=versionButton(t)
  if(versions)meta.after(versions)
  row.append(shelf.button(t))
  queuePanel.attach(row,t)
  return row
}

// Only decode the cover art near the viewport, even in a five-digit library.
const list=$('list')
const rowHeight=64
const rows=tag('div','','rows')
function viewport(){
  if(!visible.length || !list.clientHeight)return
  const start=Math.max(0,Math.floor(list.scrollTop/rowHeight)-3)
  const end=Math.min(visible.length,Math.ceil((list.scrollTop+list.clientHeight)/rowHeight)+3)
  const mounted=new Set()
  for(const row of [...rows.children]){
    const i=Number(row.dataset.index)
    if(i<start||i>=end)row.remove()
    else mounted.add(i)
  }
  for(let i=start;i<end;i++)if(!mounted.has(i)){
    const row=drawRow(visible[i],i)
    if(Number(rows.firstChild?.dataset.index)>i)rows.prepend(row)
    else rows.append(row)
  }
}
list.onscroll=viewport
new ResizeObserver(viewport).observe(list)
function render(preserve=false,locate=false){
  const q=$('query').value.toLowerCase().trim()
  const top=list.scrollTop
  const anchor=visible[Math.floor(top/rowHeight)]?.audio
  if(shelf.layout(preserve)){
    chartFilters.display(0)
    visible=[]
    rows.replaceChildren()
    return
  }
  const pool=tournaments.active()
  const bySource=filter==='stable'||filter==='lazer'
  const songs=filter==='hidden'?journal.list():pool?tournaments.tracks():shelf.tracks()
  const alias=filter==='Все'&&artists.search(q,[])
  const performer=alias&&artists.identify(alias)
  visible=music.distinct((bySource?songs.map(t=>music.forSource(t,filter)):songs)
    .filter(t=>t&&(filter==='hidden'||!journal.hidden(t))&&(!q||music.matches(t,q)||performer&&artists.matches(performer,t))))
  visible=chartFilters.apply(visible)
  shelf.artistResult(q)
  chartFilters.display(visible.length)
  $('playList').disabled=!visible.length
  $('saveMix').disabled=!visible.length
  $('count').textContent=visible.length.toLocaleString(language())
  rows.replaceChildren()
  rows.style.height=visible.length*rowHeight+'px'
  list.replaceChildren(rows)
  // Find the playing file before mounting rows. It can be thousands of
  // rows away, and multiple recordings can share a title or a beatmap set.
  const target=locate&&current?visible.findIndex(t=>music.sameTrack(t,current)):-1
  const i=preserve&&top>0?visible.findIndex(t=>t.audio===anchor):-1
  if(target>=0)list.scrollTop=target*rowHeight-(list.clientHeight-rowHeight)/2
  else list.scrollTop=i>=0?i*rowHeight+top%rowHeight:preserve?top:0
  viewport()
  if(target>=0)rows.querySelector('[data-index="'+target+'"]')?.classList.add('located')
  if(!visible.length){
    if(!all.length&&waitingForDrive&&filter==='Все')return
    let message='Треков не найдено'
    if(filter==='hidden'&&!q)message='Скрывайте треки через меню «…». Вернуть их можно здесь.'
    else if(filter==='collections'&&!q)message='В этой коллекции нет доступных треков'
    else if(shelf.emptyList())message='Добавьте треки из библиотеки'
    else if(shelf.group()==='Все'&&!all.length)message='Укажите папку с картами osu!'
    else if(filter==='fav'&&!q)message='Отметьте любимые треки сердечком.'
    list.append(tag('p',tr(message)))
    const name=shelf.featuredArtist()
    if(name&&!q){
      const maps=tag('button',tr('Смотреть карты на osu!'))
      maps.insertAdjacentHTML('beforeend',icon('site'))
      maps.onclick=()=>player.artistData('open',name,{group:'profile',label:'osu! Beatmaps'})
      list.append(maps)
    }
    if(shelf.emptyList())list.append(Object.assign(tag('button',tr('Добавить треки'),'pink'),{onclick:()=>$('addSongs').click()}))
    if(shelf.group()==='Все'&&!all.length&&filter!=='hidden')list.append(Object.assign(tag('button',tr('Добавить папку'),'pink'),{onclick:()=>load('add')}))
  }
}
$('query').oninput=()=>render(false,!$('query').value.trim())
$('locateTrack').onclick=()=>{
  const track=all.find(t=>music.sameTrack(t,current))
  if(!track)return
  const undo=chartFilters.include(track)
  shelf.navigate('Все','',true)
  if(undo)toast(tr('Чтобы показать трек, фильтры сброшены'),undo)
}
const collator=new Intl.Collator('ru',{numeric:true,sensitivity:'base'})
function sortLibrary(){
  $('sort').querySelector('span').textContent=order==='recent'?tr('Сначала новые'):tr('По названию')
  all.sort((a,b)=>(order==='recent' && (b.added||0)-(a.added||0))||collator.compare(music.title(a),music.title(b)))
}
$('sort').onclick=()=>{
  localStorage.order=order=order==='recent'?'title':'recent'
  sortLibrary()
  render()
}
sortLibrary()
const sourcesPanel=createSources()
let loaded=false,collectionSnapshot='',lastResult
const versionChoices=JSON.parse(localStorage.waveVersions||'{}')
function versionButton(t){
  const n=(t?.recordings||t?.versions)?.length
  if(!n||n<2)return
  const b=tag('button','','versionSwitch')
  const ending=n%100>=11&&n%100<=14?'версий':n%10===1?'версия':[2,3,4].includes(n%10)?'версии':'версий'
  const unit=language()==='ja'?'種類':language()==='ru'?' '+ending:' versions'
  b.append(String(n),tag('span',unit))
  b.insertAdjacentHTML('beforeend',icon('chevron'))
  b.title=tr('Версии трека')+' · '+music.title(t)+' · '+n+unit
  b.setAttribute('aria-label',b.title)
  b.setAttribute('aria-haspopup','dialog')
  b.setAttribute('aria-controls','versionDialog')
  b.onclick=e=>{e.stopPropagation();chooseVersion(t)}
  return b
}
function recordingRate(t,files=t.recordings){
  const ratio=files.some(v=>v.original&&v.fileRate===1)?t.fileRate:t.markedRate
  return ratio?Number(ratio.toFixed(3))+'×':''
}
function chooseVersion(track){
  const box=$('versionDialog'),list=$('versionList'),id=track.recordingId||track.rate.id
  const rates=!!track.versions||track.recordings?.some(v=>v.fileRate)
  const known=track.versions?track.versions.some(v=>v.rate.original||v.rate.ratio===1):
    track.recordings.some(v=>v.original&&v.fileRate===1)
  $('rateHint').hidden=!rates||!known
  $('unknownRateHint').hidden=!rates||known
  $('recordingHint').hidden=!!rates
  $('versionTitle').textContent=music.title(track)
  list.replaceChildren()
  function option(label,detail,value,checked){
    const b=tag('button','','versionChoice')
    b.setAttribute('aria-pressed',String(checked))
    b.append(tag('span',label),tag('small',detail))
    b.title=[label,detail].filter(Boolean).join(' · ')
    if(checked)b.insertAdjacentHTML('beforeend',icon('check'))
    b.onclick=()=>{
      if(track.recordings){
        for(const row of track.recordings)if(row.rate)delete versionChoices[row.rate.id]
      }
      if(value==null)delete versionChoices[id]
      else versionChoices[id]=value
      localStorage.waveVersions=JSON.stringify(versionChoices)
      box.close()
      load('versions')
    }
    list.append(b)
  }
  if(track.recordings){
    const tempo=v=>v.rate?.bpm||v.charts?.[0]?.bpm
    const label=v=>recordingRate(v,track.recordings)||(rates&&tempo(v)?tempo(v)+' BPM':clock(v.seconds))
    const details=v=>[rates&&label(v)!==clock(v.seconds)&&clock(v.seconds),(known||v.markedRate)&&tempo(v)&&tempo(v)+' BPM',v.mapper,v.source,v.setId&&'#'+v.setId].filter(Boolean).join(' · ')
    const auto=track.recordings[0]
    option(tr('Автоматически'),(rates?label(auto)+' · ':'')+details(auto),null,versionChoices[id]==null)
    for(const v of track.recordings)option(label(v),details(v),v.audio,versionChoices[id]===v.audio)
  }else{
    const auto=music.defaultVersion(track.versions)
    option(tr('Автоматически'),(auto.rate.original||auto.rate.ratio===1?'1× · ':'')+auto.rate.bpm+' BPM',null,versionChoices[id]==null)
    for(const v of track.versions){
      const value=v.mapId||v.audio
      const info=v.rate.ratio?v.rate.ratio+'× · ':''
      option(v.rate.bpm+' BPM',info+v.rate.version,value,versionChoices[id]===value)
    }
  }
  option(tr('Показать все версии'),'', 'split',track.split===true)
  box.showModal()
}
function sameEntry(a,b){
  if(!a||!b)return a===b
  return a.audio===b.audio && a.title===b.title && a.cover===b.cover && a.artist===b.artist &&
    a.added===b.added && a.mapper===b.mapper && a.map===b.map && a.visuals===b.visuals &&
    a.setId===b.setId && a.mapId===b.mapId && a.source===b.source && a.audioBytes===b.audioBytes &&
    a.titleUnicode===b.titleUnicode && a.artistUnicode===b.artistUnicode &&
    JSON.stringify(a.charts)===JSON.stringify(b.charts)&&
    JSON.stringify(a.versions?.map(v=>v.audio))===JSON.stringify(b.versions?.map(v=>v.audio))&&
    a.audioModified===b.audioModified&&JSON.stringify(a.recordings)===JSON.stringify(b.recordings)
}
async function load(action){
  const automatic=action==='auto'
  const regroup=action==='versions'||action==='matches'
  if(busy){
    if(automatic)pending=true
    return
  }
  busy=true
  $('resumeRetry').disabled=true
  $('refresh').classList.add('busy')
  if(!automatic&&!regroup)sourcesPanel.reset()
  sourcesPanel.lock(true)
  try{
    let result=regroup?lastResult:await player.library(action,lastResult?.revision)
    if(!result)return
    if(result.notice)return sourcesPanel.message(result.notice)
    const unchanged=!regroup&&result.revision&&result.revision===lastResult?.revision
    if(!regroup&&result.revision){
      const {data,...status}=result
      const payload=unchanged?{tracks:lastResult.tracks,collections:lastResult.collections}:JSON.parse(data)
      result={...status,...payload}
    }
    if(action==='cache'&&result.tracks.length&&!result.tracks.some(t=>t.charts)){
      list.replaceChildren(tag('p',tr('Читаем карты…')))
      return
    }
    const sameSources=unchanged&&JSON.stringify(result.offlineRoots)===JSON.stringify(lastResult.offlineRoots)
    lastResult=result
    if(!regroup&&action!=='cache')window.dispatchEvent(new CustomEvent('wave-skins',{detail:{automatic}}))
    const {errors}=result
    hasDownloads=!!result.hasDownloads
    sourcesPanel.update(result)
    if(errors.length&&!automatic&&!regroup)toast(tr('Не все папки прочитаны. Подробности в настройках папок.'))
    if(sameSources&&loaded&&!waitingForDrive&&(automatic||action===undefined))return
    const local=music.dedupe(result.tracks,versionChoices)
    const groups=audioMatches.prepare(local.unique)
    const {unique:tracks,alias}=music.mergeRecordings(local,groups,versionChoices,action==='versions'?null:current)
    if(music.migrateHearts(fav,tracks,previewLikes,localStorage.last)){
      localStorage.favorites=JSON.stringify([...fav])
      localStorage.previewLikes=JSON.stringify(previewLikes)
    }
    if(alias.has(localStorage.last))localStorage.last=alias.get(localStorage.last).audio
    const old=automatic&&new Map(all.map(t=>[t.audio,t]))
    const previousPaths=automatic&&music.paths(all)
    const incoming=automatic?tracks.filter(t=>!previousPaths.has(t.audio)&&!previousPaths.has(t.stableCopy?.audio)):[]
    const collections=result.collections||[]
    const snapshot=JSON.stringify(collections)
    if(automatic && !waitingForDrive && snapshot===collectionSnapshot && !incoming.length && tracks.length===all.filter(t=>t.source!=='превью').length &&
      tracks.every(t=>{
        const prev=old.get(t.audio)
        return sameEntry(prev,t)&&sameEntry(prev?.stableCopy,t.stableCopy)
      }))return
    const installed=new Set(result.tracks.map(t=>t.setId).filter(Boolean))
    all=[...all.filter(t=>t.source==='превью'&&!installed.has(t.setId)),...tracks]
    sortLibrary()
    journal.sync(all)
    chartFilters.sync(all,result.tracks)
    const byPath=music.paths(all)
    shelf.syncCollections(collections,byPath)
    collectionSnapshot=snapshot
    let lookup
    const resolve=row=>(lookup??=music.index(all))(row)
    // Keep a heart on the local copy after installing a song first heard
    // in the Featured Artists directory. Ambiguous titles stay previews.
    let updatedLikes=false
    for(const [key,row] of Object.entries(previewLikes)){
      if(!(row.featureId||row.shared)||!fav.has(key))continue
      const local=resolve(row)
      if(!local||local.source==='превью')continue
      fav.delete(key)
      fav.add(music.favoriteKey(local))
      delete previewLikes[key]
      updatedLikes=true
    }
    if(updatedLikes){
      localStorage.favorites=JSON.stringify([...fav])
      localStorage.previewLikes=JSON.stringify(previewLikes)
    }
    const refreshed=t=>{
      const preferred=action==='versions'&&alias.get(t.audio)
      const found=t.ref?resolve(t.ref):preferred||byPath.get(t.audio)||alias.get(t.audio)||resolve(music.ref(t))
      if(!found||journal.hidden(found)||found.source==='превью'&&t.source!=='превью')return
      return t.pool||t.playlist?{...found,pool:t.pool,playlist:t.playlist}:found
    }
    // Keep the entire sequence intact while its current drive is missing.
    // A playable duplicate on another drive can still resolve immediately.
    const disconnected=offline(current?.audio)
    if(disconnected){
      saveOrder()
      sessionReady=false
    }
    const replacement=current&&!disconnected&&lineup.refresh(refreshed)
    render(loaded)
    if(disconnected||!current&&(all.length||waitingForDrive||offline(localStorage.last)))restoreSession()
    else if(!current){caption();update();queuePanel.draw(true)}
    else if(!replacement)select(undefined)
    else if(current.audio!==replacement.audio){
      if(replacement.recordings&&music.sameTrack(current,replacement)||current.rate&&current.rate.id===replacement.rate?.id){
        select(replacement,!audio.paused,music.position(current,replacement,restorePosition??audio.currentTime))
      }else if(!audio.error&&current.source!=='превью'&&replacement.source!=='превью'&&music.key(current)===music.key(replacement)){
        // Keep playing the current audio buffer when lazer imports the same song.
        current=replacement
        localStorage.last=current.audio
        caption()
        update()
      }else select(replacement,!audio.paused&&replacement.source!=='превью')
    }
    else{
      current=replacement
      caption()
      update()
    }
    if(current)saveOrder()
    queuePanel.draw()
    if(loaded && incoming.length && automatic && innerWidth>600){
      toast(tr('Новых треков в библиотеке')+' · '+incoming.length)
    }
    loaded=true
  }catch(e){sourcesPanel.message(e.message);render(true)}
  finally{
    busy=false
    chartFilters.showTempo()
    $('resumeRetry').disabled=false
    sourcesPanel.draw()
    $('refresh').classList.remove('busy')
    guide.sync()
    if(pending){pending=false;load('auto')}
  }
}
$('refresh').onclick=()=>load('refresh')
$('settings').onclick=$('librarySettings').onclick=()=>{sourcesPanel.draw();$('folders').showModal()}
$('rescan').onclick=()=>load('refresh')
$('add').onclick=()=>load('add')
$('online').onclick=()=>$('web').showModal()
document.querySelector('#web form').onsubmit=async e=>{
  e.preventDefault()
  const id=$('url').value.trim().match(/^(?:https?:\/\/osu\.ppy\.sh\/(?:beatmapsets|s)\/)?(\d{1,10})(?:[/?#].*)?$/i)?.[1]
  $('message').textContent=tr('Ищем превью…')
  try{
    const existing=Number(id)>0&&all.find(x=>x.source!=='превью'&&music.copies(x).some(row=>row.setId===Number(id)))
    if(existing){
      $('web').close()
      $('message').textContent=''
      return startList([existing],existing)
    }
    const t=id && await player.preview(id)
    if(!t)throw Error()
    t.added=Date.now()
    all=[t,...all.filter(x=>x.audio!==t.audio)]
    $('query').value=''
    document.querySelector('[data-filter="Все"]').click()
    $('web').close()
    $('message').textContent=''
    startList([t],t)
  }catch{$('message').textContent=tr('Превью недоступно. Проверьте ссылку и подключение.')}
}
function caption(){
  drawTone()
  audioMatches.request(current)
  audioMatches.request(lineup.nextTrack())
  visuals.track(current)
  theater.track(current)
  nightcore.track(current?.map)
  hitPlayer.track(current)
  $('locateTrack').hidden=!current||!all.some(t=>music.sameTrack(t,current))
  $('title').textContent=$('title').title=music.title(current)||'osu!wave'
  $('originalLine').textContent=$('originalLine').title=music.subtitle(current)
  $('originalLine').hidden=!$('originalLine').textContent
  for(const label of document.querySelectorAll('.miniLabel')){
    label.firstElementChild.textContent=$('title').textContent
    label.lastElementChild.textContent=music.artist(current)
  }
  const sample=$('miniSample').firstElementChild
  if(current?.cover)sample.src=current.cover
  else sample.removeAttribute('src')
  $('artist').textContent=$('artist').title=music.artist(current)||tr('Выберите трек')
  $('artist').disabled=!music.artist(current)
  if(!$('artist').disabled)$('artist').title=tr('К исполнителю')+' · '+music.artist(current)
  const versions=versionButton(current)
  $('currentVersions').replaceChildren(...(versions?[versions]:[]))
  themes.setTrack(current)
}
let sessionReady=false,sessionWarning=false,lastPosition=0,restorePosition,waitingForDrive=false
function offline(url){
  return typeof url==='string'&&lastResult?.offlineRoots?.some(root=>url.startsWith(root))
}
$('resumeRetry').onclick=()=>load('refresh')
$('resumeSkip').onclick=()=>restoreSession(true)
function saveOrder(){
  roomSession?.queueChanged()
  audio.reconcile()
  drawTone()
  if(!sessionReady||!current||current.source==='превью')return
  try{
    // The two clients can identify the same recording by different difficulties.
    const alternate=current.source==='stable'?all.find(t=>t.stableCopy?.audio===current.audio)?.audio:undefined
    localStorage.waveQueue=JSON.stringify({...lineup.snapshot(alternate),repeat:$('repeat').classList.contains('active')})
    savePosition()
  }catch{
    if(!sessionWarning)toast(tr('Не удалось сохранить очередь'))
    sessionWarning=true
  }
}
let restoringData=false
function savePosition(){
  if(restoringData)return
  if(!sessionReady||!current||current.source==='превью'||restorePosition!=null||!audio.readyState||audio.error)return
  try{
    localStorage.wavePosition=JSON.stringify({id:music.key(current),map:current.mapId,audio:current.audio,title:music.title(current),
      family:current.rate?.id,bpm:current.rate?.bpm,
      time:audio.ended?0:audio.currentTime})
    lastPosition=Date.now()
  }catch{}
}
function restoreSession(skip=false){
  let restored,position
  const available=all.filter(t=>!journal.hidden(t)&&t.source!=='превью')
  if(!sessionReady){
    let saved,p
    try{saved=JSON.parse(localStorage.waveQueue)}catch{}
    try{p=JSON.parse(localStorage.wavePosition)}catch{}
    const wait=!skip&&offline(saved?.activeAudio||localStorage.last)
    if(!Number.isFinite(p?.time)||p.time<0)p=undefined
    try{restored=lineup.restore(saved,available,wait)}catch{}
    if(restored===null||(!restored&&wait)){
      if(!waitingForDrive){
        waitingForDrive=true
        const label=p?.title&&p.audio===(saved?.activeAudio||localStorage.last)?clock(p.time)+' · '+p.title:''
        $('resumeTrack').textContent=$('resumeTrack').title=label
        $('resumeSource').hidden=false
        queuePanel.close()
        lineup.start([])
        select(undefined)
        render(true)
      }
      return
    }
    if(restored){
      audio.loop=saved.repeat===true
      $('repeat').classList.toggle('active',audio.loop)
      $('shuffle').classList.toggle('active',lineup.shuffled())
    }
    if(restored&&p?.time>0){
      if(restored.recordings&&!restored.split&&music.copies(restored).some(t=>t.audio===p.audio))position=music.position(p,restored,p.time)
      else if(p.family&&p.family===restored.rate?.id&&p.bpm>0&&restored.rate.bpm>0)position=p.time*p.bpm/restored.rate.bpm
      else if(p.audio===restored.audio||p.id===music.key(restored)&&p.map===restored.mapId||
        p.audio===saved.activeAudio&&saved.alternate===restored.audio)position=p.time
    }
  }
  if(!restored)lineup.start(available,available.find(t=>t.audio===localStorage.last)||available.find(t=>t.cover)||available[0],{kind:'Все'})
  waitingForDrive=false
  $('resumeSource').hidden=true
  sessionReady=true
  select(lineup.active(),false,position)
  if(!all.length)render(true)
}
function startList(list,track){
  if(!track||journal.hidden(track))return toast(tr('Трек скрыт'))
  select(lineup.start(list.filter(t=>!journal.hidden(t)),track,shelf.queueOrigin(track)),true)
}
function select(t,play=false,position){
  if(t){
    waitingForDrive=false
    $('resumeSource').hidden=true
    sessionReady=true
  }
  account.tick()
  segment.clear()
  current=t
  restorePosition=position
  account.reset()
  caption()
  if(t){
    if(t.source!=='превью')localStorage.last=t.audio
    audio.src=t.audio
    audio.playbackRate=speeds[speed]
    if(play)start()
  }else{
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    if(!waitingForDrive)for(const key of ['waveQueue','wavePosition','last'])localStorage.removeItem(key)
  }
  update()
  queuePanel.draw(true)
  saveOrder()
}
audio.addEventListener('loadedmetadata',()=>{
  if(restorePosition==null)return
  if(restorePosition<audio.duration-.5)audio.currentTime=restorePosition
  restorePosition=undefined
  savePosition()
})
audio.addEventListener('timeupdate',()=>{if(Date.now()-lastPosition>5000)savePosition()})
for(const name of ['pause','seeked'])audio.addEventListener(name,savePosition)
window.addEventListener('pagehide',savePosition)
function updatePlayButton(){
  const playing=roomSession?.following()?roomSession.guestPlaying():!audio.paused
  $('play').innerHTML=icon(playing?'pause':'play')
}
function update(){
  document.body.classList.toggle('playing',!audio.paused)
  updatePlayButton()
  $('like').classList.toggle('active',music.contains(fav,current))
  for(const row of rows.children){
    row.classList.toggle('selected',music.sameTrack(row.track,current))
    row.querySelector('.heart')?.classList.toggle('active',music.contains(fav,row.track))
  }
  publish()
}
function publish(){
  if(navigator.mediaSession){
    const session=navigator.mediaSession
    const title=music.title(current),artist=music.artist(current)
    if(!current){
      session.metadata=null
      metadataKey=undefined
      metadataRevision++
    }else if(typeof MediaMetadata!=='undefined'){
      const key=title+'\n'+artist+'\n'+(current.cover||'')
      if(key!==metadataKey){
        metadataKey=key
        publishMetadata(current,title,artist)
      }
    }
    session.playbackState=!current?'none':audio.paused?'paused':'playing'
  }
  player.status({
    label:current?music.artist(current)+' — '+music.title(current):'osu!wave',
    playing:!audio.paused,saving:surface.saving(),still:document.documentElement.classList.contains('still'),speed,rate:audio.playbackRate,cover:current?.cover,
    volume:audio.muted?0:Math.round(audio.volume*100)
  })
}
// Several <audio> elements back one transport, so Chromium cannot infer the
// timeline for the OS media session on its own. Report it explicitly: on every
// state change, and about once a second while playing to correct drift.
let positionSent=0
function publishPosition(event){
  const session=navigator.mediaSession
  if(!session?.setPositionState)return
  const now=performance.now()
  if(event?.type==='timeupdate'&&now-positionSent<1000)return
  positionSent=now
  try{
    const state=mediaPosition(audio,!!current)
    if(state)session.setPositionState(state)
    else session.setPositionState()
  }catch{ /* Invalid intermediate states during a track change. */ }
}
for(const name of ['play','pause','playing','seeked','ratechange','durationchange','loadedmetadata','timeupdate','emptied','ended'])
  audio.addEventListener(name,publishPosition)
// The OS media session does not accept file:// artwork, so local covers are
// sent as a small JPEG data URL made by the main process. Title, artist and
// cover go out in one update, since apps that read the session may not pick up
// a cover that arrives later. Recent covers are cached and the next track's
// cover is prepared ahead, so a crossfade hands over without a gap.
// var: publish() can run before this line during startup.
var metadataKey,metadataRevision=0,artworkCache=new Map()
function loadArtwork(track){
  const cover=track?.cover||''
  if(cover.startsWith('https://'))return Promise.resolve([{src:cover}])
  if(!cover.startsWith('file:')||!player.mediaArtwork)return Promise.resolve([])
  if(!artworkCache.has(cover)){
    artworkCache.set(cover,player.mediaArtwork(track.audio,cover).then(image=>image?.src?[image]:[],()=>[]))
    while(artworkCache.size>8)artworkCache.delete(artworkCache.keys().next().value)
  }
  return artworkCache.get(cover)
}
async function publishMetadata(track,title,artist){
  const revision=++metadataRevision,session=navigator.mediaSession
  const artwork=await Promise.race([loadArtwork(track),new Promise(done=>setTimeout(done,1500,null))])
  if(revision!==metadataRevision||track!==current)return
  try{session.metadata=new MediaMetadata({title,artist,artwork:artwork||[]})}
  catch{session.metadata=new MediaMetadata({title,artist})}
  // Only after a timeout: add the cover once it is ready.
  if(!artwork)loadArtwork(track).then(late=>{
    if(revision===metadataRevision&&late.length&&session.metadata)try{session.metadata.artwork=late}catch{}
  })
  const next=lineup.nextTrack()
  if(next&&next!==track)loadArtwork(next)
}
$('animations').addEventListener('input',publish)
$('defaults').addEventListener('click',publish)
async function start(){
  if(roomSession?.following())return roomSession.control('play')
  const track=current
  const {blocked,busy,suspended}=outputs.state()
  if(suspended)return
  if(blocked||busy){
    const ready=await outputs.ready()
    if(track!==current)return
    if(!ready){
      if(outputs.state().blocked&&!outputs.state().suspended)toast(tr('Выберите доступный аудиовыход у громкости'))
      return
    }
  }
  try{await audio.play()}catch(e){if(e.name!=='AbortError')toast(tr('Не удалось воспроизвести трек'))}
}
function step(n){
  if(roomSession?.following())return
  const next=lineup.step(n)
  if(next)select(next,true)
}
$('next').onclick=()=>step(1)
$('prev').onclick=()=>step(-1)
$('play').onclick=()=>{
  if(roomSession?.following())return roomSession.control()
  if(current)return audio.paused?start():audio.pause()
  if(innerWidth<600)player.window('full')
  else if(waitingForDrive)load('refresh')
  else if(all.length){
    if(all.every(t=>journal.hidden(t)))shelf.navigate('hidden')
    else{restoreSession();if(current)start()}
  }
  else if(!busy)$('folders').showModal()
}
$('like').onclick=()=>favorite(current)
$('shuffle').onclick=()=>{
  lineup.shuffle($('shuffle').classList.toggle('active'))
  queuePanel.draw(true)
  saveOrder()
}
$('repeat').onclick=()=>{
  const wasSegment=segment.active()
  segment.clear()
  audio.loop=wasSegment||!audio.loop
  $('repeat').classList.toggle('active',audio.loop)
  saveOrder()
}
for(const name of ['play','pause'])audio.addEventListener(name,update)
audio.addEventListener('ended',()=>{
  if(segment.restart())return start()
  if(current?.ref||current?.source!=='превью'||lineup.remaining())step(1)
})
audio.addEventListener('error',()=>{if(current)toast(tr('Файл недоступен или формат не поддерживается'))})
function clock(s){return Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0')}
function paint(el){el.style.setProperty('--progress',el.value/el.max*100+'%')}
function progress(){
  if(surface.hidden())return
  const d=Number.isFinite(audio.duration)?audio.duration:0
  $('elapsed').textContent=clock(audio.currentTime/speeds[speed])
  $('duration').textContent=clock(d/speeds[speed])
  $('seek').value=d?1000*audio.currentTime/d:0
  paint($('seek'))
  surface.draw()
}
for(const name of ['timeupdate','durationchange','emptied'])audio.addEventListener(name,progress)
window.addEventListener('wave-visibility',progress)
$('seek').oninput=()=>{if(audio.duration)audio.currentTime=audio.duration*$('seek').value/1000}
function setSpeed(id){
  localStorage.speed=speed=id
  audio.preservesPitch=id==='custom'?localStorage.keepPitch!=='false':id!=='nc'&&id!=='dc'
  audio.defaultPlaybackRate=audio.playbackRate=speeds[id]
  nightcore.enable(id==='nc'||id==='custom'&&!audio.preservesPitch&&speeds[id]>1)
  for(const key of ['ht','nm','dt','nc']){
    $(key).classList.toggle('active',key===id)
    $(key).setAttribute('aria-pressed',String(key===id))
  }
  drawRate(id,speeds[id])
  segment.redraw()
  $('miniSpeed').textContent=id==='nm'||id==='custom'?speeds[id]+'×':id.toUpperCase()
  $('miniSpeed').classList.toggle('active',id!=='nm')
  progress()
  update()
}
for(const id of ['ht','nm','dt','nc'])$(id).onclick=()=>setSpeed(id===speed?'nm':id)
$('miniSpeed').onclick=()=>setSpeed({nm:'dt',dt:'nc',nc:'ht'}[speed]||'nm')
const miniSound=$('miniSound'),miniVolume=$('miniVolume')
function drawSound(){
  const value=audio.muted?0:Math.round(audio.volume*100)
  $('mute').innerHTML=icon(audio.muted?'silent':'volume')
  $('mute').title=tr(audio.muted?'Включить весь звук':'Отключить весь звук')
  miniSound.innerHTML=icon(value?'volume':'silent')
  miniVolume.value=value
  miniVolume.title=tr('Громкость')+' '+value+'%'
  miniVolume.setAttribute('aria-valuetext',value+'%')
  miniSound.title=miniVolume.title+' · '+tr(miniVolume.hidden?'Показать ползунок':'Скрыть ползунок')
  miniSound.setAttribute('aria-label',miniSound.title)
  paint(miniVolume)
}
function showMiniVolume(open){
  miniVolume.hidden=!open
  miniSound.setAttribute('aria-expanded',String(open))
  drawSound()
}
miniSound.onclick=()=>showMiniVolume(miniVolume.hidden)
function changeVolume(value){
  $('volume').value=value
  $('volume').oninput()
}
miniVolume.oninput=()=>changeVolume(miniVolume.value)
for(const control of [miniSound,miniVolume]){
  control.onwheel=e=>{
    if(!e.deltaY||e.ctrlKey)return
    e.preventDefault()
    changeVolume(+miniVolume.value-2*Math.sign(e.deltaY))
  }
}
matchMedia('(max-width:600px)').addEventListener('change',()=>showMiniVolume(false))
// Preview 47 applied two multipliers. Keep the audible music level on upgrade.
if(localStorage.waveMusicVolume!=null){
  const old=Number(localStorage.waveMusicVolume)
  if(old>=0&&old<=100)localStorage.volume=Math.round(Number(localStorage.volume??40)*old/100)
  localStorage.removeItem('waveMusicVolume')
}
$('volume').value=localStorage.volume??40
$('volume').oninput=()=>{
  audio.volume=$('volume').value/100
  localStorage.volume=$('volume').value
  audio.muted=false
  paint($('volume'))
  drawSound()
}
$('volume').oninput()
$('mute').onclick=()=>{
  audio.muted=!audio.muted
  drawSound()
}
audio.addEventListener('volumechange',publish)
const discordToggle=$('discord')
discordToggle.checked=localStorage.discordPresence==='true'
let discordState='idle'
function drawDiscord(){
  const messages={
    off:'Трек, исполнитель, обложка osu!, мод и прогресс',
    idle:'Включите трек, чтобы показать статус',
    connecting:'Подключаемся к Discord…',
    connected:'Статус передан в Discord',
    offline:'Запустите Discord на компьютере. Подключимся автоматически.',
    error:'Discord не принял статус. Если ошибка повторится, перезапустите Discord.'
  }
  const state=discordToggle.checked?discordState:'off'
  $('discordStatus').dataset.state=state
  $('discordStatus').textContent=tr(messages[state])
}
function shareTrack(){
  if(!discordToggle.checked)return
  const playing=current&&!audio.paused&&!audio.ended&&!audio.error&&audio.readyState>=2
  if(!playing&&discordState!=='idle'){
    discordState='idle'
    drawDiscord()
  }
  player.presence(playing?{
    title:music.title(current),artist:music.artist(current),speed,setId:current.setId,
    duration:audio.duration,position:audio.currentTime,rate:audio.playbackRate,room:roomSession?.invitation()
  }:null,true)
}
discordToggle.onchange=()=>{
  roomSession?.discordChanged()
  localStorage.discordPresence=discordToggle.checked
  discordState='idle'
  drawDiscord()
  if(discordToggle.checked)shareTrack()
  else player.presence(null)
}
for(const name of ['playing','pause','ended','error','emptied','seeked','ratechange','durationchange'])
  audio.addEventListener(name,shareTrack)
drawDiscord()
if(discordToggle.checked)shareTrack()
player.listen((id,value)=>{
  if(id==='windowVisible')surface.setVisible(value)
  else if(id==='suspend'){
    roomSession?.stop()
    outputs.suspend()
    saveOrder()
    account.save()
  }
  else if(id==='resume'){
    outputs.wake()
    publish()
    window.dispatchEvent(new Event('wave-resume'))
  }
  else if(id==='mediaKey')handleMedia?.(value,'global')
  else if(id==='miniIdle'){
    if(value==='pass'){
      showMiniVolume(false)
      document.activeElement?.blur()
    }
    document.body.classList.toggle('mini-idle',!!value)
  }
  else if(id==='discordState'&&value==='joinUnsupported')roomSession?.unsupported()
  else if(id==='discordState'){discordState=value;drawDiscord()}
  else if(id==='roomJoin')roomSession?.invite(value)
  else if(id==='lastfm')scrobbler.update(value)
  else if(id==='sync')load('auto')
  else if(id==='capsuleAlign'){
    Array.from($('capsuleAlign').children).find(button=>button.dataset.align===value)?.click()
  }
  else if(id==='capsulePosition'){
    $('capsulePosition').value=value
    $('capsulePosition').oninput()
  }
  else if(id==='barState'){
    $('bar').setAttribute('aria-pressed',String(value))
    $('bar').title=tr(value?'Скрыть с панели задач':'Показать на панели задач')
  }
  else if(id==='taskbar'){
    $('taskbar').checked=value
    $('taskbar').oninput()
  }
  else if(id==='volume')changeVolume(value)
  else if(Object.hasOwn(speeds,id))setSpeed(id)
  else $(id).click()
})
document.onkeydown=e=>{
  if(e.key==='Escape'&&!miniVolume.hidden){
    showMiniVolume(false)
    miniSound.focus()
    return
  }
  if(e.target.matches('input,select')||document.querySelector('dialog[open]'))return
  if(e.code==='Space'&&!e.target.matches('button')){
    e.preventDefault()
    $('play').click()
  }
}
const guide=createGuide()
shelf.init()
visuals.init()
theater.init()
account.init()
setSpeed(speed)
// Show the last local snapshot first, then reconcile in the background.
load('cache').then(()=>load()).then(()=>guide.auto())
