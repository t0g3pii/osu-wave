function playbackRate(value){
  const rate=Number(String(value).trim().replace(',','.'))
  return Number.isFinite(rate)&&rate>0?Math.min(200,Math.max(25,Math.round(rate*100)))/100:1
}

// Markers always refer to the unmodified audio, even when the clock is sped up.
function createSegment(audio,changed){
  let a=null,b=null,timer
  const active=()=>b!==null
  const minimum=.25
  function schedule(){
    clearTimeout(timer)
    if(!active()||audio.paused||audio.seeking||audio.ended||audio.readyState<2)return
    const remaining=b-audio.currentTime
    if(remaining<=.003||audio.currentTime<a-.01){
      audio.currentTime=a
      return
    }
    timer=setTimeout(schedule,Math.max(12,remaining*1000/audio.playbackRate))
  }
  function redraw(){
    changed(a,b)
    schedule()
  }
  function clear(){
    a=b=null
    redraw()
  }
  function mark(){
    if(active()){clear();return true}
    if(!Number.isFinite(audio.duration))return false
    const at=audio.currentTime
    if(a===null){
      if(at+minimum>audio.duration)return false
      a=at
    }else{
      if(at<a+minimum)return false
      b=at
      audio.currentTime=a
    }
    redraw()
    return true
  }
  function move(which,value){
    if(a===null||!Number.isFinite(value))return
    if(which==='A')a=Math.max(0,Math.min(value,(b??audio.duration)-minimum))
    else if(active())b=Math.min(audio.duration,Math.max(value,a+minimum))
    if(active()&&(audio.currentTime<a||audio.currentTime>=b))audio.currentTime=a
    redraw()
  }
  function restart(){
    if(!active())return false
    audio.currentTime=a
    return true
  }
  for(const name of ['playing','pause','seeking','seeked','timeupdate','ratechange','waiting'])
    audio.addEventListener(name,schedule)
  audio.addEventListener('durationchange',()=>{
    if(!Number.isFinite(audio.duration)||b>audio.duration)clear()
    else redraw()
  })
  const outside=time=>active()&&(time<a||time>=b)
  return {mark,clear,move,active,restart,redraw,outside}
}

function bindSegment(){
  const toggle=$('abToggle'),region=$('abRegion'),option=$('enableAB'),info=$('abInfo')
  const marker=(id,time)=>{
    const el=$(id)
    el.hidden=time===null
    if(el.hidden)return
    el.max=audio.duration
    el.value=time
    el.setAttribute('aria-valuetext',clock(time/audio.playbackRate))
  }
  const loop=createSegment(audio,(a,b)=>{
    const at=time=>{
      const secs=time/audio.playbackRate
      return clock(secs)+(b!==null&&b-a<2?'.'+Math.floor(secs*10)%10:'')
    }
    option.disabled=!Number.isFinite(audio.duration)||audio.duration<.25
    if(option.disabled)option.checked=false
    $('abControls').hidden=!option.checked
    toggle.hidden=b!==null
    info.hidden=b===null
    info.textContent=b===null?'':tr('Повтор')+'  '+at(a)+' – '+at(b)
    toggle.textContent=a===null?tr('Поставить A'):'A  '+at(a)+'   ·   '+tr('Поставить B')
    toggle.title=tr(a===null?'Поставить A для повтора фрагмента':'Поставить B')
    region.hidden=a===null
    audio.loop=b===null&&$('repeat').classList.contains('active')
    $('repeat').classList.toggle('suspended',b!==null)
    if(region.hidden)return
    marker('markA',a)
    marker('markB',b)
    region.style.setProperty('--from',100*a/audio.duration+'%')
    region.style.setProperty('--to',100*(b??a)/audio.duration+'%')
  })
  toggle.onclick=()=>{
    if(!option.checked||loop.active())return
    if(!loop.mark())toast(tr(region.hidden?'Поставьте A раньше конца трека':'Поставьте B позже A'))
  }
  function disable(){
    option.checked=false
    loop.clear()
  }
  option.onchange=()=>{
    if(!option.checked)return disable()
    audio.reconcile()
    loop.redraw()
    $('speedMenu').hidePopover()
    toggle.focus()
  }
  $('abClear').onclick=disable
  for(const key of ['A','B'])$('mark'+key).oninput=e=>loop.move(key,e.target.valueAsNumber)
  return {...loop,clear:disable}
}

function drawTone(){
  const slider=$('toneShift'),shift=tonePrefs.value(current),local=$('toneLocal')
  const next=audio.loop||segment.active()?current:lineup.nextTrack()
  const disabled=!wavePitch.key(current)
  const fmt=n=>n>0?'+'+n:String(n)
  slider.value=shift
  slider.style.setProperty('--progress',(shift+12)/24*100+'%')
  slider.setAttribute('aria-valuetext',fmt(shift)+' '+tr('Полутоны').toLowerCase())
  $('toneValue').textContent=fmt(shift)
  local.checked=tonePrefs.local(current)
  local.disabled=slider.disabled=disabled
  $('toneDown').disabled=disabled||shift<=-12
  $('toneUp').disabled=disabled||shift>=12
  $('toneReset').disabled=disabled||shift===0
  const hint=$('toneHint')
  hint.textContent=disabled?tr('Только для локальных треков'):shift&&audio.pitchUnavailable?tr('Обработка звука недоступна'):
    tr('Общий тон')+' '+fmt(tonePrefs.base())+' · '+tr('Следующий трек')+' '+(wavePitch.key(next)?fmt(tonePrefs.value(next)):'—')
  hint.title=music.title(next)
  $('speedToggle').classList.toggle('shifted',!!shift)
}

function bindMixer(){
  const music=$('musicDial'),hits=$('hitDial'),level=$('hitVolume'),enabled=$('hits')
  function draw(input){
    const dial=input.parentNode
    dial.style.setProperty('--arc',input.value*2.7+'deg')
    dial.querySelector('output').value=input.value+'%'
    input.setAttribute('aria-valuetext',input.value+'%')
  }
  function refresh(){
    hits.value=level.value
    $('mixHits').checked=enabled.checked
    $('mixHint').hidden=!enabled.checked||!level.disabled
    draw(hits)
  }
  audio.addEventListener('volumechange',()=>{
    music.value=Math.round(audio.volume*100)
    draw(music)
  })
  music.oninput=()=>changeVolume(music.value)
  $('mixSettings').onclick=()=>{
    $('mixMenu').hidePopover()
    $('audioTab').click()
    if(!$('preferences').open)$('preferences').showModal()
    $('hits').focus({preventScroll:true})
    $('hits').closest('label').scrollIntoView({block:'center'})
  }
  hits.oninput=()=>{
    level.value=hits.value
    level.oninput()
    draw(hits)
  }
  $('mixHits').onchange=()=>{
    if(enabled.checked!==$('mixHits').checked)enabled.click()
    refresh()
  }
  $('mixReset').onclick=()=>{
    music.value=40
    hits.value=35
    music.oninput()
    hits.oninput()
  }
  for(const input of [music,hits]){
    const dial=input.parentNode
    function set(value){
      input.value=Math.round(value)
      input.oninput()
    }
    function move(e){
      const box=dial.getBoundingClientRect()
      const x=e.clientX-box.left-box.width/2,y=e.clientY-box.top-box.height/2
      if(Math.hypot(x,y)<box.width*.18)return
      const angle=Math.atan2(x,-y)*180/Math.PI
      if(Math.abs(angle)>135&&Math.sign(angle)!==Math.sign(input.valueAsNumber-50))return
      set(50+angle/2.7)
    }
    dial.onpointerdown=e=>{
      if(e.button!==0)return
      e.preventDefault()
      input.focus()
      dial.setPointerCapture(e.pointerId)
      move(e)
    }
    dial.onpointermove=e=>{if(dial.hasPointerCapture(e.pointerId))move(e)}
    dial.onwheel=e=>{e.preventDefault();set(input.valueAsNumber-2*Math.sign(e.deltaY))}
  }
  level.addEventListener('input',refresh)
  enabled.addEventListener('change',refresh)
  refresh()
  return refresh
}
function bindSoundMenus(){
  const refreshMix=bindMixer()
  function anchor(menu,button){
    const position=()=>{
      if(!menu.matches(':popover-open'))return
      const box=button.getBoundingClientRect()
      if(!box.width)return menu.hidePopover()
      const x=menu.id==='speedMenu'?$('mods').getBoundingClientRect().left:
        menu.id==='mixMenu'?box.left-16:box.right-menu.offsetWidth
      menu.style.left=Math.max(10,Math.min(innerWidth-menu.offsetWidth-10,x))+'px'
      menu.style.top=Math.max(10,box.top-menu.offsetHeight-9)+'px'
    }
    menu.ontoggle=()=>{
      if(menu.matches(':popover-open')){
        position()
        if(menu.id==='outputMenu')outputs.refresh()
        if(menu.id==='speedMenu')drawTone()
        if(menu.id==='mixMenu')refreshMix()
      }else if(menu.id==='outputMenu')outputs.cancelTest()
    }
    new ResizeObserver(position).observe(menu)
    window.addEventListener('resize',position)
  }
  anchor($('outputMenu'),$('outputToggle'))
  anchor($('mixMenu'),$('mixToggle'))
  anchor($('speedMenu'),$('speedToggle'))
  $('outputRefresh').onclick=()=>outputs.refresh()
  $('testOutput').onclick=()=>outputs.test()
  const input=$('rateNumber')
  const custom=value=>{
    speeds.custom=playbackRate(value)
    localStorage.customRate=speeds.custom
    localStorage.keepPitch=$('keepPitch').checked
    setSpeed('custom')
  }
  input.onfocus=()=>input.select()
  input.onchange=()=>{
    if(/^\d+(?:[.,]\d+)?$/.test(input.value.trim()))custom(input.value)
    else input.value=audio.playbackRate
  }
  input.onkeydown=e=>{
    if(e.key==='Enter')input.blur()
    if(e.key==='Escape')input.value=audio.playbackRate
  }
  $('rateSlider').oninput=e=>custom(e.target.value/100)
  $('keepPitch').onchange=()=>custom(audio.playbackRate)
  $('normalRate').onclick=()=>setSpeed('nm')
  $('nightRate').onclick=()=>setSpeed('nc')
  $('dc').onclick=()=>setSpeed('dc')
  function tone(n){
    tonePrefs.edit(current,$('toneLocal').checked,n)
    audio.refreshPitch()
    drawTone()
  }
  $('toneShift').oninput=e=>tone(e.target.valueAsNumber)
  $('toneUp').onclick=()=>tone(tonePrefs.value(current)+1)
  $('toneDown').onclick=()=>tone(tonePrefs.value(current)-1)
  $('toneReset').onclick=()=>tone(0)
  $('toneLocal').onchange=e=>tone(e.target.checked?tonePrefs.value(current):tonePrefs.base())
}

function drawRate(id,rate){
  $('rateNumber').value=rate
  const slider=$('rateSlider')
  slider.value=Math.round(rate*100)
  slider.style.setProperty('--progress',(slider.value-25)/175*100+'%')
  slider.setAttribute('aria-valuetext',rate+'×')
  $('keepPitch').checked=audio.preservesPitch
  for(const [button,preset] of Object.entries({dc:'dc',normalRate:'nm',nightRate:'nc'}))
    $(button).setAttribute('aria-pressed',String(id===preset))
  const special=id==='custom'||id==='dc'
  $('speedToggle').classList.toggle('active',special)
  $('speedToggle').querySelector('span').textContent=special?(id==='dc'?'DC':rate+'×'):''
}

function outputRenderer(){
  let bus,lastList
  return state=>{
    const {choices,system,selected,busy,blocked,supported,warning}=state
    const signature=[busy,blocked,selected].join()
    if(bus!==signature){
      bus=signature
      nightcore.sync()
      hitPlayer.sync()
    }
    const list=$('outputs')
    const key=JSON.stringify([language(),choices,system,selected,supported])
    if(lastList!==key){
      lastList=key
      list.replaceChildren()
      function item(id,name,detail){
        const row=tag('button'),label=tag('span',name)
        if(detail)label.append(tag('small',detail))
        row.append(label)
        row.title=name
        row.setAttribute('aria-pressed',String(selected===id))
        if(selected===id)row.insertAdjacentHTML('beforeend',icon('check'))
        row.onclick=()=>outputs.select(id)
        list.append(row)
      }
      item('',tr('Как в системе'),system)
      if(supported)for(const d of choices)item(d.id,d.label)
    }
    for(const row of list.children)row.disabled=busy
    $('outputRefresh').disabled=busy
    $('outputToggle').classList.toggle('active',!!selected||blocked)
    $('outputWarning').hidden=!warning
    $('outputWarning').textContent=tr(warning)
    $('testOutput').disabled=blocked||busy||audio.muted||!audio.volume
    $('outputHint').textContent=tr(supported&&choices.length?
      'Сначала подключите наушники или колонку по Bluetooth в настройках системы.':
      'Выберите выход в настройках звука системы')
  }
}

// The OS media timeline (Windows SMTC, MPRIS, macOS Now Playing) needs the
// position in source seconds plus the rate, so other apps can follow along.
// Returns null when there is nothing to report.
function mediaPosition(audio,loaded){
  const duration=audio.duration
  if(!loaded||!Number.isFinite(duration)||duration<=0)return null
  const rate=Number.isFinite(audio.playbackRate)&&audio.playbackRate>0?audio.playbackRate:1
  const position=Math.min(duration,Math.max(0,Number(audio.currentTime)||0))
  return {duration,playbackRate:rate,position}
}
if(typeof module!=='undefined')module.exports={playbackRate,createSegment,mediaPosition}
