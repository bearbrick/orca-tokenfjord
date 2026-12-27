// DeepSeek Harness 0.3 session formats. Never read provider configuration,
// replay state or request estimates. Both stores use the same session sequence.
import {tokens,valid,sane,readLines} from './logs.mjs'

const sessionId=s=>typeof s==='string'&&s.length>0&&s.length<=512
function call(sid,seq,time,u,source,mask,warn){
  if(!valid(time)||!sane(time))return warn('无请求时间',seq)
  if(!u)return warn('无结算用量',seq)
  const {inputTokens:plain,outputTokens:out,reasoningTokens:reason,
    cacheReadTokens:read,cacheWriteTokens:write,totalTokens:total}=u
  const sum=plain+out+(read??0)+(write??0)
  if(![plain,out,sum].every(valid)||![reason,read,write,total].every(x=>x===undefined||valid(x))||
     reason>out||!valid(total??sum)||!(total??sum)||total<sum||
     (read!==undefined&&write!==undefined?total!==undefined&&total!==sum:total===undefined))
    return warn('结算分项不完整或冲突',seq)
  const input=(total??sum)-out,cache=input-plain
  // A total sometimes proves combined cache use but not its split.
  const writes=write??(read!==undefined?cache-read:cache?null:0)
  if(writes===null)warn('缓存读写未拆分',seq)
  return {...tokens(input,out,cache,reason??null),write:writes,priceConflict:writes===null,
    agent:'DeepSeek',sid,idx:seq,key:JSON.stringify([sid,seq]),at:time,
    provider:mask.provider(source?.provider),model:mask.model(source?.model)}
}

export async function dshLog(file,emit,warn,mask){
  let sid,seeded,cut=false,next=0,invalid=false,last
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
      last=undefined
      cut=true
      return
    }
    if(seeded&&!cut)return
    if(e.type==='compaction/summary'){
      const row=call(sid,e.seq,e.time,d?.usage,d,mask,warn)
      if(row)rows.push(row)
      return
    }
    if(e.type==='llm/retry-started'){
      if(last&&last.turn===d?.turn&&last.step===d.step)last=undefined
      return
    }
    if(e.type!=='assistant/message'&&e.type!=='assistant/attempt')return
    if(!valid(d?.turn)||!valid(d.step))return warn('结算缺少轮次',e.seq)
    const message=e.type==='assistant/message',source=message&&d.message?.source
    const sample=message&&d.usage!==undefined?d.usage:Array.isArray(d.stream)?
      d.stream.findLast(x=>x?.type==='chunk'&&x.chunk?.type==='usage')?.chunk.usage:undefined
    const row=call(sid,e.seq,e.time,sample,source?.kind==='model'?source:null,mask,warn)
    if(!row)return
    // The token meter replaces the last settlement on this step unless a retry started.
    if(last&&last.turn===d.turn&&last.step===d.step)rows[last.index]=row
    else {last={turn:d.turn,step:d.step,index:rows.length};rows.push(row)}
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
  // Do not select event data, even for archived segments. An inherited prefix
  // belongs to its original session. Some attempts have no derived usage.
  const sql=`SELECT s.session_id sid,e.seq,e.time,e.type,c.time settled,c.provider,c.model,
    c.input_tokens,c.output_tokens,c.cache_read_tokens,c.cache_write_tokens,c.reasoning_tokens
    FROM sessions s JOIN segment_paths p ON p.segment_id=s.head_segment_id
    JOIN events e ON e.segment_id=p.member_id AND e.seq>=s.inherited_count AND e.seq<p.end_seq
    LEFT JOIN llm_calls c ON c.segment_id=e.segment_id AND c.seq=e.seq
    WHERE e.type IN ('assistant/message','assistant/attempt','compaction/summary')`
  for(const r of db.prepare(sql).iterate()){
    if(!sessionId(r.sid)||!valid(r.seq)||r.time!==r.settled||r.type==='assistant/attempt'){
      warn('缺少可靠的派生计量')
      continue
    }
    const row=call(r.sid,r.seq,r.time,{inputTokens:r.input_tokens,outputTokens:r.output_tokens,
      cacheReadTokens:r.cache_read_tokens??undefined,cacheWriteTokens:r.cache_write_tokens??undefined,
      reasoningTokens:r.reasoning_tokens??undefined},r,mask,warn)
    if(row)emit(row)
  }
}
