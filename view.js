'use strict'
const $=s=>document.getElementById(s)
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const applyLanguage=languageUI()
applyLanguage('auto')
function short(n){
  if(en())return n<1000?num(n):n.toLocaleString(locale,{notation:'compact',maximumFractionDigits:2})
  const unit=n>=1e8?1e8:n>=1e4?1e4:1
  return unit===1?num(n):num(Number((n/unit).toFixed(2)))+(unit===1e8?'亿':'万')
}
const option=(value,label)=>`<option value="${esc(value)}">${esc(label)}</option>`
// Only render Agent labels through this mapping. Queries and rates keep their original keys.
const agentName=key=>key==='AGY'?'Gemini':tr(key)
const defaults=()=>({range:'7',worktree:false,agent:'',model:'',scope:'all',offset:0})
let q=defaults(),last,timer,seq=0
const request=(method,arg)=>window.orca.plugin.request(method,JSON.parse(JSON.stringify(arg)))
const ranges={'7':'7 天','30':'30 天','90':'90 天',all:'全部时间',custom:'自选日期'}
const colors=['#189dda','#29b89a','#cb8c27','#ab75ef']
const types=["未缓存输入","普通输出","缓存输入","推理输出"]
const glyphs=['M4 12h15m-6-6 6 6-6 6M4 5v14','M20 12H5m6-6-6 6 6 6M20 5v14','M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0','M9 18h6m-5 3h4M9 15c0-3-4-3-4-7a7 6 0 0 1 14 0c0 4-4 4-4 7Z','M3 5h18v12H9l-6 4ZM7 9h10M7 13h6','M4 20v-6m7 6V4m7 16V9']
const icon=i=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${glyphs[i]}"/></svg>`
const date=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
function metric(t){
  const items=[[tr("输入 Token"),t.input],[tr("输出 Token"),t.output],[tr("缓存输入"),t.cache],[tr("推理输出")+(t.unknownReason?tr(" · 非全量"):''),t.n===t.unknownReason?null:t.reason],[tr("会话 / 事件"),t.sessions,t.n],[tr("总 Token"),t.total]]
  return `<section class="metrics">${items.map(([name,n,x],i)=>{
    const value=x!==undefined?num(n)+' / '+num(x):n==null||!t.n?'—':short(n)
    return `<div class="metric" title="${n!=null&&t.n?num(n)+(x!=null?' / '+num(x):''):tr("无可用值")}">${icon(i)}<div><strong>${value}</strong><small>${name}</small></div></div>`
  }).join('')}</section><p class="note">${tr("总量 = 输入（含缓存读写）＋ 输出（含可识别的推理）。")}${t.unknownReason?tr("部分来源不拆分推理，计入普通输出。"):''}${tr("按本机事件日统计。")}</p>`
}
const hideEmptyKey='hideEmptyDays.v1',modeKey='dailyMode.v1'
let hideEmptyDays=false,dailyMode='time',previousRange=null
let highlight=null,pinned=null
const clock=h=>String(h).padStart(2,'0')+':00'
const interval=(h,width=1)=>clock(h)+'–'+clock(h+width)
const periods=[0,6,12,18].map(h=>interval(h,6))
const peakIndex=values=>values.indexOf(Math.max(...values))
function percentage(n,total){
  if(n&&n/total<.0001)return '＜0.01%'
  return Number((100*n/total).toFixed(2))+'%'
}
function chart(r){
  return `<div class="box" id="daily"><div class="dailyHead"><h2>${tr("每日使用量")}</h2>
    <button type="button" role="switch" id="hideEmptyDays" aria-checked="${hideEmptyDays}" aria-controls="dailyBody"><span aria-hidden="true"></span>${tr("隐藏无用量日")}</button>
    <div class="modes" role="group" aria-label="${tr("每日使用量")}"><button data-mode="type" aria-pressed="${dailyMode==='type'}">${tr("按类型")}</button><button data-mode="time" aria-pressed="${dailyMode==='time'}">${tr("按时段")}</button></div></div>
    <div id="dailyBody">${dailyBody(r)}</div></div>`
}
function dayLegend(r,single){
  if(dailyMode==='type')return `<div class="legend">${types.map((k,i)=>`<span style="--c:${colors[i]}">${tr(k)}</span>`).join('')}</div>`
  return `<div class="bands" role="group" aria-label="${tr("突出显示时段")}">${periods.map((label,i)=>{
    const n=r.periods[i],share=percentage(n,r.total.total)
    const detail=single?`<small>${short(n)} · ${share}</small>`:''
    return `<button data-period="${i}" aria-pressed="${highlight===i}" title="${label} · ${num(n)} · ${share}"><span>${label}${detail}</span></button>`
  }).join('')}</div>`
}
function hourInfo(r,h,now){
  const n=r.hours[h],key=r.days[0].key
  // Later hours can already contain usage from previous days in a range.
  const future=!n&&key===date(now)&&h>now.getHours()&&r.total.total===r.days[0].total
  return {n,future,label:interval(h),index:Math.floor(h/6)}
}
function facts(r,h=null,now=new Date()){
  const i=highlight??peakIndex(r.periods)
  const {n,index,label,future}=h===null?{n:r.periods[i],index:i,label:periods[i]}:hourInfo(r,h,now)
  const share=r.days[0].total===r.total.total?tr("占全天"):tr("占总量")
  const pct=`<b>${percentage(n,r.total.total)}</b>`
  return `<span data-period="${index}" title="${num(n)}">${label} ${future?tr("尚未到达"):
    `<strong>${short(n)}</strong> <span class="share">${en()?pct+' '+share:share+' '+pct}</span>`}</span>`
}
function hourly(r,active){
  const top=peakIndex(r.hours),max=r.hours[top],now=new Date()
  const scope=active===1?dayLabel(r.days[0].key):num(active)+tr(" 个用量日合计")
  const buttons=r.hours.map((_,h)=>{
    const {n,index,label,future}=hourInfo(r,h,now)
    const text=label+' · '+(future?tr("尚未到达"):num(n)+(en()?' tokens':' Token')+' · '+percentage(n,r.total.total))
    return `<button data-hour="${h}" data-period="${index}" aria-pressed="${h===pinned}" aria-label="${text}" title="${text}" ${future?'class="future"':''}><i style="height:${96*n/max}%"></i></button>`
  })
  return `<div class="hourHead"><h3>${scope} · ${tr("小时分布")}</h3><div id="facts" aria-live="polite">${facts(r,pinned,now)}</div></div>
    <div id="hours" role="group" aria-label="${tr("小时分布")}">${buttons.join('')}</div>
    <div class="ticks" aria-hidden="true">${[0,6,12,18,24].map(h=>`<span>${clock(h)}</span>`).join('')}</div>
    <div class="hourFoot"><strong title="${num(max)}">${tr("用量高峰")} ${interval(top)} · ${short(max)} ${en()?'tokens':'Token'}</strong>
      ${active===1?`<button data-sheet="events">${tr("查看当天明细")}</button>`:tr("点选日柱查看当天，悬停或点选小时查看用量")}</div>`
}
function dailyBody(r){
  const back=previousRange?`<button id="backRange">← ${tr("返回原范围")}</button>`:''
  if(!r.days.length)return back+`<p class="note" role="status">${r.paused?tr("请选择其他统计起点，或检查本机原生统计后刷新。"):tr("此范围没有已归属的用量。请检查日期、来源或文件夹成员。")}</p>`
  const values=new Map(r.days.map(d=>[d.key,d]))
  const peak=Math.max(1,...r.days.map(d=>d.total))
  const ordered=[...values.keys()].sort()
  const active=ordered.filter(k=>values.get(k).total>0)
  // A valid custom limit may be centuries before the first event. Avoid rendering
  // empty centuries or dropping the latest events at the column limit.
  const span=Date.parse(r.to||ordered.at(-1))-Date.parse(r.from||ordered[0])
  const trim=span>3660*86400000
  const lo=trim?ordered[0]:r.from||ordered[0], hi=trim?ordered.at(-1):r.to||ordered.at(-1)
  const keys=hideEmptyDays?active:[]
  if(!hideEmptyDays){
    const d=new Date(lo+'T12:00:00')
    while(date(d)<=hi&&keys.length<40000){
      keys.push(date(d))
      d.setDate(d.getDate()+1)
    }
  }
  const dense=hideEmptyDays&&keys.length>14,time=dailyMode==='time'
  const full=new Intl.DateTimeFormat(locale,{year:'numeric',month:'short',day:'numeric'})
  const brief=new Intl.DateTimeFormat(locale,{month:'short',day:'numeric'})
  const cols=keys.map(key=>{
    const v=values.get(key),day=new Date(key+'T12:00:00')
    const numbers=!v?[]:time?v.periods:[v.input-v.cache,v.output-v.reason,v.cache,v.reason]
    const parts=numbers.map((x,i)=>time?periods[i]+' · '+num(x)+(v.total?' · '+percentage(x,v.total):''):tr(types[i])+' '+num(x))
    const tip=full.format(day)+(v?tr(" · 总计 ")+num(v.total)+' · '+priceTip(v)+'\n'+parts.join('\n'):tr(" · 没有记录"))
    const tick=dense?Number(key.slice(5,7))+'/'+Number(key.slice(8)):brief.format(day)
    const stack=numbers.map((n,i)=>time?
      `<i data-period="${i}" title="${tick} · ${parts[i]}" style="height:${100*n/peak}%"></i>`:
      `<i style="background:${colors[i]};height:${100*n/peak}%"></i>`).join('')
    return `<button class="day" aria-label="${esc(tip)}" data-day="${key}" title="${esc(tip)}">${v?short(v.total):'—'}<span class="money">${v?amount(v):'—'}</span><span class="pillar">${stack}</span>${tick}</button>`
  })
  const hint=r.total.total?(lo===hi?'':' · '+tr("点击柱形查看当天"))+(r.global.unpriced?tr(" · * 仅已知小计"):''):' · '+tr("此范围内没有 Token 用量。")
  const range=lo===hi?dayLabel(lo):dayLabel(lo)+' '+tr("至")+' '+dayLabel(hi)
  const detail=time&&active.length?hourly(r,active.length):''
  const single=time&&lo===hi&&active.length
  return back+`<div class="${single?'singleDay':''}">${active.length?dayLegend(r,single):''}
    <div class="plot${hideEmptyDays?' compact':''}${dense?' dense':''}" id="plot" role="group" aria-label="${tr("每日使用量")}">${cols.join('')}</div></div>
    <small>${range}${hint}</small><small id="dayReadout"></small>${detail}`
}
function showLatestDay(){
  const plot=$('plot')
  if(!plot)return
  if(hideEmptyDays){
    // Use spare space between complete columns so the first visible amount
    // doesn't lose its leading digits when the chart opens at the latest day.
    plot.style.gap=''
    const width=plot.clientWidth
    if(plot.scrollWidth>width){
      const gap=parseFloat(getComputedStyle(plot).columnGap)
      let remaining=width,count=0
      for(let bar=plot.lastElementChild;bar;bar=bar.previousElementSibling){
        const size=bar.getBoundingClientRect().width+(count?gap:0)
        if(size>remaining)break
        remaining-=size
        count++
      }
      if(count>1)plot.style.gap=gap+remaining/(count-1)+'px'
    }
  }
  plot.scrollLeft=plot.scrollWidth
}
function redrawChart(){
  if(!last||!$('dailyBody'))return
  $('hideEmptyDays').setAttribute('aria-checked',String(hideEmptyDays))
  for(const b of $('daily').querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',String(b.dataset.mode===dailyMode))
  $('dailyBody').innerHTML=dailyBody(last)
  showLatestDay()
}
async function toggleEmptyDays(){
  hideEmptyDays=!hideEmptyDays
  redrawChart()
  try{await window.orca.storage.set(hideEmptyKey,hideEmptyDays)}catch{}
}
function changeMode(mode){
  if(dailyMode===mode)return
  dailyMode=mode
  highlight=pinned=null
  $('daily')?.removeAttribute('data-highlight')
  redrawChart()
}
function showHour(h=pinned){
  if($('facts'))$('facts').innerHTML=facts(last,h)
}
function selectPeriod(period,hour){
  highlight=period
  pinned=hour
  const daily=$('daily')
  if(period===null)daily.removeAttribute('data-highlight')
  else daily.dataset.highlight=period
  for(const b of daily.querySelectorAll('.bands button'))b.setAttribute('aria-pressed',String(+b.dataset.period===period))
  for(const b of daily.querySelectorAll('[data-hour]'))b.setAttribute('aria-pressed',String(+b.dataset.hour===hour))
  showHour()
}
function bindChart(){
  const daily=$('daily')
  if(highlight!==null)daily.dataset.highlight=highlight
  $('hideEmptyDays').onclick=toggleEmptyDays
  daily.onclick=async e=>{
    const d=e.target.closest('button')?.dataset
    if(!d)return
    if(d.mode&&dailyMode!==d.mode){
      changeMode(d.mode)
      try{await window.orca.storage.set(modeKey,d.mode)}catch{}
    }else if(d.hour!=null)selectPeriod(null,pinned===+d.hour?null:+d.hour)
    else if(d.period!=null)selectPeriod(highlight===+d.period?null:+d.period,null)
  }
  const peek=e=>{
    if(e.type==='focusin'&&e.target.dataset.day&&e.target.matches(':focus-visible'))
      $('dayReadout').textContent=e.target.title.replaceAll('\n',' · ')
    const b=e.target.closest('[data-hour]')
    if(b)showHour(+b.dataset.hour)
  }
  const leave=e=>{
    if(e.type==='focusout'&&e.target.dataset.day)$('dayReadout').textContent=''
    if(e.target.closest('[data-hour]'))showHour()
  }
  daily.addEventListener('focusin',peek)
  daily.addEventListener('focusout',leave)
  daily.addEventListener('pointerover',peek)
  daily.addEventListener('pointerout',leave)
  daily.onkeydown=e=>{
    if(e.key==='Escape'&&dailyMode==='time'&&last.total.total){selectPeriod(null,null);return}
    if(!['Home','End','ArrowLeft','ArrowRight'].includes(e.key))return
    const group=e.target.closest('[role=group]')
    if(!group)return
    const buttons=[...group.querySelectorAll('button:enabled')]
    const i=buttons.indexOf(e.target)
    if(i<0)return
    e.preventDefault()
    const j=e.key==='Home'?0:e.key==='End'?buttons.length-1:i+(e.key==='ArrowLeft'?-1:1)
    buttons[j]?.focus()
    if(buttons[j]?.dataset.mode)buttons[j].click()
  }
  showLatestDay()
}
const person=m=>(m.type==='workspace'?tr("Orca 工作区"):m.type==='bot'?'Bot':m.historical?tr("历史项目"):tr("项目"))+' · '+(m.missing?tr("成员缺失"):m.historical?m.name.replace(/^历史仓库 · /,tr("历史仓库 · ")):m.name)+' · '+m.id.slice(-8)
const folderName=k=>k==='loose'?tr("未分组"):last.state.folders.find(f=>f.id===k)?.name
function label(k){const m=last.members.find(m=>m.key===k);return m?person(m):folderName(k)||tr("全部")}
function rank(title,rows,action,base){
  return `<div class="box"><h2>${title}</h2><div class="ranks" tabindex="0" role="region" aria-label="${title}">${rows.map(b=>{
    const pct=base?100*b.total/base:0
    const sub=b.agents?.map(t=>'<span class="subtotal">'+esc(agentName(t.key))+' '+short(t.total)+' · '+amount(t)+'</span>').join('')
    const name=action==='scope'?label(b.key):action==='agent'?agentName(b.key):modelName(b.key)
    return `<button class="rank" data-${action}="${esc(b.key)}" title="${esc(name)} · ${num(b.total)} ${en()?"tokens":"Token"}&#10;${priceTip(b)}">
    <span class="line"><span>${esc(name)}</span><b>${short(b.total)} <span class="money">${amount(b)}</span></b></span>
    <span class="track"><i style="width:${pct}%"></i></span>
    <small class="line"><span>${countText(b.sessions," 个会话","session")} · ${countText(b.n," 条事件","event")}</span><span>${pct.toFixed(2)}%</span></small>
    ${sub?`<small>${sub}</small>`:''}</button>`
  }).join('')||'<small>'+tr("暂无记录")+'</small>'}</div></div>`
}
function coverage(data){
  const stats=Object.values(data.stats||{}),count=k=>stats.reduce((n,s)=>n+s[k],0)
  const issues=data.issues?.length||0,labels=[]
  if(!count('sessions')) return tr("没有可核验的用量")
  if(count('failed')) labels.push(countText(count('failed')," 份文件读取失败","file failed","files failed"))
  if(count('unmatched')) labels.push(countText(count('unmatched')," 个会话句柄无计量","unmetered handle"))
  if(!issues&&data.dshLimited)labels.push(tr("DeepSeek · 已计量但无唯一归属"))
  if(issues) labels.push(countText(issues," 类扫描提示","scan notice"))
  return labels.length?labels.join(' · '):tr("已扫描本地来源 · 无扫描异常")
}
const usd=(n,exact=false)=>{
  const nano=BigInt(n)
  if(!exact&&nano>0n&&nano<10000000n)return en()?'<$0.01':'＜$0.01'
  const value=exact?nano:(nano+5000000n)/10000000n
  const scale=exact?1000000000n:100n
  const fraction=String(value%scale).padStart(exact?9:2,'0').replace(/0+$/,'').padEnd(2,'0')
  return '$'+(value/scale).toLocaleString(locale)+'.'+fraction
}
function amount(b,exact=false){
  if(!b.total)return '—'
  if(b.total===b.unpriced)return tr("未计价")
  return usd(b.nano,exact)+(b.unpriced?'*':'')
}
const priceTip=b=>tr("API 等效估算 ")+amount(b,true)+(b.unpriced?tr(" · 未计价 ")+num(b.unpriced)+(en()?' tokens':' Token'):'')
function overview(t){
  const pct=t.unpriced/t.total*100
  const gap=t.unpriced?tr("未计价 ")+short(t.unpriced)+(en()?' tokens · ':' Token · ')+(pct<.01?(en()?'<0.01':'＜0.01'):Number(pct.toFixed(2)))+'%':''
  return `<div class="costbar">
    <div class="line" title="${priceTip(t)}"><span>${tr("API 等效估算 · USD")}</span>
    <strong>${amount(t).replace('*','')}</strong>
    ${gap?`<small class="warning">${t.nano?tr("已知小计 · "):''}${gap}</small>`:''}</div>
    <div class="actions"><button data-sheet="rates">${tr("费率")}</button><button data-sheet="events">${tr("明细")}</button></div></div>`
}
function priceLines(r){
  return `<p class="note">${tr("按事件估算，每百万 Token 的美元单价依次为未缓存输入 / 读 / 输出 / 写（5 分钟 / 1 小时）。推理已含在输出中。")}</p>
  <p class="note">${tr("Orca 1.4.321 · Google AI Studio 标准价 · 2026-12-27。OpenCode 优先采用消息正金额。* 仅含已知小计。")}</p>
  <p class="note">${tr("DeepSeek 按事件时间套用当前 API 峰谷价，非账户账单。未确认的路由或时段可手工补价。")}</p>
  ${r.pricing.map((v,i)=>`<div class="record">
    <div class="line"><b>${esc(modelName(v.model))}</b><b class="money">${amount(v)}</b></div>
    <small>${esc([agentName(v.agent),v.provider,tr(v.source)].filter(Boolean).join(' · '))} · ${short(v.total)} ${en()?"tokens":"Token"}${v.unpriced&&v.unpriced<v.total?tr(" · 未计价 ")+short(v.unpriced):''}</small>
    ${v.chosen?`<span>${v.limit?(v.long?tr("长档 > "):tr("常规档 ≤ "))+num(v.limit)+' · ':''}${v.chosen.map(num).join(' / ')}</span>`:''}
    ${v.editable?`<button data-rate="${i}">${v.saved?tr("修改补价"):tr("补价")}</button>`:''}</div>`).join('')}`
}
function eventLines(r){
  return r.detail.map(t=>`<div class="record">
    <div class="line"><b>${esc(agentName(t.agent))} · ${esc(modelName(t.model))}</b><b class="money">${amount({...t.price,total:t.total},true)}</b></div>
    <small>${new Date(t.at).toLocaleString(locale)} · ${esc(label(t.owner))}</small>
    ${num(t.total)} ${en()?"tokens":"Token"} · ${esc(tr(t.price.source))}${t.price.long?tr(" · 长档"):''}${t.price.unpriced&&t.price.unpriced<t.total?tr(" · 未计价 ")+num(t.price.unpriced)+(en()?' tokens':' Token'):''}
    <small>${tr("输入")} ${num(t.input)} (${t.agent==='DeepSeek'&&t.write===null?
      tr("缓存")+' '+num(t.cache)+' · '+tr("缓存读写未拆分"):
      tr("缓存读")+' '+num(t.cache-(t.write||0))+' / '+tr("缓存写")+' '+num(t.write||0)}) · ${tr("输出")} ${num(t.output)} (${tr("推理")} ${t.reason==null?'—':num(t.reason)})</small></div>`).join('')+
    `<div class="line"><button data-page="-1" ${q.offset?'':'disabled'}>${tr("上一页")}</button>${num(1+q.offset/30)} / ${num(Math.ceil(r.total.n/30))}<button data-page="1" ${q.offset+30>=r.total.n?'disabled':''}>${tr("下一页")}</button></div>`
}
function showSheet(mode){
  const rates=mode==='rates'
  const body=$('sheetBody'),restore=body.contains(document.activeElement)
  $('sheet').dataset.mode=mode
  $('sheetTitle').textContent=rates?tr("费率与来源"):tr("费用明细 · USD 估算")
  body.innerHTML=rates?priceLines(last):eventLines(last)
  if(!$('sheet').open)$('sheet').showModal()
  body.scrollTop=0
  if(restore)body.focus({preventScroll:true})
}
$('dismiss').onkeydown=e=>{
  if(['PageDown','PageUp','Home','End','ArrowDown','ArrowUp'].includes(e.key))$('sheetBody').focus({preventScroll:true})
}
// Paging replaces both the page controls and the original opener.
$('sheet').addEventListener('close',()=>{
  const sheet=$('sheet')
  if(!sheet.open&&(document.activeElement===document.body||sheet.contains(document.activeElement)))
    document.querySelector(`[data-sheet="${sheet.dataset.mode}"]`)?.focus({preventScroll:true})
})
$('dismiss').onclick=()=>$('sheet').close()
let pendingRate
$('sheetBody').onclick=e=>{
  const d=e.target.closest('button')?.dataset
  if(d?.page)update({offset:q.offset+30*Number(d.page)})
  if(d?.rate!=null){
    const row=last.pricing[d.rate]
    pendingRate={id:row.id,rev:last.priceRev}
    $('rateModel').textContent=[agentName(row.agent),row.provider,row.model].filter(Boolean).join(' · ')
    $('reference').textContent=row.model==='gemini-4-neon-b'?tr("可参考 Neon 的 3 / 0.15 / 15。未证实 Neon-B 同价，默认留空。"):''
    $('fields').innerHTML=[tr("输入"),tr("缓存读"),tr("输出"),tr("缓存写")].map((s,i)=>
      `<label>${s}<input type="number" required min="${i%2?0:.001}" step=".001" max="10000" value="${row.chosen?.[i]??''}"></label>`).join('')
    $('clearRate').hidden=!row.saved
    $('rateError').textContent=''
    $('rateDialog').showModal()
    $('rateForm').scrollTop=0
  }
}
$('cancelRate').onclick=()=>$('rateDialog').close()
$('clearRate').onclick=()=>saveRate(true)
$('rateForm').onsubmit=e=>{e.preventDefault();saveRate(false)}
async function saveRate(clear){
  if(!clear&&!$('rateForm').checkValidity()){
    $('rateError').textContent=tr("请选择缺价模型，填写有效单价（最多三位小数）")
    $('rateForm').querySelector('input:invalid')?.focus()
    return
  }
  $('saveRate').disabled=$('clearRate').disabled=true
  try{
    const rates=Array.from($('fields').querySelectorAll('input'),x=>x.valueAsNumber)
    const result=await request('rate',{...pendingRate,clear,rates})
    if(!result.ok)throw Error(result.error)
    $('rateDialog').close()
    await load()
  }catch(e){$('rateError').textContent=problem(e)}
  finally{$('saveRate').disabled=$('clearRate').disabled=false}
}
let showHistory=false,historyCount=0
function scopeOptions(r,scope){
  historyCount=0
  const visible=r.members.filter(m=>{
    if(m.type!=='project'||!m.historical||m.hasUsage!==false||m.key===scope)return true
    historyCount++
    return showHistory
  })
  $('scope').innerHTML=option('all',tr("全部文件夹与成员"))+r.state.folders.map(f=>option(f.id,tr("文件夹 · ")+f.name)).join('')+
    option('loose',tr("未分组"))+(r.ambiguousScope?option(scope,tr("旧标识有多个项目，请重新选择")):'')+visible.map(m=>option(m.key,person(m))).join('')
  $('scope').value=scope
}

// Keep the selects as the source of values and change events. Render the
// picker inside the frame so Chromium never opens the OS selection window.
function filterMenus(){
  const controls=new Map()
  const popup=document.createElement('div'),more=document.createElement('button')
  popup.id='filter-popup'
  more.id='filter-history'
  more.type='button'
  const menu=document.createElement('div')
  menu.id='filter-menu'
  menu.setAttribute('role','listbox')
  more.setAttribute('aria-controls',menu.id)
  popup.hidden=true
  popup.append(menu,more)
  document.body.append(popup)
  let current,active
  let prefix='',typedAt=0

  function close(){
    if(!current)return
    prefix=''
    const button=controls.get(current)
    button.setAttribute('aria-expanded','false')
    button.removeAttribute('aria-activedescendant')
    popup.hidden=true
    menu.replaceChildren()
    current=active=null
  }
  function position(){
    if(!current)return
    const rect=controls.get(current).getBoundingClientRect()
    const {clientWidth:w,clientHeight:h}=document.documentElement
    if(rect.bottom<=0||rect.top>=h)return close()
    const above=rect.top-12,below=h-rect.bottom-12
    const width=Math.min(w-16,410),limit=292 // Ten single-line options and panel padding.
    Object.assign(popup.style,{maxWidth:width+'px',minWidth:Math.min(width,Math.max(174,rect.width))+'px'})
    const up=below<Math.min(limit,menu.scrollHeight+more.offsetHeight+2)&&above>below
    popup.style.maxHeight=Math.min(limit,up?above:below)+'px'
    popup.style.left=Math.max(8,Math.min(rect.left,w-8-popup.offsetWidth))+'px'
    popup.style.top=(up?rect.top-4-popup.offsetHeight:rect.bottom+4)+'px'
  }
  function highlight(row,keyboard){
    active?.classList.remove('focused')
    active=row
    active.classList.toggle('focused',keyboard)
    controls.get(current).setAttribute('aria-activedescendant',active.id)
    const top=active.offsetTop-5,bottom=active.offsetTop+active.offsetHeight+5
    if(top<menu.scrollTop||active.offsetHeight>menu.clientHeight)menu.scrollTop=top
    else if(bottom>menu.scrollTop+menu.clientHeight)menu.scrollTop=bottom-menu.clientHeight
  }
  function footer(){
    more.hidden=current!==$('scope')||!historyCount
    if(more.hidden){
      if(document.activeElement===more)controls.get(current).focus({preventScroll:true})
      return
    }
    more.textContent=showHistory?tr("收起无用量历史项目"):tr("显示全部历史项目（另 {n} 项）").replace('{n}',num(historyCount))
    more.setAttribute('aria-expanded',String(showHistory))
  }
  function populate(keyboard){
    prefix=''
    footer()
    const options=Array.from(current.options)
    const index=active?options.findIndex(o=>o.value===active.dataset.value):-1
    menu.replaceChildren(...options.map((o,i)=>{
      const row=document.createElement('div')
      row.id='filter-item-'+i
      row.setAttribute('role','option')
      row.setAttribute('aria-selected',String(o.selected))
      row.dataset.value=o.value
      row.textContent=o.textContent
      return row
    }))
    position()
    if(current)highlight(menu.children[index<0?current.selectedIndex:index],keyboard)
  }
  function open(select,keyboard){
    close()
    current=select
    const button=controls.get(select)
    button.focus({preventScroll:true})
    button.setAttribute('aria-expanded','true')
    menu.setAttribute('aria-label',select.getAttribute('aria-label'))
    popup.hidden=false
    menu.scrollTop=0
    populate(keyboard)
  }
  function choose(row){
    const select=current,value=row.dataset.value
    close()
    controls.get(select).focus({preventScroll:true})
    if(select.value===value)return
    select.value=value
    syncLabel(select)
    select.dispatchEvent(new Event('change',{bubbles:true}))
  }
  function syncLabel(select){
    const button=controls.get(select)
    button.setAttribute('aria-label',select.getAttribute('aria-label'))
    button.firstChild.textContent=select.selectedOptions[0]?.textContent??''
  }
  function locate(select,key){
    const now=performance.now()
    // Extend from the keyboard highlight. A fresh or repeated initial cycles
    // from the following option, independently of the pointer and selection.
    const extend=prefix && prefix!==key && now-typedAt<650
    const text=extend?prefix+key:key
    const start=active?Array.prototype.indexOf.call(menu.children,active):select.selectedIndex
    for(let i=0;i<select.length;i++){
      const index=(start+(extend?0:1)+i)%select.length
      if(!select.options[index].text.trimStart().toLowerCase().startsWith(text))continue
      if(!current)open(select,true)
      if(!current)return false
      prefix=text
      typedAt=now
      highlight(menu.children[index],true)
      return true
    }
    prefix=''
    return false
  }
  for(const select of document.querySelectorAll('#language, #filters select')){
    const button=document.createElement('button')
    button.type='button'
    button.className='filter-toggle'
    button.setAttribute('role','combobox')
    button.setAttribute('aria-label',select.getAttribute('aria-label'))
    button.setAttribute('aria-controls',menu.id)
    button.setAttribute('aria-expanded','false')
    button.append(document.createElement('span'))
    controls.set(select,button)
    if(select.id==='language')button.id='languageToggle'
    select.hidden=true
    select.after(button)
    syncLabel(select)
    button.onclick=()=>{
      if(!button.hasAttribute('aria-disabled'))current===select?close():open(select,false)
    }
    button.onkeydown=e=>{
      if(button.hasAttribute('aria-disabled')||e.defaultPrevented||e.isComposing||e.keyCode===229||e.ctrlKey||e.metaKey||e.altKey)return
      if(e.key==='Tab'){
        if(!current||more.hidden||e.shiftKey)return close()
        e.preventDefault()
        return more.focus({preventScroll:true})
      }
      if(e.key==='Escape'&&current){e.preventDefault();e.stopPropagation();return close()}
      if(e.key.length===1&&e.key!==' '){
        if(locate(select,e.key.toLowerCase()))e.preventDefault()
        return
      }
      if(!['ArrowUp','ArrowDown','Home','End','Enter',' '].includes(e.key))return
      prefix=''
      e.preventDefault()
      if(e.key==='Enter'||e.key===' '){
        if(!e.repeat)current?choose(active):open(select,true)
        return
      }
      if(!current)open(select,true)
      if(!current)return
      const next={Home:menu.firstElementChild,End:menu.lastElementChild,
        ArrowUp:active.previousElementSibling,ArrowDown:active.nextElementSibling}
      highlight(next[e.key]||active,true)
    }
  }
  more.onclick=()=>{
    showHistory=!showHistory
    scopeOptions(last,current.value)
    controls.get(current).focus({preventScroll:true})
    populate(true)
  }
  more.onkeydown=e=>{
    if(e.key!=='Escape'&&e.key!=='Tab'&&e.key!=='ArrowUp')return
    if(e.key!=='Tab'||e.shiftKey)e.preventDefault()
    if(e.key==='Escape')e.stopPropagation()
    controls.get(current).focus({preventScroll:true})
    if(e.key==='Escape'||e.key==='Tab'&&!e.shiftKey)close()
    else highlight(active,true)
  }
  menu.onmousedown=e=>e.preventDefault() // Keep DOM focus on the combobox, including on scrollbar drag.
  menu.onclick=e=>{if(e.target.matches('[role=option]'))choose(e.target)}
  function outside(e){
    if(current&&!controls.get(current).contains(e.target)&&!popup.contains(e.target))close()
  }
  document.addEventListener('pointerdown',outside,true)
  document.addEventListener('focusin',outside)
  window.addEventListener('blur',close)
  window.addEventListener('scroll',position)
  function resize(){
    position()
    if(active)highlight(active,active.classList.contains('focused'))
  }
  window.addEventListener('resize',resize)
  new ResizeObserver(resize).observe($('filters'))
  return ()=>{
    controls.forEach((button,select)=>syncLabel(select))
    if(!current)return
    // The worker may refresh the options while the user is browsing.
    if(current.length===menu.childElementCount&&Array.from(current.options).every((o,i)=>{
      const row=menu.children[i]
      return row.dataset.value===o.value&&row.textContent===o.textContent&&row.getAttribute('aria-selected')===String(o.selected)
    })){footer();position()}
    else populate(active.classList.contains('focused'))
  }
}
const syncFilters=filterMenus()
let startDraft
const startForm=$('startForm'),startDay=$('startDay')
function displayStart(r,unsaved){
  $('tracking').hidden=false
  const {mode,day,invalid}=r.tracking
  $('startLabel').textContent=mode==='all'?tr("全部历史记录"):mode==='custom'?tr("自定义起始日期")+' · '+day:
    tr("自首次使用 Orca 起")+(r.start?' · '+r.start.day:'')
  const empty=r.to&&r.to<r.from
  const range=r.to?r.from+' – '+r.to:r.from?r.from+' '+tr("及以后"):tr("无日期限制")
  $('effective').textContent=r.paused?tr("未找到可靠统计起点，暂不汇总"):empty?tr("所选日期早于统计起点，记录未纳入。"):tr("生效范围")+' · '+range
  $('effective').classList.toggle('warning',!!(r.paused||empty))
  $('startWarning').textContent=[invalid?tr("统计起点设置无效，已使用默认值。请重新保存。"):'',
    unsaved?tr("首次使用日未能保存，请稍后刷新。"):''].filter(Boolean).join(' ')
}
function toggleDate(){
  startDay.hidden=startDay.disabled=startForm.elements.mode.value!=='custom'
  $('startError').textContent=''
}
$('changeStart').onclick=()=>{
  startDraft=last.tracking
  startForm.elements.mode.value=startDraft.mode
  startDay.value=startDraft.day||last.start?.day||date(new Date())
  $('orcaDate').textContent=last.start?.day||tr("未找到可靠统计起点，暂不汇总")
  toggleDate()
  $('startDialog').showModal()
  startForm.querySelector(':checked').focus()
}
startForm.onchange=toggleDate
$('closeStart').onclick=$('cancelStart').onclick=()=>$('startDialog').close()
$('startDialog').oncancel=e=>{if($('saveStart').disabled)e.preventDefault()}
startForm.onsubmit=async e=>{
  e.preventDefault()
  if($('saveStart').disabled)return
  if(!startDay.checkValidity()){
    $('startError').textContent=tr("请选择有效的起始日期")
    startDay.focus()
    return
  }
  const cmd={...startDraft,mode:startForm.elements.mode.value,day:startDay.value}
  for(const control of startForm.elements)control.disabled=true
  try{
    const result=await request('tracking',cmd)
    if(!result.ok)throw Error(result.error)
    $('startDialog').close()
    update({})
  }catch(e){$('startError').textContent=problem(e)}
  finally{
    for(const control of startForm.elements)control.disabled=false
    startDay.disabled=startDay.hidden
  }
}
function sourceInfo(data){
  const box=$('sources')
  box.hidden=!data.stats
  if(!data.stats)return
  box.querySelector('summary').textContent=tr("来源覆盖")
  const gap=data.report.dshUnassigned
  const excluded=gap?.n?countText(gap.n," 笔","record")+' · '+num(gap.total)+(en()?' tokens':' Token'):
    !gap?tr("缺少统计起点"):data.stats.DeepSeek?.sessions?tr("本期没有符合条件的记录"):tr("没有可核验的用量")
  const selected=data.report.agents.map(a=>esc(agentName(a.key))+' · '+countText(a.sessions," 个会话","session")+' · '+num(a.total)+(en()?' tokens':' Token'))
  box.querySelector('div').innerHTML='<b>'+tr("当前筛选")+'</b><small>'+(selected.join(' / ')||tr("暂无记录"))+'</small>'+
    '<b>'+tr("DeepSeek · 已计量但无唯一归属")+'</b><small>'+excluded+'</small>'+
    '<small>'+tr("去重后仅按统计起点和日期筛选，不计入用量或费用。")+'</small>'+
    '<b>'+tr("扫描概况（筛选前）")+'</b>'+Object.entries(data.stats).map(([key,v])=>
    '<small>'+esc(agentName(key))+' · '+countText(v.files," 份文件","file")+' · '+
    countText(v.sessions," 个计量会话","metered session")+' · '+
    countText(v.unmatched," 个句柄无计量","unmetered handle")+'</small>').join('')+
    data.issues.filter(x=>x.kind.startsWith('DeepSeek · ')).map(x=>
      '<small>DeepSeek · '+esc(tr(x.kind.slice('DeepSeek · '.length)))+' × '+num(x.n)+'</small>').join('')
}
function render(data){
  const r=data.report,t=r.total
  last=r
  if(q.scope==='unknown')q.offset=0
  q.scope=r.scope
  $('filters').hidden=false
  $('worktree').value=q.worktree?'tree':''
  scopeOptions(r,q.scope)
  if($('scope').selectedIndex<0){q.scope='all';q.offset=0;return load()}
  const reset=$('reset')
  $('ranges').innerHTML=Object.entries(ranges).map(([k,v])=>`<button data-range="${k}" aria-pressed="${q.range===k}" class="${q.range===k?'active':''}">${tr(v)}</button>`).join('')
  $('ranges').append(reset)
  $('dates').hidden=q.range!=='custom'
  $('from').value=r.requestedFrom;$('to').value=r.to
  const agents=new Set(r.available.map(a=>a.agent)),models=new Set(r.available.filter(a=>!q.agent||a.agent===q.agent).flatMap(a=>a.models))
  if(q.agent) agents.add(q.agent)
  if(q.model) models.add(q.model)
  for(const [k,list,name] of [['agent',agents,tr("全部 Agent")],['model',models,tr("全部模型")]]){
    $(k).innerHTML=option('',name)+[...list].sort().map(s=>option(s,k==='agent'?agentName(s):modelName(s))).join('')
    $(k).value=q[k]
  }
  syncFilters()
  const undated=data.issues.filter(x=>x.kind.includes("无请求时间")).reduce((s,x)=>s+x.n,r.unknownTime)
  displayStart(r,data.startUnsaved)
  const since=tr("仅统计已归属用量（含未分组）")
  $('content').innerHTML='<p id="since" class="note">'+since+(undated?' · '+num(undated)+tr(" 条时间不明，未计入"):'')+'</p>'+metric(t)+overview(t)+
    chart(r)+
    `<div class="pair">${rank(tr("按模型"),r.models,'model',t.total)}${rank(tr("按成员 · Agent 小计"),r.people,'scope',t.total)}</div>
    <div class="pair">${rank(tr("按 Agent"),r.agents,'agent',t.total)}${rank(tr("同范围全部文件夹"),r.parts,'scope',r.global.total)}</div>`
  bindChart()
  if($('sheet').open) showSheet($('sheet').dataset.mode)
}
window.addEventListener('resize',()=>{if(hideEmptyDays)showLatestDay()})

function disabled(wait) {
  $('more').disabled=$('refresh').disabled=wait
  $('manage').disabled=$('create').disabled=!last||wait
}
async function load(refresh=false,open=false,rebuild=false){
  clearTimeout(timer)
  const id=++seq
  disabled(true)
  try {
    const data=await request('view',{...q,refresh,open,rebuild,hostLocale:open?(window.orca.locale||navigator.language):undefined})
    if(id!==seq) return
    $('version').textContent=data.version?'v'+data.version:''
    if(data.error) throw Error(data.error)
    const p=data.progress
    $('updated').textContent=data.at?tr("数据截至 ")+new Date(data.at).toLocaleString(locale)+' · '+coverage(data):tr("离线扫描 · 不读取云端用量")
    $('status').innerHTML=data.running?`${data.queued?tr("全量重建已排队 · 正在刷新"):data.rebuilding?tr("正在全量重建"):tr("正在扫描")} ${esc(agentName(p.agent))}　${num(p.done)} / ${num(p.total)} ${data.report?tr("· 显示上次快照"):''}<div class="progress"><i style="width:${100*p.done/(p.total||1)}%"></i></div>`:
      data.failed?(data.decodeFailed?tr("计量记录损坏，修复后请刷新。"):tr("未能完整读取，请检查来源或稍后刷新。"))+(data.report?tr("保留上次快照和截至时间。"):''):
      [data.dshLimited?tr("DeepSeek 部分记录缺少计量或唯一归属，详见来源覆盖。"):'',data.limited?tr("宿主清单不完整，已结合本机身份快照。"):'',data.volatile?tr("本次结果仅在内存中，缓存写入失败。"):'',data.growing?tr("扫描期间有新增记录，下次刷新纳入。"):'',
       data.report?.pending.length?tr("旧标识对应多个项目，未自动归组。请在管理分组中选择对应项目。"):'',
       data.report?.duplicates.length?num(data.report.duplicates.length)+tr(" 个成员在多个文件夹中，暂计入未分组。请在管理分组中选择目标文件夹，勾选冲突成员并保存。"):''].filter(Boolean).join(' ')
    sourceInfo(data)
    if(data.report) render(data)
    disabled(data.running)
    if(data.running) timer=setTimeout(()=>load(),850)
  } catch(e) {
    if(seq!==id) return
    $('status').textContent=tr("无法显示 · ")+problem(e)
    $('sheet').close()
    $('rateDialog').close()
    $('content').innerHTML=''
    $('tracking').hidden=$('sources').hidden=true
    $('startWarning').textContent=''
    disabled(false)
  }
}
function update(patch){
  if('range' in patch||'from' in patch||'to' in patch)pinned=null
  Object.assign(q,{offset:0},patch)
  load()
}
$('refresh').onclick=()=>load(true)
$('more').onclick=()=>$('rebuildDialog').showModal()
$('closeBuild').onclick=$('cancelBuild').onclick=()=>$('rebuildDialog').close()
$('rebuild').onclick=()=>{$('rebuildDialog').close();load(false,false,true)}
$('reset').onclick=()=>{previousRange=highlight=pinned=null;q=defaults();load()}
for(const k of ['worktree','agent','scope','model','from','to']){
  $(k).onchange=()=>{
    if(k==='from'||k==='to')previousRange=null
    update({[k]:k==='worktree'?!!$(k).value:$(k).value,...(k==='agent'?{model:''}:{})})
  }
}
document.querySelector('main').addEventListener('click',e=>{
  const d=e.target.closest('button')?.dataset
  if(!d)return
  if(e.target.closest('#backRange')&&previousRange){
    const range=previousRange
    previousRange=null
    update(range)
  }
  if(d.range){
    previousRange=null
    update(d.range==='custom'?{range:d.range,from:$('from').value||date(new Date()),to:$('to').value||date(new Date())}:{range:d.range})
  }
  if(d.day){
    if(q.range==='custom'&&q.from===d.day&&q.to===d.day)return
    previousRange??={range:q.range,from:q.from,to:q.to}
    update({range:'custom',from:d.day,to:d.day})
  }
  if(d.scope) update({scope:d.scope})
  if(d.agent) update({agent:d.agent,model:''})
  if(d.model) update({model:d.model})
  if(d.sheet) showSheet(d.sheet)
})
let draft
function openFolder(id=''){
  const {state,members}=last
  const f=state.folders.find(x=>x.id===id)
  draft={id:f?.id,rev:state.rev}
  $('dialogTitle').textContent=f?tr("管理分组"):tr("新建文件夹")
  const pending=last.pending
  $('choose').innerHTML=option('',tr("＋ 新建文件夹"))+state.folders.map(x=>option(x.id,x.name+(pending.some(p=>x.keys.includes(p.key))?tr(" · 待确认"):''))).join('')
  $('choose').value=f?.id||''
  $('choose').hidden=!state.folders.length
  $('remove').hidden=!f
  $('remove').textContent=tr("删除文件夹")
  $('name').value=f?.name||''
  $('feedback').textContent=''
  $('find').value=''
  const conflicts=pending.filter(p=>f?.keys.includes(p.key)).map(p=>{
    const choices=p.choices.map(key=>{
      const member=members.find(m=>m.key===key)
      return option(key,person(member)+' · '+member.id)
    }).join('')
    return `<label><span>${tr("旧标识对应多个项目")}<small>${esc(JSON.parse(p.key)[2])}</small>
      <select data-old="${esc(p.key)}" aria-label="${tr("确认旧项目归属")}">${option('',tr("保留原标识，暂不归组"))}${choices}${option('remove',tr("移除此旧标识"))}</select></span></label>`
  }).join('')
  $('choices').innerHTML=conflicts+members.map(m=>{
    const groups=state.folders.filter(x=>x.keys.includes(m.key))
    const conflict=last.duplicates.includes(m.key)
    const checked=!conflict&&f?.keys.includes(m.key)
    return `<label><input type="checkbox" value="${esc(m.key)}" ${checked?'checked':''} ${m.missing&&!checked?'disabled':''}>
    <span>${esc(person(m))}<small>${esc(m.host)} · ${esc(m.id)} · ${conflict?tr("分组冲突，待选择 · "):''}${esc(groups.map(x=>x.name).join(' / ')||tr("未分组"))}</small></span></label>`
  }).join('')||'<small>'+tr("还没有可识别的成员，可先保存空文件夹。")+'</small>'
  if(!$('editor').open) $('editor').showModal()
  $('form').scrollTop=0
  $('choices').scrollTop=0
  $('name').focus()
}
$('choose').onchange=()=>openFolder($('choose').value)
$('find').oninput=()=>{
  for(const label of $('choices').querySelectorAll('label')) label.hidden=!label.textContent.toLowerCase().includes($('find').value.trim().toLowerCase())
}
$('create').onclick=()=>openFolder()
$('manage').onclick=()=>openFolder(last.state.folders.find(f=>f.id===q.scope)?.id||last.state.folders[0]?.id)
$('close').onclick=()=>$('editor').close()
$('remove').onclick=()=>{
  if(draft.confirm) return save(true)
  draft.confirm=true
  $('feedback').textContent=tr("只解除分组，保留所有成员、项目和用量。")
  $('remove').textContent=tr("确认删除")
}
$('form').onsubmit=e=>{e.preventDefault();save(false)}
async function save(remove) {
  if(!remove&&!$('name').value.trim()){
    $('feedback').textContent=tr("请输入 1 至 40 个字符")
    $('name').focus()
    return
  }
  $('save').disabled=$('remove').disabled=true
  try {
    const keys=Array.from($('choices').querySelectorAll('input:checked'),c=>c.value)
    const resolve=[]
    for(const control of $('choices').querySelectorAll('select[data-old]')){
      const key=control.dataset.old
      if(!control.value) keys.push(key)
      else resolve.push({key,target:control.value==='remove'?null:control.value})
    }
    const result=await request('save',{...draft,keys,resolve,remove,name:$('name').value})
    if(!result.ok) throw Error(result.error)
    $('editor').close()
    update({scope:result.id})
  } catch(e) {$('feedback').textContent=problem(e)}
  finally {$('save').disabled=$('remove').disabled=false}
}
// A blank custom editor only hosts the dashboard. No document content is saved or modified.
window.orca?.document?.session?.().catch(()=>{})
const languageKey='language.v1'
async function start(){
  // A retained sidebar no longer remounts to pick up preferences saved in Wide.
  const reads=new Map()
  async function readPreference(key){
    const token=Symbol()
    reads.set(key,token)
    let value
    try{value=await window.orca.storage.get(key)}catch{return}
    if(reads.get(key)!==token)return
    if(key===languageKey){
      const mode=['en','zh'].includes(value)?value:'auto'
      if(mode===$('language').value)return
      applyLanguage(mode)
      syncFilters()
    }else if(key===modeKey){
      changeMode(value==='type'?'type':'time')
      return
    }else{
      if(hideEmptyDays===(value===true))return
      hideEmptyDays=value===true
    }
    if(last)load()
  }
  if(!window.orca.document)window.orca.storage?.onDidChange?.(({key})=>{
    if(key===languageKey||key===hideEmptyKey||key===modeKey)readPreference(key)
  })
  await Promise.all([languageKey,hideEmptyKey,modeKey].map(readPreference))
  $('language').onchange=async()=>{
    const next=$('language').value
    applyLanguage(next)
    syncFilters()
    $('languageError').textContent=''
    load()
    $('languageToggle').setAttribute('aria-disabled','true')
    try{await window.orca.storage.set(languageKey,next)}
    catch{$('languageError').textContent=tr("无法保存语言偏好")}
    finally{$('languageToggle').removeAttribute('aria-disabled')}
  }
  window.orca.plugin.on?.('usageChanged',event=>{refreshCard();event?.tracking?update({}):load()})
  load(false,true)
}

// The dialog owns an independent request generation. No dashboard query,
// persisted preference or folder filter is changed when switching designs.
function setupSharing(){
  const dialog=$('annualDialog'),buttons=[$('styleA'),$('styleB')],preview=$('preview')
  const save=$('saveCard'),share=$('shareCard'),consent=$('consent'),link=$('publicUrl')
  const messages={
    loading:"等待本机快照…",start:"无法确认统计起点，请在主页面检查。",stale:"快照已过期或统计起点已变更，请刷新后重开。",
    empty:"本年度统计区间没有可归属用量。",failed:"快照不完整或无法读取，请刷新后重试。",
    publishing:"正在通过 Orca 发布…",published:"链接已生成。选中复制，可在 Orca 工件中管理。",
    blocked:"Orca 或团队已禁用公开分享，未上传。",unsupported:"当前宿主不支持公开分享，未上传。",
    unavailable:"未能启动分享，请重开预览。",unknown:"无法确认发布结果，请先在 Orca 工件中查看。",
    busy:"另有发布正在进行，请稍后重试。"
  }
  let seq=0,draw=0,style,data,png,timer,posting=false,renderCard
  const say=text=>{$('annualState').textContent=text}
  const visible=id=>id===seq&&dialog.open
  function cancel(){
    consent.hidden=true
    $('exports').hidden=false
  }
  function reset(){
    draw++
    png=null
    preview.replaceChildren()
    cancel()
    save.disabled=share.disabled=true
    link.hidden=true
    link.value=''
  }
  function expired(){
    if(!data?.card||Date.now()>=data.expires||new Date().getFullYear()!==Number(data.card.to.slice(0,4))){
      reset()
      data=null
      say(tr(messages.stale))
      return true
    }
    return false
  }
  function select(next){
    if(posting)return
    style=next
    for(const b of buttons)b.setAttribute('aria-pressed',String(b.id==='style'+style))
    if(data?.spent)loadCard()
    else if(data?.card)paint()
  }
  async function paint(){
    reset()
    if(expired())return
    const token=draw
    const current=()=>token===draw&&dialog.open
    say(tr("正在生成预览…"))
    try{
      const image=new Image(1600,1000)
      const c=data.card
      image.alt=$('style'+style).textContent+' · '+c.from+' – '+c.to+' '+c.time+' · '+num(c.total)+(en()?' tokens':' Token')
      image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(renderCard(data.card,style,en()))
      preview.append(image)
      await image.decode()
      if(!current())return
      // Encode before enabling the button. Orca needs saveAs during the actual press.
      const canvas=document.createElement('canvas')
      canvas.width=1600;canvas.height=1000
      canvas.getContext('2d').drawImage(image,0,0)
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
      const bytes=await blob.arrayBuffer()
      if(!current()||expired())return
      png=bytes
      save.disabled=typeof window.orca.files?.saveAs!=='function'
      share.disabled=!data.id
      say([save.disabled?tr("当前宿主无法保存 PNG。"):'',!data.id?tr("当前宿主未提供 Orca 分享命令。"):''].filter(Boolean).join(' '))
    }catch{if(current())say(tr("无法生成预览。"))}
  }
  async function loadCard(){
    if(!dialog.open||posting)return
    const id=++seq
    clearTimeout(timer)
    data=null
    reset()
    $('annualScope').textContent=''
    say(tr("正在生成预览…"))
    try{
      const [result,renderer]=await Promise.all([request('annual',{en:en()}),import('./cards.mjs')])
      if(!visible(id))return
      if(!result.card){
        say(tr(messages[result.state]||messages.failed))
        if(result.state==='loading')timer=setTimeout(loadCard,1200)
        return
      }
      data=result
      renderCard=renderer.cardSvg
      $('annualScope').textContent=[tr("本年已归属用量，不受看板筛选影响，不显示费用。"),
        result.unpriced?tr("含缺价用量。"):'',data.card.limited?tr("覆盖可能不完整。"):''].filter(Boolean).join(en()?' ':'')
      timer=setTimeout(()=>{if(visible(id)&&!posting)expired()},Math.max(0,result.expires-Date.now()))
      paint()
    }catch{if(visible(id))say(tr("无法生成预览。"))}
  }
  $('share').onclick=()=>{
    dialog.showModal()
    dialog.querySelector('.dialog-body').scrollTop=0
    if(!posting){
      data=null
      select('A')
      loadCard()
      buttons[0].focus()
    }
  }
  $('closeAnnual').onclick=()=>dialog.close()
  dialog.onclose=()=>{
    if(dialog.open)return
    clearTimeout(timer)
    if(!posting){seq++;data=null;reset()}
    $('share').focus()
  }
  buttons[0].onclick=()=>select('A')
  buttons[1].onclick=()=>select('B')
  save.onclick=async()=>{
    if(posting||!png||expired())return
    const token=draw
    save.disabled=true
    try{
      const result=await window.orca.files.saveAs({suggestedName:'TokenFjord-'+data.card.to+'-'+style+'.png',
        mimeType:'image/png',data:png.slice(0)})
      if(token===draw)say(result.status==='saved'?tr("已保存 PNG。"):tr("已取消保存。"))
    }catch{if(token===draw)say(tr("保存失败，请重试。"))}
    finally{if(token===draw)save.disabled=false}
  }
  share.onclick=()=>{
    if(!data?.id||expired())return
    say('')
    $('exports').hidden=true
    consent.hidden=false
    $('deny').focus()
  }
  $('deny').onclick=()=>{cancel();share.focus()}
  $('publish').onclick=async event=>{
    if(!event.isTrusted||posting||consent.hidden||!dialog.open||!data?.id||expired())return
    posting=true
    cancel()
    const id=data.id
    save.disabled=share.disabled=true
    for(const b of buttons)b.disabled=true
    $('closeAnnual').focus()
    say(tr(messages.publishing))
    let result
    try{
      result=await request('publishCard',{id,style,confirm:'orca-public'})
      while(result.state==='publishing'){
        await new Promise(resolve=>setTimeout(resolve,1000))
        result=await request('cardResult',{id})
      }
    }catch{result={state:'unknown'}}
    posting=false
    for(const b of buttons)b.disabled=false
    if(result.state!=='busy'){data.id=null;data.spent=true}
    share.disabled=!data.id
    save.disabled=!png||typeof window.orca.files?.saveAs!=='function'
    if(result.state==='published'&&result.url){
      link.value=result.url
      link.hidden=false
      if(dialog.open){link.focus();link.select()}
    }
    say(tr(messages[result.state]||messages.unknown)+(result.cleanup?' '+tr("临时卡片未能完全清理。"):''))
  }
  link.onclick=()=>link.select()
  return ()=>{if(dialog.open&&!posting&&link.hidden)loadCard()}
}
const refreshCard=setupSharing()

start()
