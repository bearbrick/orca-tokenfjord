import {localDay} from './scan.mjs'
import {trackingStart} from './groups.mjs'

const interval=5*60000
const zone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone

// The incremental ledger already contains differenced, deduplicated events.
// No dashboard filters, folder assignments or price queries are needed.
function todayTotal(snapshot,day){
  const owners=new Set(snapshot.members.filter(m=>!m.missing&&['bot','project'].includes(m.type)).map(m=>m.key))
  let total=0
  for(const r of snapshot.rows){
    if(r.day!==day||!Number.isFinite(r.at)||!r.owner||!owners.has(r.owner))continue
    total+=r.total
  }
  return Number.isSafeInteger(total)&&total>=0?total:null
}

function compact(n,zh){
  if(!zh)return n.toLocaleString('en-US',{notation:'compact',maximumFractionDigits:2})
  const unit=n>=1e8?1e8:n>=1e4?1e4:1
  return (n/unit).toLocaleString('zh-CN',{maximumFractionDigits:2})+(unit===1e8?'亿':unit===1e4?'万':'')
}

// Only completed passes can establish today's reading. A warm disk snapshot
// remains useful in the dashboard while the sources are being checked.
export function watchToday(orca,refresh,tracking){
  let timer,stopped=false,day=localDay(Date.now()),tz=zone(),due=Infinity,failures=0
  let scanZone=tz,sample,problem=false,auto=Intl.DateTimeFormat().resolvedOptions().locale
  let revision=0,last,sending=Promise.resolve(),retry=false,openFailed=false
  function draw(){
    if(stopped)return
    retry=false
    const id=++revision
    sending=sending.then(async()=>{
      if(stopped||id!==revision)return
      let mode,choice
      try{[mode,choice]=await Promise.all([orca.storage.get('language.v1'),tracking()])}catch{}
      if(stopped||id!==revision)return
      if(!choice)retry=true
      const zh=mode==='zh'||mode!=='en'&&/^zh(-|$)/i.test(auto)
      const locale=zh?'zh-CN':'en-US'
      const pending=zh?'待定':'Pending'
      const now=Date.now(),today=localDay(now)
      let total=null,reason=zh?'等待今日快照':'Waiting for a current snapshot'
      if(problem)reason=zh?'刷新失败，请在面板重试':'Refresh failed. Retry in the dashboard.'
      else if(sample&&choice&&sample.day===today&&now>=sample.at&&now-sample.at<2*interval&&zone()===sample.tz){
        const {floor}=trackingStart(sample.start,choice)
        if(floor==null)reason=zh?'缺少首次使用日':'First use date unavailable'
        else{
          total=floor>today?0:sample.total
          reason=(floor?(zh?'起点 ':'From ')+floor:(zh?'全部历史记录':'All history'))+
            ' · '+(zh?'截至 ':'As of ')+new Date(sample.at).toLocaleTimeString(locale)
        }
      }
      if(failures>=3)reason+=zh?' · 自动更新暂停，请手动刷新':' · Auto updates paused. Refresh manually.'
      const text=(zh?'今日 ':'Today ')+(total==null?pending:compact(total,zh)+(zh?' Token':' tokens'))
      const action=openFailed?(zh?'打开失败，请重试或点右侧鲸尾':'Retry or use the whale tail in the right sidebar'):
        (zh?'打开统计面板':'Open dashboard')
      const tooltip='TokenFjord · '+today+' · '+(total==null?pending:total.toLocaleString(locale)+(zh?' Token':' tokens'))+
        '\n'+(zh?'本机今日 · 全部已归属项目和 Bot':'Local day · All attributed projects and bots')+'\n'+reason+
        '\n'+action
      if(last===tooltip)return
      await orca.host.call('statusBar.update',{id:'today',text,tooltip})
      last=tooltip
    }).catch(()=>{
      // A rejected send may have reached the host. Recompute on the next
      // clock check unless a newer draw is already queued. Never replay text.
      last=undefined
      if(!stopped&&id===revision)retry=true
    })
  }
  function schedule(){
    if(stopped)return
    clearTimeout(timer)
    const now=Date.now(),midnight=new Date(now)
    midnight.setHours(24,0,0,0)
    // A bounded clock check catches sleep/resume and wall-clock changes. No I/O.
    timer=setTimeout(tick,Math.max(1,Math.min(30000,midnight-now,due-now)))
    timer.unref?.()
  }
  function tick(){
    if(stopped)return
    const now=Date.now(),next=localDay(now),currentZone=zone()
    if(next!==day||tz!==currentZone||sample&&(now<sample.at||now-sample.at>=2*interval)){
      day=next;tz=currentZone;sample=null
      draw()
      if(!failures)due=now
    }else if(retry)draw()
    if(now>=due){due=Infinity;refresh()}
    schedule()
  }
  let off
  try{off=orca.storage.onDidChange?.(({key})=>{if(key==='language.v1')draw()})}catch{}
  draw()
  schedule()
  return {
    draw,
    navigation(failed){if(openFailed!==failed){openFailed=failed;draw()}},
    locale(value){if(value&&value!==auto){auto=value;draw()}},
    begin(){scanZone=zone();due=Infinity;schedule()},
    finish(s,failed){
      if(stopped)return
      const now=Date.now()
      day=localDay(now)
      problem=failed||Object.values(s?.stats||{}).some(x=>x.failed>0)
      const stale=!s||!Number.isSafeInteger(s.at)||s.at>now||now-s.at>=2*interval||localDay(s.at)!==day||scanZone!==zone()
      tz=zone()
      sample=problem||stale?null:{day,tz,at:s.at,start:s.start,total:todayTotal(s,day)}
      // Back off and stop automatic retries after three unsuccessful passes.
      // A panel refresh can resume them. Never loop on an unwritable cache.
      failures=problem||stale||s.volatile?failures+1:0
      due=failures>=3?Infinity:now+(stale&&!problem&&failures===1?1:interval*Math.max(1,failures))
      draw()
      schedule()
    },
    stop(){
      if(stopped)return
      stopped=true
      retry=false
      clearTimeout(timer)
      if(typeof off==='function')off()
      else off?.dispose?.()
    }
  }
}
