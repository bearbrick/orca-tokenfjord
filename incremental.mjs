import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {setImmediate as pause} from 'node:timers/promises'
import {loadData,resolveIndex,sourcePath} from './identity.mjs'
import {discover,ledger,readStart,localDay} from './scan.mjs'
import {codex,claude,readLines} from './logs.mjs'
import {readDB,agy,openCode} from './sql.mjs'
import {dataRoot,hash,privateDir,pack,unpack,restoreCache,commit} from './cache.mjs'

import {dshDB,dshLog} from './dsh.mjs'
import {label,labels} from './labels.mjs'

const agents=['Codex','AGY','Claude','OpenCode','DeepSeek']
const dshFormat='dsh-settlements-v2'
const id=x=>x?hash(x):undefined
const mask={id,path:x=>id(sourcePath(x)),...labels}

// Only stored rate keys may contain an already-masked component. A literal
// "#..." in a source still goes through label(), so it cannot impersonate one.
export function storedRateId(id){
  let parts
  try{parts=JSON.parse(id)}catch{return id}
  if(!Array.isArray(parts)||parts.length!==3||!parts.every(s=>typeof s==='string'))return id
  const [agent,provider,model]=parts
  if(!agents.includes(agent)||!model||model==='模型未知')return id
  const canonical=(s,isProvider)=>/^#[\w-]{27}$/.test(s)?s:label(s,isProvider)
  return JSON.stringify([agent,canonical(provider,true),canonical(model,false)])
}

// Only retain parser output. Message IDs, file names, path and turn evidence
// have no plaintext representation on disk. No price or owner is materialized.
function collector(data,agent){
  const emit=(r,conflict=false)=>{
    const c=agent==='Codex'
    data.events.push([hash(r.key),c?r.sid:id(r.sid),c?r.cwd:mask.path(r.cwd),
      r.at,r.model,r.input,r.output,r.cache,r.reason,r.write,r.hour,
      r.priceConflict,r.totalOnly,r.pricedPart,r.cost,r.provider??'',
      r.parent,id(r.replayKey),r.stepTime,['AGY','DeepSeek'].includes(agent)&&Number.isSafeInteger(r.idx)?r.idx:0,
      conflict,...(agent==='DeepSeek'?[r.kind,r.slot]:[])])
  }
  emit.partial=emit
  emit.parent=(a,b)=>data.parents.push([a,b])
  return emit
}
function replay(data,agent,order,set,warn){
  for(const [s,p] of data.parents)set.emit.parent(s,p)
  for(const [kind,n] of Object.entries(data.notes))warn(kind,{agent},n)
  for(const [key,sid,cwd,at,model,input,output,cache,reason,write,hour,priceConflict,
      totalOnly,pricedPart,cost,provider,parent,replayKey,stepTime,idx,conflict,kind,slot] of data.events){
    const r={key,sid,cwd,at,agent,model,input,output,cache,reason,write,hour,
      priceConflict,totalOnly,pricedPart,cost,provider,parent,replayKey,stepTime,idx,
      total:input+output,file:order,kind,slot}
    set.emit.partial(r,conflict)
  }
}
function stamp(file){
  const s=fs.statSync(file,{bigint:true})
  if(!s.isFile()||s.size>BigInt(Number.MAX_SAFE_INTEGER))throw Error('source')
  return [Number(s.size),hash([s.dev,s.ino,s.birthtimeNs].join('.')),String(s.mtimeNs),String(s.ctimeNs)]
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
async function feed(file,n,digest){
  if(n<=0)return
  let read=0
  for await(const b of fs.createReadStream(file,{end:n-1,highWaterMark:512*1024})){
    digest.update(b)
    read+=b.length
  }
  if(read!==n)throw Error('short read')
}
async function databaseStamp(file,metrics){
  const base=stamp(file)
  // Windows can defer write times until the last open handle is closed.
  // Include SQLite's change counter and the WAL bytes, even on equal sizes.
  const digest=createHash('sha256')
  await feed(file,Math.min(100,base[0]),digest)
  metrics.headers++
  let wal
  try{wal=stamp(file+'-wal')}catch(e){if(e.code!=='ENOENT')throw e}
  if(wal){
    if(wal[0]&&!fs.existsSync(file+'-shm'))throw Error('missing WAL index')
    await feed(file+'-wal',wal[0],digest)
    metrics.walBytes+=wal[0]
  }
  return [...base,wal,digest.digest('base64url')]
}
const fresh=()=>({events:[],notes:{},parents:[]})
async function source({agent,file},old,DatabaseSync,metrics){
  const dsh=agent==='DeepSeek'
  const sql=agent==='AGY'||agent==='OpenCode'||dsh&&file.endsWith('.sqlite'),zst=/\.zstd?$/.test(file)
  const before=sql?await databaseStamp(file,metrics):stamp(file)
  const signature=dsh?[...before,dshFormat]:before
  if(old&&same(signature,old.stamp)){
    metrics.hits++
    if(zst)metrics.archiveHits++
    return old
  }
  let data=fresh(),offset=0,digest
  if(!sql&&!zst&&!dsh){
    digest=createHash('sha256')
    if(old&&before[1]===old.stamp[1]&&before[0]>old.stamp[0]){
      const prev=unpack(old.buf)
      // Validate every committed byte. Reconstruct the prefix
      // hash at the last newline without ever keeping a raw line in the cache.
      await feed(file,prev.offset,digest)
      metrics.proofBytes+=prev.offset
      if(digest.copy().digest('hex')===prev.prefix){
        offset=prev.offset
        data=prev
        data.events.length=prev.n
        data.parents.length=prev.edges
        data.notes=prev.history
        metrics.appended++
      }else digest=createHash('sha256')
    }
  }
  const emit=collector(data,agent)
  const warn=kind=>{data.notes[kind]=(data.notes[kind]??0)+1}
  if(sql){
    metrics.databases++
    readDB(DatabaseSync,file,db=>dsh?dshDB(db,emit,warn,mask):agent==='AGY'?agy(db,path.basename(file,'.db'),emit,warn,mask.model):openCode(db,emit,warn,mask))
    if(data.notes['steps 解码失败']||data.notes['gen_metadata 解码失败'])
      throw Object.assign(Error('usage decoding failed'),{code:'BAD_USAGE'})
    if(data.notes['缺表 steps']&&data.notes['缺表 gen_metadata'])throw Error('missing usage tables')
    if(!same(before,await databaseStamp(file,metrics)))throw Error('database changed')
  }else if(dsh){
    // Fork boundaries and retry replacement can invalidate an earlier prefix.
    metrics.logs++
    if(zst)metrics.archives++
    metrics.sourceBytes+=before[0]
    await dshLog(file,emit,warn,mask)
    if(!same(before,stamp(file)))throw Error('file changed')
  }else{
    metrics.logs++
    if(zst)metrics.archives++
    metrics.sourceBytes+=before[0]-offset
    const parse=agent==='Codex'?codex(emit,warn,data.state,mask):claude(emit,warn,mask.model)
    if(!before[0]&&zst)throw Error('empty archive')
    if(before[0]){
      const range={idx:data.idx,start:offset,end:before[0]-1,hash:digest,prefix:digest?.copy(),
        boundary:(pos,idx)=>{
          if(zst)return
          Object.assign(data,{idx,offset:pos,n:data.events.length,edges:data.parents.length,
            state:parse.save?.(),history:{...data.notes},prefix:range.prefix.digest('hex')})
        }}
      const end=await readLines(file,parse,warn,range)
      if(!zst&&end!==before[0])throw Error('short read')
      const committed=zst?data.notes:data.history
      if(committed['JSON 或字段异常']||committed['超长行未解析']||committed['JSON 行异常'])
        throw Object.assign(Error('incomplete log'),{code:'BAD_USAGE'})
    }else Object.assign(data,{idx:0,offset:0,n:0,edges:0,history:{},prefix:digest.digest('hex')})
    const after=stamp(file)
    if(!same(before,after)){
      if(zst||before[1]!==after[1]||after[0]<=before[0])throw Error('file changed')
      const h=createHash('sha256')
      await feed(file,before[0],h)
      metrics.proofBytes+=before[0]
      if(h.digest('hex')!==digest.digest('hex'))throw Error('prefix changed')
      metrics.growing++
    }
  }
  const buf=pack(data)
  return buf?{agent,stamp:signature,buf}:{agent,stamp:signature,data}
}

function materialize(blocks,index,start,at,issues){
  const stats=Object.fromEntries(agents.map(a=>[a,{files:0,failed:0}]))
  const warn=(kind,r={},n=1)=>{
    const key=(r.agent?r.agent+' · ':'')+kind
    issues.set(key,(issues.get(key)??0)+n)
  }
  const set=ledger(warn)
  let order=0
  for(const {agent,buf,data} of blocks.values()){
    stats[agent].files++
    replay(data??unpack(buf),agent,String(++order).padStart(10,'0'),set,warn)
  }
  const sessions=Object.fromEntries(agents.map(a=>[a,new Set()]))
  const unassigned=new Map(),rows=set.finish(index,sessions,unassigned)
  for(const agent of agents){
    const s=stats[agent],native=sessions[agent]
    if(!s.files)warn(agent+' 未发现数据文件')
    s.sessions=native.size
    s.unmatched=[...index.native.keys()].filter(k=>k.startsWith(agent+'/')&&!native.has(k.slice(agent.length+1))).length
  }
  stats.DeepSeek.failed=issues.get('DeepSeek · 读取失败')??0
  stats.DeepSeek.files+=stats.DeepSeek.failed
  const dshLimited=unassigned.size>0||[...issues.keys()].some(k=>k.startsWith('DeepSeek · '))
  return {rows,members:index.members,at,start,stats,dshLimited,dshUnassigned:[...unassigned.values()],issues:[...issues].map(([kind,n])=>({kind,n,examples:[]}))}
}

export async function incremental({home=os.homedir(),env=process.env,root=dataRoot(env,home),
  dir=privateDir(env,root),index:provided,host,progress=()=>{},warm,force=false,metrics={},resident,background=false}={}){
  if(!root)throw Error('invalid Orca data directory')
  Object.assign(metrics,{hits:0,logs:0,archives:0,archiveHits:0,appended:0,proofBytes:0,sourceBytes:0,
    headers:0,walBytes:0,databases:0,growing:0})
  const {DatabaseSync}=await import('node:sqlite')
  const issues=new Map(),note=kind=>{
    // Abort before comparing block sets: an unreadable directory is not an empty one.
    if(/无法读取|目录读取失败|目录不可达|目录不可读/.test(kind))throw Error('incomplete index')
    issues.set(kind,(issues.get(kind)??0)+1)
  }
  const at=Date.now()
  const data=provided?null:await loadData(DatabaseSync,root,host,note)
  let mapped
  const index=()=>mapped??=(provided??resolveIndex(data)).masked(hash)
  const start=readStart(root)
  // Keep one verified set of compressed blocks in this worker. Explicit
  // refreshes still read the disk envelope so they can repair a damaged cache.
  let prior,cached
  try{
    prior=background&&resident?.dir===dir&&resident?.prior||restoreCache(dir)
    // Don't publish an obsolete pre-merged snapshot even briefly. Other agents'
    // blocks can still be reused when the DeepSeek sources are re-read.
    if(warm&&prior&&![...prior.blocks.values()].some(b=>b.agent==='DeepSeek'&&b.stamp.at(-1)!==dshFormat))
      cached=materialize(prior.blocks,index(),start,prior.at,new Map(issues))
  }catch{prior=cached=undefined}
  if(cached){await warm(cached);await pause()}
  const files=discover(home,root,env,note),blocks=new Map()
  let i=0
  for(const f of files){
    progress({done:i,total:files.length,agent:f.agent})
    const key=hash(f.agent+'/'+f.file)
    const old=force?undefined:prior?.blocks.get(key)
    try{blocks.set(key,await source(f,old,DatabaseSync,metrics))}
    catch(e){
      if(f.agent!=='DeepSeek')throw e
      note('DeepSeek · 读取失败')
    }
    if(++i%16===0)await pause()
  }
  progress({done:i,total:i,agent:'核对归属'})
  await pause()
  const unchanged=!force&&prior&&metrics.hits===blocks.size&&prior.blocks.size===blocks.size&&
    [...blocks.keys()].join() === [...prior.blocks.keys()].join()
  // An owner, diagnostic or local day can change without a single log write.
  // Fingerprint only in memory, and never reuse across an explicit rebuild.
  const context=resident&&hash(JSON.stringify([data,start,[...issues],localDay(at),Intl.DateTimeFormat().resolvedOptions().timeZone]))
  if(unchanged&&background&&resident?.prior===prior&&resident.context===context&&resident.index===provided){
    return {...resident.snapshot,at}
  }
  const warmHit=cached&&unchanged&&![...issues.keys()].some(k=>k.startsWith('DeepSeek'))
  const snapshot=warmHit?{...cached,at}:materialize(blocks,index(),start,at,issues)
  if(metrics.growing)snapshot.growing=true
  if(snapshot.issues.some(i=>/接口不可用|清单截断/.test(i.kind)))snapshot.limited=true
  // Keep the last complete disk and resident indexes when a source cannot be read.
  if(snapshot.stats.DeepSeek.failed)return snapshot
  if(!unchanged)try{commit(dir,blocks,at)}catch{snapshot.volatile=true}
  if(resident){
    const prior=snapshot.volatile||snapshot.growing?null:{blocks,at}
    Object.assign(resident,{dir,prior,snapshot,context,index:provided})
  }
  return snapshot
}
