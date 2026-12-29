// DeepSeek Harness 0.3 session formats. Never read provider configuration,
// replay state or request estimates. Both stores use the same session sequence.
import {tokens,valid,sane,readLines} from './logs.mjs'
import {hash} from './cache.mjs'

const sessionId=s=>typeof s==='string'&&s.length>0&&s.length<=512
const slot=(sid,turn,step)=>valid(turn)&&valid(step)?hash(JSON.stringify([sid,turn,step])):null
const event=(sid,idx)=>({agent:'DeepSeek',sid,idx,key:JSON.stringify([sid,idx])})

// Only fold the merged ledger. A shorter mirror can still have the original
// settlement, and the retry boundary may be present in just one store.
export function settleDsh(ids){
  const last=new Map(),rows=[]
  for(const r of ids.values())if(r.agent==='DeepSeek')rows.push(r)
  rows.sort((a,b)=>a.idx-b.idx)
  for(const r of rows){
    if(r.kind==='compaction/summary')continue
    // Slots include the native session. A later replay can follow other steps.
    const prior=last.get(r.slot)
    if(r.kind==='llm/retry-started'){
      ids.delete(r.agent+'/'+r.key)
      last.delete(r.slot)
      continue
    }
    if(prior)ids.delete(prior.agent+'/'+prior.key)
    last.set(r.slot,r)
  }
}

function call(sid,seq,time,u,source,mask,warn){
  if(!valid(time)||!sane(time))return void warn('无请求时间',seq)
  if(!u)return void warn('无结算用量',seq)
  const {inputTokens:plain,outputTokens:out,reasoningTokens:reason,
    cacheReadTokens:read,cacheWriteTokens:write,totalTokens:total}=u
  const sum=plain+out+(read??0)+(write??0)
  if(![plain,out,sum].every(valid)||![reason,read,write,total].every(x=>x===undefined||valid(x))||
     reason>out||!valid(total??sum)||!(total??sum)||total<sum||
     (read!==undefined&&write!==undefined?total!==undefined&&total!==sum:total===undefined))
    return void warn('结算分项不完整或冲突',seq)
  const input=(total??sum)-out,cache=input-plain
  // A total sometimes proves combined cache use but not its split.
  const writes=write??(read!==undefined?cache-read:cache?null:0)
  if(writes===null)warn('缓存读写未拆分',seq)
  return {...tokens(input,out,cache,reason??null),write:writes,priceConflict:writes===null,
    ...event(sid,seq),at:time,
    provider:mask.provider(source?.provider),model:mask.model(source?.model)}
}

export async function dshLog(file,emit,warn,mask){
  let sid,seeded,cut=false,next=0,invalid=false
  const rows=[]
  function parse(line,index){
    if(invalid)return
    const e=JSON.parse(line)
    if(index===1){
      if(e.type!=='session'||e.version!==4||!sessionId(e.id)||typeof e.isSeeded!=='boolean')invalid=true
      else {sid=e.id;seeded=e.isSeeded}
      return
    }
    if(!sid||e.seq!==next++||typeof e.type!=='string'){invalid=true;return}
    const d=e.data
    if(e.type==='session/end-seed'&&d?.inherited===true){
      // Only the final inherited marker is authoritative, including nested forks.
      rows.length=0
      cut=true
      return
    }
    if(seeded&&!cut)return
    if(e.type==='compaction/summary'){
      const row=call(sid,e.seq,e.time,d?.usage,d,mask,warn)
      if(row)rows.push({...row,kind:e.type,slot:null})
      return
    }
    if(!['assistant/message','assistant/attempt','llm/retry-started'].includes(e.type))return
    const stepId=slot(sid,d?.turn,d?.step)
    if(!stepId)return warn('结算缺少轮次',e.seq)
    if(e.type==='llm/retry-started'){
      rows.push({...event(sid,e.seq),kind:e.type,slot:stepId})
      return
    }
    const message=e.type==='assistant/message',source=message&&d.message?.source
    const sample=message&&d.usage!==undefined?d.usage:Array.isArray(d.stream)?
      d.stream.findLast(x=>x?.type==='chunk'&&x.chunk?.type==='usage')?.chunk.usage:undefined
    const row=call(sid,e.seq,e.time,sample,source?.kind==='model'?source:null,mask,warn)
    if(row)rows.push({...row,kind:e.type,slot:stepId})
  }
  await readLines(file,parse,()=>{invalid=true})
  if(!sid||invalid||seeded!==cut)return warn('会话格式或继承边界异常')
  for(const r of rows)emit(r)
}

export function dshDB(db,emit,warn,mask){
  if(db.prepare('PRAGMA application_id').get().application_id!==0x44535043||
    ![2,3].includes(db.prepare('PRAGMA user_version').get().user_version)||
    !db.prepare("SELECT 1 FROM derivations WHERE name='llm_calls' AND version=1 AND cursor IS NULL").get())
    return warn('计量表版本未知或未同步')
  // Only project two integers from inline retry metadata. Never select event
  // bodies. Missing or archived retry metadata cannot prove a second charge.
  const retry=db.prepare('PRAGMA table_info(events)').all().some(c=>c.name==='data')?
    `CASE WHEN e.type='llm/retry-started' THEN
       CASE WHEN typeof(e.data)='text' AND json_valid(e.data) THEN
         CASE WHEN json_type(e.data,'$.turn')='integer' AND json_type(e.data,'$.step')='integer'
              THEN json_extract(e.data,'$.turn','$.step') END END END`:'NULL'
  const sql=`SELECT s.session_id sid,e.seq,e.time,e.type,c.time settled,c.provider,c.model,
    c.turn,c.step,${retry} retry,
    c.input_tokens,c.output_tokens,c.cache_read_tokens,c.cache_write_tokens,c.reasoning_tokens
    FROM sessions s JOIN segment_paths p ON p.segment_id=s.head_segment_id
    JOIN events e ON e.segment_id=p.member_id AND e.seq>=s.inherited_count AND e.seq<p.end_seq
    LEFT JOIN llm_calls c ON c.segment_id=e.segment_id AND c.seq=e.seq
    WHERE e.type IN ('assistant/message','assistant/attempt','compaction/summary','llm/retry-started')`
  for(const r of db.prepare(sql).iterate()){
    if(!sessionId(r.sid)||!valid(r.seq)){warn('缺少可靠的派生计量');continue}
    if(r.type==='llm/retry-started'){
      const [turn,step]=r.retry?JSON.parse(r.retry):[]
      const stepId=slot(r.sid,turn,step)
      if(stepId)emit({...event(r.sid,r.seq),kind:r.type,slot:stepId})
      else warn('结算缺少轮次',r.seq)
      continue
    }
    if(r.time!==r.settled||r.type==='assistant/attempt'){
      warn('缺少可靠的派生计量')
      continue
    }
    const stepId=r.type==='compaction/summary'?null:slot(r.sid,r.turn,r.step)
    if(!stepId&&r.type!=='compaction/summary'){warn('结算缺少轮次',r.seq);continue}
    const row=call(r.sid,r.seq,r.time,{inputTokens:r.input_tokens,outputTokens:r.output_tokens,
      cacheReadTokens:r.cache_read_tokens??undefined,cacheWriteTokens:r.cache_write_tokens??undefined,
      reasoningTokens:r.reasoning_tokens??undefined},r,mask,warn)
    if(row)emit({...row,kind:r.type,slot:stepId})
  }
}
