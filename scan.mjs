import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {setImmediate as pause} from 'node:timers/promises'
import {labels} from './labels.mjs'
import {dshDB,dshLog,settleDsh} from './dsh.mjs'
import {dataRoot} from './cache.mjs'
import {recordCost} from './pricing.mjs'
import {loadIndex} from './identity.mjs'
import {codex,claude,readLines,sane} from './logs.mjs'
import {readDB,agy,openCode,sameCounts,mergeAGY} from './sql.mjs'

export function discover(home,root,env,warn) {
  const seen=new Set(),files=[]
  function list(dir,dsh=false) {
    try {return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))}
    catch(e){ if(e.code!=='ENOENT') warn(dsh?'DeepSeek · 目录不可读':'目录读取失败'); return [] }
  }
  function visit(agent,dir,re,recursive=true) {
    try {
      dir=fs.realpathSync(dir)
      if(seen.has(dir)) return
      seen.add(dir)
    } catch(e){ if(e.code!=='ENOENT') warn(agent+' 目录不可达');return }
    for(const f of list(dir)){
      const file=path.join(dir,f.name)
      if(recursive&&f.isDirectory()) visit(agent,file,re)
      if(f.isFile()&&re.test(f.name)) files.push({agent,file})
      if(f.isSymbolicLink()) warn(agent+' 跳过子链接')
    }
  }
  const absolute=value=>path.isAbsolute(value||'')?value:undefined
  const slots=dir=>list(path.join(root,dir)).filter(x=>x.isDirectory()).map(x=>path.join(root,dir,x.name))
  for(const p of [path.join(home,'.codex'), absolute(env.CODEX_HOME),path.join(root,'codex-runtime-home/home'),
    ...slots('codex-accounts').map(d=>path.join(d,'home'))].filter(Boolean))
    for(const folder of ['sessions','archived_sessions']) visit('Codex',path.join(p,folder),/\.jsonl(?:\.zst)?$/)
  for(const p of [path.join(home,'.gemini/antigravity-cli'),...slots('agy-sessions')])
    visit('AGY',path.join(p,'conversations'),/^[\da-f-]{36}\.db$/i,false)
  for(const p of [path.join(home,'.claude'),absolute(env.CLAUDE_CONFIG_DIR)].filter(Boolean))
    visit('Claude',path.join(p,'projects'),/\.jsonl$/)
  const dsh=path.join(absolute(env.DSH_HOME)||path.join(home,'.dsh'),'sessions')
  for(const project of list(dsh,true)){
    if(!project.isDirectory())continue
    const dir=path.join(dsh,project.name)
    if(project.name==='.segments'){
      if(list(dir,true).some(f=>f.isFile()&&f.name==='sessions.sqlite'))
        files.push({agent:'DeepSeek',file:path.join(dir,'sessions.sqlite')})
      continue
    }
    for(const session of list(dir,true))if(session.isDirectory()){
      const base=path.join(dir,session.name)
      const logs=list(base,true).filter(f=>f.isFile()&&/^session(?:\.v[0-9]+)?\.jsonl(?:\.zstd?)?$/.test(f.name))
      // An unversioned file name must still pass the strict v4 header,
      // contiguous sequence and fork checks in dshLog.
      const supported=logs.filter(f=>/^session(?:\.v4)?\.jsonl/.test(f.name))
      if(logs.length&&(!supported.length||logs.some(f=>Number(f.name.split('.')[1].slice(1))>4))){
        warn('DeepSeek · 不支持的会话版本')
        continue
      }
      for(const f of supported)files.push({agent:'DeepSeek',file:path.join(base,f.name)})
    }
  }
  const odir=path.join(absolute(env.XDG_DATA_HOME)||path.join(home,'.local/share'),'opencode')
  visit('OpenCode',odir,/^opencode.*\.db$/i,false)
  for(const slot of slots('managed-data-accounts/opencode'))
    visit('OpenCode',path.join(slot,'data/opencode'),/^opencode.*\.db$/i,false)
  if(env.OPENCODE_DB && env.OPENCODE_DB!==':memory:') {
    const file=path.resolve(odir,env.OPENCODE_DB)
    if(!files.some(x=>x.file===file)) files.push({agent:'OpenCode',file})
  }
  return files
}
export function localDay(at) {
  const d=new Date(at)
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
export function firstDay(firstEventAt) {
  if(!Number.isSafeInteger(firstEventAt)||firstEventAt<Date.UTC(2020,0)||firstEventAt>Date.now()) return null
  const d=new Date(firstEventAt)
  d.setHours(0,0,0,0)
  return {at:d.getTime(),day:localDay(d)}
}
export function readStart(root) {
  try {
    const file=path.join(root,'orca-stats.json')
    if(fs.statSync(file).size>4*1024**2) return null
    return firstDay(JSON.parse(fs.readFileSync(file,'utf8')).aggregates?.firstEventAt)
  } catch {return null}
}
// Never change which token row wins. Price evidence is merged independently.
function mergedPrice(a,b,keep){
  if(a.priceConflict||b.priceConflict||a.write!==b.write||a.provider!==b.provider)
    return {...keep,priceConflict:true}
  if(keep.agent==='OpenCode'){
    const left=recordCost(a.cost),right=recordCost(b.cost)
    if(left!==null&&right!==null&&left!==right)return {...keep,priceConflict:true}
    return {...keep,cost:left??right}
  }
  if(keep.agent==='Claude'){
    if(a.hour!=null&&b.hour!=null&&a.hour!==b.hour)return {...keep,priceConflict:true}
    return {...keep,hour:a.hour??b.hour??null}
  }
  if(keep.agent==='Codex'&&(a.totalOnly!==b.totalOnly||
      !!a.pricedPart!==!!b.pricedPart||a.pricedPart&&!sameCounts(a.pricedPart,b.pricedPart)))
    return {...keep,priceConflict:true}
  return keep
}

export function ledger(warn) {
  const ids=new Map(),parents=new Map(),blocked=new Set()
  function block(r,kind){
    const id=r.agent+'/'+r.key
    ids.delete(id);blocked.add(id);warn(kind,r)
  }
  function link(sid,parent){
    if(parents.has(sid)&&parents.get(sid)!==parent) parents.set(sid,null)
    else parents.set(sid,parent)
  }
  function emit(r) {
    const id=r.agent+'/'+r.key, old=ids.get(id)
    if(r.agent==='Codex'&&r.parent) link(r.sid,r.parent)
    if(blocked.has(id)) return
    if(r.agent==='AGY'){
      const merged=mergeAGY(old,r)
      if(!merged) return block(r,'响应计数、会话或模型冲突')
      if(old) warn('重复响应折叠',r)
      ids.set(id,merged)
      return
    }
    if(old&&r.agent==='DeepSeek'){
      if(r.kind!==old.kind||r.slot!==old.slot)return block(r,'结算冲突，隔离')
      if(r.kind==='llm/retry-started')return
      if(r.at!==old.at||r.write!==old.write||r.provider!==old.provider)return block(r,'结算冲突，隔离')
    }
    if(old) {
      if(sameCounts(old,r)&&old.model===r.model&&old.sid===r.sid) {
        if(old.at!==r.at) warn('重复事件时间差异，保留最早',r)
        const keep=r.at<old.at?r:old
        ids.set(id,mergedPrice(old,r,keep))
      } else if(r.agent==='Claude' && old.sid===r.sid && old.model===r.model &&
        old.input===r.input && old.cache===r.cache) {
        ids.set(id,mergedPrice(old,r,r.output>old.output?r:old))
        warn('Claude 流式更新合并',r)
      } else {
        block(r,'同键冲突，隔离')
      }
      return
    }
    ids.set(id,r)
  }
  // Missing time can be supplied by another database. A genuine conflict is permanent.
  emit.partial=(r,conflict)=>conflict?block(r,'响应计数或模型冲突'):emit(r)
  emit.parent=link
  function finish(index,seenSessions,unassigned=new Map()) {
    settleDsh(ids)
    // Resolve only after every edge is known. Reading a grandchild first cannot
    // erase the intervening parent or transfer its replay to the wrong session.
    const turns=new Map()
    for(const r of ids.values()){
      if(r.agent==='AGY'&&!sane(r.at)) {block(r,'无请求时间');continue}
      if(!r.replayKey) continue
      const prior=turns.get(r.replayKey)
      if(!prior)turns.set(r.replayKey,r)
      else if(Array.isArray(prior))prior.push(r)
      else turns.set(r.replayKey,[prior,r])
    }
    for(const group of turns.values()){
      if(!Array.isArray(group)) continue
      const sessions=new Set(group.map(r=>r.sid))
      if(sessions.size===1) continue
      const roots=new Set()
      for(const sid of sessions){
        const seen=new Set()
        let root=sid
        for(let p=sid;parents.has(p);){
          if(seen.has(p)||!parents.get(p)){root=null;break}
          seen.add(p)
          p=parents.get(p)
          if(sessions.has(p)) root=p
        }
        roots.add(root)
      }
      if(roots.size!==1||roots.has(null)){
        for(const r of group) block(r,'跨会话轮次冲突，隔离')
      } else for(const r of group) if(!roots.has(r.sid)){
        ids.delete(r.agent+'/'+r.key)
        warn('父子重放折叠',r)
      }
    }
    if(seenSessions){
      // Project into small, stable records. All evidence must participate in
      // deduplication, but identifiers/paths are no longer needed for queries.
      turns.clear()
      const rows=[]
      for(const r of ids.values()){
        seenSessions[r.agent].add(r.sid)
        const {owner,wt}=index.resolve(r)
        if(!owner){
          if(r.agent==='DeepSeek'){
            // Diagnostics only. Retain day totals, never identifiers or prices.
            const day=localDay(r.at),bin=unassigned.get(day)??{day,n:0,total:0}
            bin.n++
            bin.total+=r.total
            unassigned.set(day,bin)
          }
          continue
        }
        const {key,agent,sid,at,model,provider,total,input,output,cache,reason,
          write,hour,priceConflict,totalOnly,pricedPart,cost}=r
        rows.push({key,agent,sid,at,day:localDay(at),localHour:new Date(at).getHours(),owner,wt,model,provider,total,
          input,output,cache,reason,write,hour,priceConflict,totalOnly,pricedPart,cost})
      }
      ids.clear()
      return rows.sort((a,b)=>b.at-a.at)
    }
    const rows=Array.from(ids.values())
    for(const r of rows) {
      Object.assign(r,index.resolve(r))
      r.day=localDay(r.at)
      r.localHour=new Date(r.at).getHours()
      delete r.cwd
    }
    return rows.sort((a,b)=>b.at-a.at)
  }
  return {emit,finish}
}

export async function scan({home=os.homedir(),env=process.env,root=dataRoot(env,home),host,progress=()=>{},index:provided,observe}={}) {
  if(!root)throw Error('invalid Orca data directory')
  const issues=new Map(),sources=[],stats={}
  function warn(kind,r={}) {
    const key=(r.agent?r.agent+' · ':'')+kind
    if(!issues.has(key)) issues.set(key,{kind:key,n:0,examples:[]})
    const item=issues.get(key)
    item.n++
    if(item.examples.length<3&&r.file) item.examples.push(path.basename(r.file)+' #'+(r.idx??'—'))
  }
  let DatabaseSync
  try {({DatabaseSync}=await import('node:sqlite'))} catch {warn('此版本 Node 不支持 SQLite')}
  const index=provided??await loadIndex(DatabaseSync,root,host,warn)
  const files=discover(home,root,env,warn),set=ledger(warn)
  for(const agent of ['Codex','AGY','Claude','OpenCode','DeepSeek']){
    stats[agent]={files:files.filter(x=>x.agent===agent).length,failed:0}
    if(!stats[agent].files) warn(agent+' 未发现数据文件')
  }
  for(const [i,{agent,file}] of files.entries()) {
    const info={agent,file,n:0}
    sources.push(info)
    progress({done:i,total:files.length,agent})
    const emit=r=>{
      r.file=file
      if(r.kind!=='llm/retry-started'){info.n++;observe?.(r)}
      set.emit(r)
    }
    emit.partial=(r,conflict)=>set.emit.partial({...r,file},conflict)
    emit.parent=set.emit.parent
    const report=(kind,idx)=>warn(kind,{agent,file,idx})
    try {
      info.bytes=fs.statSync(file).size
      if(agent==='Codex'||agent==='Claude') await readLines(file,(agent==='Codex'?codex:claude)(emit,report),report)
      else if(agent==='DeepSeek'){
        if(file.endsWith('.sqlite'))readDB(DatabaseSync,file,db=>dshDB(db,emit,report,labels))
        else await dshLog(file,emit,report,labels)
      }
      else readDB(DatabaseSync,file,db=>agent==='AGY'?agy(db,path.basename(file,'.db'),emit,report):openCode(db,emit,report))
    } catch(e) {
      stats[agent].failed++
      info.failed=true
      report('读取失败 '+(e.code||e.name))
    }
    if(i%3===0) await pause()
  }
  const rows=set.finish(index)
  for(const [agent,s] of Object.entries(stats)) {
    const native=new Set(rows.filter(r=>r.agent===agent).map(r=>r.sid))
    s.sessions=native.size
    s.unmatched=[...index.native.keys()].filter(k=>k.startsWith(agent+'/')&&!native.has(k.slice(agent.length+1))).length
  }
  return {rows,members:index.members,issues:[...issues.values()],stats,sources,start:readStart(root),at:Date.now()}
}
