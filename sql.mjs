import fs from 'node:fs'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {fields as F,str,time} from './wire.mjs'
import {recordCost} from './pricing.mjs'
import {tokens,valid,sane,modelName} from './logs.mjs'

// Do not create SQLite companions for offline databases. Use a read transaction for live WAL.
export function readDB(DatabaseSync,file,fn) {
  const wal=fs.existsSync(file+'-wal')
  if(wal && !fs.existsSync(file+'-shm') && fs.statSync(file+'-wal').size) throw Error('WAL')
  const path=wal&&fs.existsSync(file+'-shm') ? file : pathToFileURL(file).href+'?immutable=1'
  const db=new DatabaseSync(path,{readOnly:true})
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1200; BEGIN')
    return fn(db)
  } finally { db.close() }
}
function usage(u) {
  const [input,output,write,read,reason,answer]=[2,3,4,5,9,10].map(k=>u.get(k)??0)
  if(![input,output,write,read,reason,answer].every(valid)||reason+answer!==output) return
  if(!input&&!output&&!read&&!write) return
  const key=str(u.get(11))
  if(!key||key.length>256) return
  return {...tokens(input+write+read,output,read+write,reason),write,key}
}
export const sameCounts=(a,b)=>['input','output','cache','reason'].every(k=>a[k]===b[k])

// Used for duplicate table rows as well as mirrored session databases. A missing
// field is not a disagreement. Keep the time source and the model source auditable.
export function mergeAGY(a,b) {
  if(!a) return b
  const known=r=>r.model&&r.model!=='模型未知'
  if(a.sid!==b.sid||!sameCounts(a,b)||known(a)&&known(b)&&a.model!==b.model) return null
  const quality=r=>!sane(r.at)?2:r.stepTime?0:1
  const order=(a,b)=>quality(a)-quality(b)||(sane(a.at)?a.at-b.at:0)||
    String(a.file||'').localeCompare(String(b.file||''))||a.idx-b.idx
  const [timeRow,other]=order(a,b)<=0?[a,b]:[b,a]
  const source=known(timeRow)?timeRow:known(other)?other:null
  const kept=a.priceConflict||b.priceConflict||a.write!==b.write?{...timeRow,priceConflict:true}:timeRow
  if(!source) return kept
  return {...kept,model:source.model,modelIdx:source.modelIdx??source.genIdx??source.idx,
    modelFile:source.modelFile??source.file}
}

export function agy(db,sid,emit,warn,modelLabel=modelName) {
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name))
  let cwd
  try{
    const blob=db.prepare("select data from trajectory_metadata_blob where id='main' and length(data)<=4194304").get()?.data
    const uri=str(F(F(blob).get(1)).get(1))
    if(uri.startsWith('file:///')) cwd=fileURLToPath(uri)
  } catch { warn('工作目录元数据异常') }
  const gens=new Map(),steps=new Map(),bad=new Set()
  function collect(table,col,parse) {
    if(!tables.has(table)) return warn('缺表 '+table)
    for(const row of db.prepare(`select idx,case when length(${col})<=4194304 then ${col} end b from ${table} order by idx`).iterate()){
      if(!row.b) {warn(table+' 空或超长元数据',row.idx);continue}
      try {
        if(!(row.b instanceof Uint8Array))throw Error('invalid metadata')
        parse(F(row.b),row.idx)
      } catch {warn(table+' 解码失败',row.idx)}
    }
  }
  function add(map,row) {
    const old=map.get(row.key),combined=mergeAGY(old,row)
    if(!combined) bad.add(row.key)
    else {
      if(old) warn('重复响应折叠',row.idx)
      map.set(row.key,combined)
    }
  }
  collect('gen_metadata','data',(g,idx)=>{
    const model=F(g.get(1))
    if(!model.has(4)) return
    const row=usage(F(model.get(4)))
    if(!row) return warn('gen 响应或计数不足',idx)
    add(gens,{...row,idx,at:time(F(model.get(9)).get(4)),model:modelLabel(str(model.get(19)))})
  })
  collect('steps','metadata',(m,idx)=>{
    if(!m.has(9)) return
    const row=usage(F(m.get(9)))
    if(!row) return warn('step 响应或计数不足',idx)
    add(steps,{...row,idx,at:time(m.get(1))})
  })
  for(const key of new Set([...steps.keys(),...gens.keys()])) {
    const step=steps.get(key),gen=gens.get(key)
    if(bad.has(key)||step&&gen&&!sameCounts(step,gen)) {
      if(emit.partial) emit.partial({agent:'AGY',key,sid,idx:(step||gen).idx},true)
      else warn('响应计数或模型冲突',(step||gen).idx)
      continue
    }
    const at=sane(step?.at)?step.at:gen?.at
    const source=step?gen?'steps + gen_metadata':'仅 steps':'仅 gen_metadata'
    if(!step||!gen) warn(source,(step||gen).idx)
    const result={...step||gen,at,agent:'AGY',sid,cwd,model:gen?.model??'模型未知',
      priceConflict:!!(step?.priceConflict||gen?.priceConflict||step&&gen&&step.write!==gen.write),
      stepTime:sane(step?.at),genIdx:gen?.idx,modelIdx:gen?.modelIdx??gen?.idx,source}
    if(sane(at)) emit(result)
    else if(emit.partial) emit.partial(result,false)
    else warn('无请求时间',result.idx)
  }
}

export function openCode(db,emit,warn,mask) {
  const v2=db.prepare("select 1 from sqlite_master where type='table' and name='session_message'").get()
  const provider=v2?'$.model.provider':'$.provider'
  const sql=`select m.id, m.session_id sid, m.time_created at, s.directory cwd,
    json_extract(m.data,'$.tokens') t,json_extract(m.data,'$.${v2?'model.id':'modelID'}') model,
    case when json_type(m.data,'$.cost') in ('integer','real') then cast(json_extract(m.data,'$.cost') as real) end cost,
    case when json_type(m.data,'${provider}ID')='text' then json_extract(m.data,'${provider}ID')
      when json_type(m.data,'${provider}Id')='text' then json_extract(m.data,'${provider}Id') end provider,
    ${v2?'s.fork_session_id':'null'} fork, s.time_created born
    from ${v2?'session_message':'message'} m left join ${v2?'session_v2':'session'} s on m.session_id=s.id
    where ${v2?"m.type":"json_extract(m.data,'$.role')"}='assistant'`
  for(const r of db.prepare(sql).iterate()) {
    if(r.fork && r.at<r.born) {warn('原生分叉历史已隔离',r.id);continue}
    const t=JSON.parse(r.t||'{}')||{}
    const a=[t.input,t.output,t.reasoning??0,t.cache?.read??0,t.cache?.write??0]
    if(!sane(r.at)) {warn('无请求时间',r.id);continue}
    if(!r.id||!r.sid||!a.every(valid)||!a.some(Boolean)) {warn('空消息或字段缺失',r.id);continue}
    const [plain,out,reason,read,write]=a
    let output=out+reason
    if(t.total!=null && t.total!==plain+read+write+output) {
      if(t.total===plain+read+write+out && out>=reason) output=out
      else {warn('分项合计异常',r.id);continue}
    }
    emit({...tokens(plain+read+write,output,read+write,reason),sid:r.sid,cwd:r.cwd,
      write,cost:recordCost(r.cost),
      provider:mask?mask.provider(r.provider):typeof r.provider==='string'&&/^[\w.-]{1,100}$/.test(r.provider)?r.provider:'',
      key:r.id,idx:r.id,at:r.at,agent:'OpenCode',model:(mask?.model??modelName)(r.model),source:v2?'session_message':'message'})
  }
}
