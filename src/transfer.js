// Deliberate allowlist. No credentials, account, paths, login items, audio output or system-wide permissions.
function createTransfer(music,shortcuts,sound,capsule){
  const pitch=typeof module!=='undefined'&&module.exports?require('./pitch.js'):wavePitch
  const maxBytes=24*1024*1024
  const safe=(s,n=300)=>typeof s==='string'&&!/(file:|[a-z]:[\\/]|^\/|\\\\|\0)/i.test(s)?s.trim().slice(0,n):''
  const num=(n,limit=1e10)=>Number.isFinite(n)&&n>=0?Math.min(limit,n):0
  const id=n=>Number.isSafeInteger(n)&&n>0&&n<1e10?n:undefined
  const rows=(a,limit=50000)=>{
    if(!Array.isArray(a)||a.length>limit)throw Error('Invalid list')
    return a
  }
  const image=s=>typeof s==='string'&&s.length<3000000&&/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(s)?s:undefined
  const unique=(list,key)=>[...new Map(list.map(t=>[key(t),t])).values()]
  function ref(t){
    if(!t||typeof t!=='object')throw Error('Invalid song')
    const row={title:safe(t.title),artist:safe(t.artist),mapper:safe(t.mapper),setId:id(t.setId),mapId:id(t.mapId)}
    for(const k of ['titleUnicode','artistUnicode'])if(safe(t[k]))row[k]=safe(t[k])
    const preview=t.featureId&&music.featuredTrack(t)
    if(preview)return {...row,featureId:t.featureId,artistId:t.artistId,audio:preview.audio,cover:preview.cover}
    if(!row.setId)row.shared=true
    return row
  }
  const fields=(obj,keys)=>Object.fromEntries(keys.split(' ').flatMap(k=>{
    const v=obj?.[k]
    if(typeof v==='boolean'||(Number.isFinite(v)&&Math.abs(v)<10000))return [[k,v]]
    if(typeof v==='string'&&/^[-a-zA-Z0-9#_.]{1,60}$/.test(v)&&!['constructor','prototype','__proto__'].includes(v))return [[k,v]]
    return []
  }))
  const levels=map=>Object.fromEntries(Object.entries(map||{}).filter(([k])=>/^(?:dt|nm|ht|nc|dc|\d(?:\.\d{1,2})?×)$/.test(k)).map(([k,v])=>[k,num(v)]))
  function prefs(p){
    const keys={}
    for(const k of Object.keys(shortcuts.defaults))if(p.keys?.[k]===''||shortcuts.valid(p.keys?.[k]))keys[k]=p.keys[k]
    const theme=t=>({...fields(t,'id motif rightMotif tint accent shade iconSize iconOpacity'),name:safe(t.name,72),
      photo:image(t.photo),motifImage:image(t.motifImage),rightMotifImage:image(t.rightMotifImage)})
    const cur=p.waveCursor
    const record=p.waveRecordLabel
    const names=p.waveNames||{}
    const edits=rows(names.edits||[]).flatMap(([raw,value])=>{
      let key
      try{key=JSON.parse(raw)}catch{return []}
      if(!Array.isArray(key)||!/^set:\d+$|^artist:\d+$/.test(key[0]))return []
      const translations={}
      for(const code of ['ru','en','ja']){
        const text=safe(value.translations?.[code],240)
        if(text)translations[code]=text
      }
      return [[JSON.stringify([key[0],safe(key[1]),safe(key[2])]),{title:safe(value.title),language:safe(value.language,40),translations}]]
    })
    return {
      ...fields(p,'design lang order speed customRate keepPitch ncDrums waveHits waveHitVolume waveHitSync waveHitOffset waveLyricMode originalTitles originalArtists'),
      appearance:fields(p.appearance,'customCursor spin grain dots powerSave animations motionChosen'),
      miniDisplay:fields(p.miniDisplay,'auto delay text position opacity width alpha'),
      capsuleDisplay:capsule.read(p.capsuleDisplay),keys,
      waveCursor:cur?{...fields(cur,'size x y corner trail'),name:safe(cur.name,80),image:image(cur.image),tail:image(cur.tail)}:undefined,
      waveRecordLabel:record&&['classic','ring','night','orbit','photo'].includes(record.design)&&/^#[a-f0-9]{6}$/i.test(record.color)
        ?{design:record.design,color:record.color,photo:record.design==='photo'?image(record.photo):undefined}:undefined,
      waveNames:{...fields(names,'mode alternate target'),languages:rows(names.languages||[],100).map(s=>safe(s,40)),edits},
      waveSound:sound.settings(JSON.stringify(p.waveSound)),
      wavePitch:pitch.clean(p.wavePitch,true),
      designs:rows(p.designs||[],500).map(theme).filter(t=>typeof t.id==='string'&&t.name&&typeof t.motif==='string')
    }
  }
  function clean(payload){
    if(payload?.format!=='osu-wave-data'||payload.version!==1)throw Error('Unsupported file')
    const s=payload.stats
    const stats={tracks:rows(s.tracks).map(t=>({...ref(t),time:num(t.time),plays:Math.floor(num(t.plays))})),modes:levels(s.modes),
      days:{},periods:{}}
    for(const [d,n] of Object.entries(s.days))if(/^\d{4}-\d{1,2}-\d{1,2}$/.test(d))stats.days[d]=num(n)
    for(const [m,b] of Object.entries(s.periods)){
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m))continue
      const days={},tracks=[]
      for(const [d,n] of Object.entries(b.days))if(/^\d{1,2}$/.test(d))days[d]=num(n)
      for(const [i,n,p] of rows(b.tracks))if(Number.isInteger(i)&&stats.tracks[i])tracks.push([i,num(n),Math.floor(num(p))])
      stats.periods[m]={days,tracks,modes:levels(b.modes)}
    }
    const queue=rows(payload.queue).map(t=>({...ref(t),rank:Math.floor(num(t.rank,50000)),fixed:t.fixed===true}))
    return {format:'osu-wave-data',version:1,settings:prefs(payload.settings),stats,
      lists:rows(payload.lists,3000).map(p=>({name:safe(p.name,90),cover:image(p.cover),songs:rows(p.songs).map(ref)})).filter(p=>p.name),
      favorites:rows(payload.favorites).map(ref),hidden:rows(payload.hidden).map(ref),
      history:rows(payload.history,1000).map(r=>({...ref(r),when:num(r.when,1e14)})),
      artists:rows(payload.artists).map(t=>({artist:safe(t.artist),artistUnicode:safe(t.artistUnicode)})).filter(t=>t.artist),
      queue,position:num(payload.position,86400),cursor:Math.floor(num(payload.cursor)),mixed:payload.mixed===true,
      stopAtEnd:payload.stopAtEnd===true,repeat:payload.repeat===true}
  }
  function read(str){
    if(typeof str!=='string'||str.length>maxBytes)throw Error('Invalid file size')
    return clean(JSON.parse(str))
  }
  function pack(storage,library){
    const get=(k,fallback)=>storage[k]?JSON.parse(storage[k]):fallback
    const settings={}
    for(const k of 'design lang order speed customRate keepPitch ncDrums waveHits waveHitVolume waveHitSync waveHitOffset waveLyricMode originalTitles originalArtists'.split(' '))settings[k]=storage[k]
    for(const k of 'appearance miniDisplay capsuleDisplay keys waveCursor waveRecordLabel waveSound wavePitch designs waveNames'.split(' '))settings[k]=get(k,undefined)
    const byId=new Map(),previews=get('previewLikes',{})
    for(const t of library)for(const r of music.copies(t)){
      byId.set(r.audio,r)
      byId.set(music.key(r),r)
      byId.set(music.favoriteKey(r),r)
      if(r.setId)for(const c of r.charts||[])if(c.mapId&&(!c.setId||c.setId===r.setId))
        byId.set('map:'+r.setId+':'+c.mapId,r)
    }
    // Narrow old set-only hearts exactly as the library does. Otherwise the
    // byId map silently selects the last file on a second backup import.
    const savedHearts=new Set(get('favorites',[]))
    music.migrateHearts(savedHearts,library,previews,storage.last)
    const favorites=[...savedHearts].map(k=>{
      const m=/^map:(\d+):(\d+)$/.exec(k)
      return previews[k]||byId.get(k)||(m?{setId:+m[1],mapId:+m[2]}:/^set:\d+$/.test(k)?{setId:Number(k.slice(4))}:null)
    }).filter(Boolean)
    const stats=get('listening',{tracks:{},days:{},modes:{}})
    const indices=new Map(Object.keys(stats.tracks).map((k,i)=>[k,i])),periods={}
    for(const [m,b] of Object.entries(stats.periods||{}))periods[m]={...b,
      tracks:Object.entries(b.tracks).map(([k,[n,p]])=>[indices.get(k),n,p])}
    const q=get('waveQueue',{})
    const queue=(q.rows||[]).map(([set,map,file,source,rank,fixed])=>({
      ...(byId.get(file)||byId.get('set:'+set)||{}),setId:set,mapId:map,rank,fixed:!!fixed
    }))
    return clean({format:'osu-wave-data',version:1,settings,stats:{...stats,tracks:Object.values(stats.tracks),periods},
      lists:get('playlists',[]),hidden:get('waveHidden',[]),history:get('waveHistory',[]),artists:get('waveArtists',[]),
      favorites,queue,position:get('wavePosition',{}).time,cursor:q.cursor,mixed:q.mixed,repeat:q.repeat,stopAtEnd:q.stopAtEnd})
  }
  function plan(input,stored,library,replace){
    const data=clean(input)
    const current=pack(stored,library),lookup=music.index(library)
    const match=r=>{
      const t=lookup(r)
      return t&&t.source!=='превью'?t:null
    }
    const local=r=>{
      const t=match(r)
      return t?{...music.ref(t),audio:t.audio}:r
    }
    const mapKey=r=>music.key(match(r)||r)
    const playlistKey=r=>music.playlistKey(match(r)||r)
    const join=(before,after,by=mapKey)=>unique(replace?after:[...before,...after],by)
    const prior=new Set(current.lists.map(p=>p.name.toLowerCase()))
    const names=new Map((replace?[]:current.lists).map(p=>[p.name.toLowerCase(),p]))
    let conflicts=0
    for(const p of data.lists){
      const key=p.name.toLowerCase(),old=names.get(key)
      if(prior.has(key))conflicts++
      if(old){
        const used=new Set(old.songs.map(playlistKey))
        const extra=p.songs.filter(row=>{
          const id=playlistKey(row)
          if(used.has(id))return false
          used.add(id)
          return true
        })
        names.set(key,{...old,cover:old.cover||p.cover,songs:old.songs.concat(extra)})
      }else names.set(key,p)
    }
    const heart=r=>music.favoriteKey(match(r)||r)
    const favorites=join(current.favorites,data.favorites,heart)
    const previewLikes=Object.fromEntries(favorites.filter(r=>!match(r)).map(r=>[heart(r),r]))
    const history=join(current.history,data.history,r=>r.when+'|'+mapKey(r)).sort((a,b)=>b.when-a.when).slice(0,1000)
    const result={playlists:[...names.values()],favorites:favorites.map(heart),previewLikes,
      waveHistory:history.map(r=>({...local(r),when:r.when})),waveHidden:join(current.hidden,data.hidden).map(local),
      waveArtists:join(current.artists,data.artists,t=>t.artist.toLowerCase())}
    // For overlapping histories keep the higher counter rather than counting a backup twice.
    const stats={tracks:{},days:{},modes:{},periods:{}}
    function max(target,values){
      for(const [k,v] of Object.entries(values))target[k]=Math.max(target[k]||0,v)
    }
    for(const batch of replace?[data.stats]:[current.stats,data.stats]){
      const keys=batch.tracks.map(r=>music.key(r))
      batch.tracks.forEach((t,i)=>{
        const id=keys[i],old=stats.tracks[id]
        stats.tracks[id]={...t,time:Math.max(t.time,old?.time||0),plays:Math.max(t.plays,old?.plays||0)}
      })
      max(stats.days,batch.days)
      max(stats.modes,batch.modes)
      for(const [m,b] of Object.entries(batch.periods)){
        const month=stats.periods[m]??={days:{},modes:{},tracks:{}}
        max(month.days,b.days)
        max(month.modes,b.modes)
        for(const [i,n,p] of b.tracks){
          const key=keys[i],old=month.tracks[key]||[0,0]
          month.tracks[key]=[Math.max(old[0],n),Math.max(old[1],p)]
        }
      }
    }
    result.listening=stats
    if(replace||!stored.waveQueue){
      const queue=data.queue.map(r=>[r,match(r)])
      const active=queue[data.cursor]?.[1]
      result.waveQueue={rows:queue.map(([r,t])=>[t?.setId||r.setId||0,t?.mapId||r.mapId||0,t?.audio||'',t?.source||'',r.rank,+r.fixed]),
        cursor:data.cursor,mixed:data.mixed,stopAtEnd:data.stopAtEnd,repeat:data.repeat,activeAudio:active?.audio}
      result.wavePosition=active?{id:music.key(active),map:active.mapId,audio:active.audio,title:active.title,time:data.position}:{}
      result.last=active?.audio||''
    }
    if(replace){
      Object.assign(result,data.settings)
      result.global='false'
      result.globalTyping='false'
      result.waveCursor=data.settings.waveCursor||null
      result.waveRecordLabel=data.settings.waveRecordLabel||null
    }
    const songs=unique([...data.lists.flatMap(p=>p.songs),...data.favorites,...data.queue],playlistKey)
    const missing=songs.filter(r=>!match(r)).length
    return {values:Object.fromEntries(Object.entries(result).map(([k,v])=>[k,typeof v==='string'?v:JSON.stringify(v)])),
      conflicts,missing,total:songs.length}
  }
  function apply(storage,values){
    const before=Object.fromEntries(Object.keys(values).map(k=>[k,storage.getItem(k)]))
    const write=entries=>{
      for(const key of Object.keys(entries))storage.removeItem(key)
      for(const [key,value] of Object.entries(entries))if(value!=null)storage.setItem(key,value)
    }
    try{write(values)}catch(e){write(before);throw e}
  }
  return {pack,read,plan,apply}
}
if(typeof module!=='undefined')module.exports=createTransfer
