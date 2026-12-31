import {quote,rateId,canFill,wireNano} from './pricing.mjs'
import {randomUUID} from 'node:crypto'
import {localDay} from './scan.mjs'

export const isMember=m=>m&&!m.missing&&['bot','project','workspace'].includes(m.type)

export function restore(value,members=[]) {
  const raw=value??{rev:0,folders:[]}
  // Migrate in memory only. A successful user edit persists the canonical keys.
  const aliases=new Map(),repos=new Map(),pending=new Map(),lookup=new Map()
  function claim(map,k,target){
    if(!map.has(k)) map.set(k,new Set())
    map.get(k).add(target)
  }
  for(const m of members){
    claim(aliases,m.key,m.key)
    for(const old of m.aliases??[]) claim(aliases,old,m.key)
    if(m.host==='local'&&m.type==='project') for(const repo of m.repositoryIds??[]){
      for(const prefix of ['','archive:']) claim(repos,JSON.stringify(['local','project',prefix+repo.toLowerCase()]),m.key)
    }
  }
  // Configuration keys stay byte-exact. Fold case only for independently
  // established local repository IDs, never for host names, bots or labels.
  function candidates(k){
    if(!lookup.has(k)){
      const targets=new Set(aliases.get(k))
      if(typeof k==='string'&&k.startsWith('["local","project","')){
        const repo=k.replace(/[\dA-Fa-f]{8}(?:-[\dA-Fa-f]{4}){3}-[\dA-Fa-f]{12}(?="\]$)/,id=>id.toLowerCase())
        for(const owner of repos.get(repo)??[]) targets.add(owner)
      }
      lookup.set(k,[...targets].sort())
    }
    return lookup.get(k)
  }
  const canonical=k=>candidates(k).length===1?candidates(k)[0]:k
  const state={...raw,folders:[]}
  if(!Number.isSafeInteger(raw.rev)||!Array.isArray(raw.folders)) throw Error('分组存储异常')
  const ids=new Set(),owners=new Map(),duplicates=new Set()
  for(const f of raw.folders) {
    if(typeof f.id!=='string'||!f.id.startsWith('g-')||ids.has(f.id)||!f.name||!Array.isArray(f.keys)) throw Error('文件夹格式异常')
    ids.add(f.id)
    const keys=[...new Set(f.keys.map(canonical))]
    state.folders.push({...f,keys})
    for(const k of keys){
      if(candidates(k).length>1){pending.set(k,candidates(k));continue}
      if(owners.has(k)) duplicates.add(k)
      owners.set(k,f.id)
    }
  }
  // If storage was manually edited, do not resolve conflicting ownership by insertion order.
  for(const k of duplicates) owners.delete(k)
  return {state,owners,duplicates,canonical,pending,candidates}
}

export function edit(state,cmd,members) {
  const {state:{rev,folders},duplicates,canonical,pending}=restore(state,members)
  if(cmd.rev!==rev) throw Error('分组已在其他窗口变更，请重新打开')
  const id=cmd.id||'g-'+randomUUID()
  const existing=folders.find(f=>f.id===id)
  if(cmd.id&&!existing) throw Error('文件夹不存在')
  const next=structuredClone(folders)
  if(cmd.remove) {
    if(!existing) throw Error('文件夹不存在')
    // Removing one claimant must not elect the remaining group by accident.
    const unresolved=new Set(existing.keys.filter(k=>duplicates.has(k)))
    return {rev:rev+1,folders:next.filter(f=>f.id!==id).map(f=>({...f,keys:f.keys.filter(k=>!unresolved.has(k))}))}
  }
  const name=String(cmd.name??'').trim()
  if(!name||name.length>40) throw Error('请输入 1 至 40 个字符')
  if(next.some(f=>f.id!==id&&f.name===name)) throw Error('文件夹名称已存在')
  const requested=new Set(cmd.keys.map(canonical))
  const unresolved=[]
  for(const choice of cmd.resolve??[]) if(!existing?.keys.includes(choice.key)||!pending.has(choice.key))
    throw Error('候选项目已变更，请重新打开分组')
  for(const old of existing?.keys??[]) if(pending.has(old)){
    const selected=cmd.resolve?.find(x=>x.key===old)
    if(selected){
      if(selected.target!==null&&!pending.get(old).includes(selected.target)) throw Error('候选项目已变更')
      if(selected.target) requested.add(selected.target)
    } else if(requested.has(old)||!pending.get(old).some(k=>requested.has(k)&&!existing.keys.includes(k))){
      unresolved.push(old)
    }
    requested.delete(old)
  }
  const keys=[...requested]
  if(keys.some(k=>pending.has(k))) throw Error('请选择具体项目')
  const known=new Set([...members.map(m=>m.key),...folders.flatMap(f=>f.keys)])
  if(keys.some(k=>!known.has(k))) throw Error('成员已变更')
  for(const f of next) f.keys=f.keys.filter(k=>!keys.includes(k))
  const target=next.find(f=>f.id===id)
  if(target) Object.assign(target,{name,keys:[...keys,...unresolved,...target.keys.filter(k=>duplicates.has(k))]})
  else next.push({id,name,keys})
  return {rev:rev+1,folders:next}
}

function validDay(day){
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day.startsWith('0000'))return false
  const d=new Date(day+'T12:00:00')
  return d.getFullYear()===Number(day.slice(0,4))&&d.getMonth()+1===Number(day.slice(5,7))&&d.getDate()===Number(day.slice(8))
}

// Store a calendar date, never an instant. The original Orca evidence stays separate.
export function trackingChoice({mode,day}={}){
  if(mode==='orca'||mode==='all')return {mode}
  if(mode!=='custom'||!validDay(day))throw Error('请选择有效的起始日期')
  return {mode,day}
}

export function bounds(q,now=Date.now()){
  const end=localDay(now),d=new Date(now)
  if(q.range==='all') return ['','']
  if(q.range==='custom') {
    if(!validDay(q.from)||!validDay(q.to)||q.from>q.to) throw Error('请选择有效的起止日期')
    return [q.from,q.to]
  }
  d.setDate(d.getDate()-([7,30,90].includes(+q.range)?+q.range:30)+1)
  return [localDay(d),end]
}
function bucket(key){
  return {key,nano:0n,unpriced:0,total:0,input:0,output:0,reason:0,unknownReason:0,cache:0,n:0,sids:new Set()}
}
function add(b,r,sid,price) {
  b.nano+=BigInt(price.nano);b.unpriced+=price.unpriced
  b.total+=r.total;b.input+=r.input;b.output+=r.output;b.cache+=r.cache;b.reason+=r.reason??0
  if(r.reason==null) b.unknownReason++
  b.n++;b.sids.add(sid)
}
function item(map,k){
  if(!map.has(k)) map.set(k,bucket(k))
  return map.get(k)
}
function pack({sids,...b}){return {...b,nano:wireNano(b.nano),sessions:sids.size}}
const rank=m=>Array.from(m.values(),pack).sort((a,b)=>b.total-a.total)
export function trackingStart(candidate,tracking){
  const start=Number.isSafeInteger(candidate?.at)&&candidate.at>=Date.UTC(2020,0)&&candidate.at<=Date.now()&&
    localDay(candidate.at)===candidate.day&&new Date(candidate.at).setHours(0,0,0,0)===candidate.at?candidate:null
  const floor=tracking.mode==='all'?'':tracking.mode==='custom'?tracking.day:start?.day
  return {start,floor}
}

export function query(snapshot,stored,q={},now=Date.now(),prices={rev:0,list:[]},tracking={mode:'orca',rev:0}){
  const custom=new Map(prices.list.map(x=>[x.id,x.rates])),pricing=new Map()
  const {state,owners,duplicates,canonical,pending,candidates}=restore(stored,snapshot.members)
  const members=new Map(snapshot.members.map(m=>[m.key,m]))
  const folders=new Map(),agents=new Map(),models=new Map(),people=new Map(),days=new Map(),matrix=new Map()
  const checks=new Map(),byPerson=new Map(),global=bucket('global'),selected=bucket('selected')
  const [requestedFrom,to]=bounds(q,now), available=new Map(),detail=[]
  // One wall-clock histogram for the entire selection, only four sums per day.
  const hours=Array(24).fill(0)
  const {start,floor}=trackingStart(snapshot.start,tracking)
  const paused=floor==null
  const from=floor>requestedFrom?floor:requestedFrom
  // The diagnostic is scoped to time only. Unowned events have no member
  // or reliable worktree and never enter the pricing or grouping pipelines.
  const dshUnassigned=paused?null:{n:0,total:0}
  function unassigned(day,n,total){
    if(paused||!day||day<from||to&&day>to)return
    dshUnassigned.n+=n
    dshUnassigned.total+=total
    if(!Number.isSafeInteger(dshUnassigned.total))throw Error('对账失败，已停止展示')
  }
  for(const bin of snapshot.dshUnassigned??[])unassigned(bin.day,bin.n,bin.total)
  let unknownTime=0
  // Older panels may still request the removed scope and a later page of it.
  const legacy=q.scope==='unknown'
  const scope=legacy?'all':canonical(q.scope)||'all',offset=legacy?0:Math.max(0,Number(q.offset)||0)
  for(const f of state.folders){
    item(folders,f.id)
    for(const key of f.keys) if(!members.has(key)&&!pending.has(key)){
      const [host,type,id]=JSON.parse(key)
      members.set(key,{key,host,type,id,name:'成员缺失',missing:true})
    }
  }
  item(folders,'loose')
  for(const [key] of members)
    if(scope==='all'||scope===key||scope===(owners.get(key)||'loose')) item(people,key)
  for(const r of snapshot.rows){
    // The scanner has already differenced, deduplicated and resolved the complete ledger.
    if(!Number.isFinite(r.at)||!r.day){unknownTime++;continue}
    if(!r.owner){
      // Reference scan keeps ownerless rows. Incremental snapshots omit them.
      if(!snapshot.dshUnassigned&&r.agent==='DeepSeek'&&r.total>0)unassigned(r.day,1,r.total)
      continue
    }
    const person=canonical(r.owner)
    const member=members.get(person)
    if(!isMember(member)) continue
    if(paused||r.day<from||to&&r.day>to||q.worktree&&!r.wt) continue
    if(!available.has(r.agent)) available.set(r.agent,new Set())
    available.get(r.agent).add(r.model)
    if(q.agent&&q.agent!==r.agent||q.model&&q.model!==r.model) continue
    const folder=owners.get(person)||'loose'
    const sid=r.agent+'/'+r.sid
    const price=quote(r,custom)
    add(global,r,sid,price)
    add(item(byPerson,person),r,sid,price)
    const key=r.day+'/'+r.agent
    if(!checks.has(key)) checks.set(key,{expected:0,members:new Map()})
    const check=checks.get(key)
    check.expected+=r.total
    check.members.set(person,(check.members.get(person)||0)+r.total)
    if(scope!=='all'&&scope!==person&&scope!==folder) continue
    const id=rateId(r),line=JSON.stringify([id,price.source,price.long])
    const builtInDsh=r.agent==='DeepSeek'&&price.key
    if(!pricing.has(line))pricing.set(line,{id,agent:r.agent,provider:r.provider,model:r.model,
      saved:custom.has(id)&&!builtInDsh&&price.source!=='OpenCode · 消息 cost',
      editable:!builtInDsh&&(custom.has(id)||canFill(r)&&!r.priceConflict)&&price.source!=='OpenCode · 消息 cost',
      ...price,nano:0n,unpriced:0,total:0,n:0})
    const summary=pricing.get(line)
    summary.nano+=BigInt(price.nano);summary.unpriced+=price.unpriced;summary.total+=r.total;summary.n++
    if(selected.n>=offset&&detail.length<30){
      const {at,agent,model,total,input,output,reason,cache,write,key}=r
      detail.push({at,agent,model,total,input,output,reason,cache,write,key:typeof key==='string'?key:undefined,owner:person,price})
    }
    add(selected,r,sid,price)
    add(item(people,person),r,sid,price)
    add(item(agents,r.agent),r,sid,price)
    add(item(models,r.model),r,sid,price)
    const day=item(days,r.day)
    add(day,r,sid,price)
    // r.hour is a Claude cache-write quantity. Use the deduplicated instant.
    // Fall-back repeats merge into one slot. Spring-forward gaps stay zero.
    // Keep day and hour in the same zone even while a new scan is pending.
    const hour=r.localHour??new Date(r.at).getHours()
    day.periods??=[0,0,0,0]
    day.periods[Math.floor(hour/6)]+=r.total
    hours[hour]+=r.total
    if(!matrix.has(person)) matrix.set(person,new Map())
    add(item(matrix.get(person),r.agent),r,sid,price)
  }
  const sum=arr=>Array.from(arr).reduce((n,a)=>n+a,0)
  // A second path through the raw folder lists, independent of the selection predicate.
  const partition=new Map([['loose',[]]])
  const assigned=new Set()
  for(const f of state.folders) {
    const keys=[...new Set(f.keys)].filter(k=>!duplicates.has(k)&&!pending.has(k))
    partition.set(f.id,keys)
    for(const k of keys) assigned.add(k)
  }
  for(const k of byPerson.keys()) if(!assigned.has(k)) partition.get('loose').push(k)
  for(const [id,keys] of partition) {
    const target=folders.get(id)
    for(const k of keys) {
      const b=byPerson.get(k)
      if(!b) continue
      for(const field of ['total','input','output','cache','reason','unknownReason','n','nano','unpriced']) target[field]+=b[field]
      for(const sid of b.sids) target.sids.add(sid)
    }
  }
  const audit=[]
  for(const [k,c] of checks) {
    const totals=[...partition.values()].map(keys=>sum(keys.map(m=>c.members.get(m)||0)))
    if(sum(totals)!==c.expected) throw Error('逐日对账失败 '+k)
    audit.push([k,c.expected,totals[0],sum(totals.slice(1))])
  }
  const parts=rank(folders)
  const target=scope==='all'?global:folders.get(scope)||byPerson.get(scope)||bucket(scope)
  const money=map=>Array.from(map.values()).reduce((sum,b)=>sum+b.nano,0n)
  const invalid=money(folders)!==global.nano||target.nano!==selected.nano||
    [agents,models,people,days,pricing].some(map=>money(map)!==selected.nano)||
    ['total','input','output','cache','reason','unknownReason','n','unpriced'].some(field=>
    !Number.isSafeInteger(global[field])||global[field]!==sum(parts.map(b=>b[field]))||
    target[field]!==selected[field]||
    [agents,models,people,days].some(m=>sum([...m.values()].map(b=>b[field]))!==selected[field]))
  const periods=[0,0,0,0]
  for(const day of days.values()){
    if(sum(day.periods)!==day.total)throw Error('逐日对账失败 '+day.key)
    day.periods.forEach((n,i)=>{periods[i]+=n})
  }
  if(invalid||sum(hours)!==selected.total||periods.some((n,i)=>n!==sum(hours.slice(i*6,i*6+6)))||
     target.sids.size!==selected.sids.size||
     selected.input+selected.output!==selected.total||selected.reason>selected.output||selected.cache>selected.input)
    throw Error('对账失败，已停止展示')
  return {priceRev:prices.rev,pricing:Array.from(pricing.values(),b=>({...b,nano:wireNano(b.nano)})).sort((a,b)=>b.total-a.total),
    state,scope,duplicates:[...duplicates],start,tracking,paused,dshUnassigned,unknownTime,from,requestedFrom,to,parts,checks:checks.size,audit,
    // byPerson includes all eligible owners before the folder/member selection.
    members:Array.from(members.values(),m=>m.type==='project'&&m.historical?{...m,hasUsage:byPerson.get(m.key)?.total>0}:m),
    pending:[...pending].map(([key,choices])=>({key,choices})),ambiguousScope:candidates(scope).length>1,
    total:pack(selected),global:pack(global),agents:rank(agents),models:rank(models),days:rank(days),hours,periods,
    people:rank(people).map(b=>({...b,agents:rank(matrix.get(b.key)||new Map())})),
    available:[...available].map(([agent,models])=>({agent,models:[...models]})),detail}
}
