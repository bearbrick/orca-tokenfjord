import {localDay} from './scan.mjs'
import {restore,trackingStart} from './groups.mjs'
import {modelKey,quote} from './pricing.mjs'

// Same lifetime as the status bar. Don't mix calendar days after sleep or travel.
export const validThrough=at=>Math.min(at+600000,new Date(at).setHours(24,0,0,0))
export const timeZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone
export function freshness(s,now){
  if(!s)return 'loading'
  if(!Number.isSafeInteger(s.at)||s.at>now||now>=validThrough(s.at)||localDay(s.at)!==localDay(now))return 'stale'
  if(Object.values(s.stats||{}).some(x=>x.failed>0))return 'failed'
}

// Only IDs in the built-in public rate table can become card text.
// Never copy a raw label, provider, route, manual rate ID or arbitrary suffix.
function publicName(row){
  const key=modelKey(row)
  if(!key||key!==row.model)return ''
  return key.replace(/^(claude-\w+-\d+)-(\d+)$/,'$1.$2')
    .split('-').map(word=>word==='gpt'?'GPT':word==='deepseek'?'DeepSeek':
      word[0].toUpperCase()+word.slice(1)).join(' ').replace(/^GPT /,'GPT-')
}

const pad=n=>String(n).padStart(2,'0')
export function annual(s,tracking,prices,now=Date.now()){
  const state=freshness(s,now)
  if(state)return {state}
  const {floor}=trackingStart(s.start,tracking)
  if(tracking.invalid||floor==null)return {state:'start'}
  const end=new Date(s.at),to=localDay(end),jan=to.slice(0,4)+'-01-01'
  const from=floor>jan?floor:jan
  if(from>to)return {state:'empty'}
  const {canonical}=restore(null,s.members)
  const owners=new Set(s.members.filter(m=>m.host==='local'&&!m.missing&&['bot','project'].includes(m.type)).map(m=>m.key))
  const custom=new Map(prices.list.map(p=>[p.id,p.rates]))
  const sessions=new Set(),days=new Map(),models=new Map(),hours=Array(24).fill(0)
  let total=0,unpriced=false
  // The scanner has already resolved forks, duplicates and cumulative counters.
  for(const r of s.rows){
    if(!Number.isSafeInteger(r.at)||r.at>s.at||!r.day||r.day<from||r.day>to||
       !r.owner||!owners.has(canonical(r.owner))||r.total===0)continue
    if(localDay(r.at)!==r.day)return {state:'stale'}
    if(!Number.isSafeInteger(r.total)||r.total<0||!Number.isSafeInteger(total+=r.total))return {state:'failed'}
    if(r.sid&&r.agent)sessions.add(JSON.stringify([r.agent,r.sid]))
    days.set(r.day,(days.get(r.day)||0)+r.total)
    hours[new Date(r.at).getHours()]+=r.total
    const name=publicName(r)
    if(name)models.set(name,(models.get(name)||0)+r.total)
    if(!unpriced&&quote(r,custom).unpriced)unpriced=true
  }
  if(!total)return {state:'empty'}
  // Iterate calendar dates at local noon. DST days don't all last 24 hours.
  const daily=[],months=new Map()
  let streak=0,longest=0,first,last
  for(let d=new Date(from+'T12:00:00');localDay(d)<=to;d.setDate(d.getDate()+1)){
    const date=localDay(d),amount=days.get(date)||0,month=date.slice(5,7)
    daily.push([date.slice(5).replace('-','.'),amount])
    months.set(month,(months.get(month)||0)+amount)
    streak=amount?streak+1:0
    if(streak>longest){
      longest=streak
      first=daily[daily.length-streak][0]
      last=daily.at(-1)[0]
    }
  }
  const top=[...models].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,3)
  const other=total-top.reduce((n,[,value])=>n+value,0)
  if(other)top.push(['',other])
  const monthly=daily.length>62
  return {state:'ready',expires:validThrough(s.at),unpriced,
    card:{from,to,time:pad(end.getHours())+':'+pad(end.getMinutes()),total,sessions:sessions.size,
      active:days.size,longest,first,last,models:top,hours,monthly,trend:monthly?[...months]:daily,
      activity:daily.map(([,amount])=>amount>0),limited:!!(s.limited||s.dshLimited||s.growing||s.issues?.length)}}
}
