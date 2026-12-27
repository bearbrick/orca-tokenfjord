import {isUtf8} from 'node:buffer'
import {createReadStream} from 'node:fs'
import zlib from 'node:zlib'
import {compose} from 'node:stream'

export const valid = n => Number.isSafeInteger(n) && n >= 0
export const sane = t => Number.isFinite(t) && t >= Date.UTC(2020,0) && t < Date.UTC(2100,0)
export const modelName = s => typeof s === 'string' && /^[\w./:@[\] -]{1,160}$/.test(s) ? s : '模型未知'
export const tokens = (input, output, cache, reason) => ({input, output, cache, reason, total:input+output})
const keys = ['input_tokens','output_tokens','cached_input_tokens','reasoning_output_tokens','total_tokens']
function vector(u) {
  if (!u) return
  const v = keys.map((k,i)=>u[k] ?? (i===2 || i===3 ? 0 : NaN))
  return v.every(valid) && v[0]+v[1]===v[4] ? v : null
}

// Keep at most one relevant record in flight. Never collect messages or decompress a file in memory.
export async function readLines(file, parse, warn, range={}) {
  if(/\.zst(d)?$/.test(file)&&!zlib.createZstdDecompress) throw Object.assign(Error(),{code:'Node 不支持 Zstandard'})
  const input = createReadStream(file,{highWaterMark:512*1024,start:range.start,end:range.end})
  const stream = /\.zst(d)?$/.test(file) ? compose(input,zlib.createZstdDecompress({chunkSize:256*1024})) : input
  let chunks=[], size=0, idx=range.idx??0, offset=range.start??0
  function line() {
    ++idx
    if (size > 32*1024**2) warn('超长行未解析',idx)
    else if (size) {
      const b = chunks.length===1 ? chunks[0] : Buffer.concat(chunks,size)
      // Never let implicit UTF-8 replacement turn a broken event into a
      // valid-looking non-metering record. Validate only after reassembly.
      if(!isUtf8(b)) warn('JSON 或字段异常',idx)
      else try { parse(b,idx) } catch { warn('JSON 或字段异常',idx) }
    }
    chunks=[]; size=0
  }
  for await (const buf of stream) {
    if(range.hash){
      const lf=buf.lastIndexOf(10)
      if(lf>=0){
        range.hash.update(buf.subarray(0,lf+1))
        range.prefix=range.hash.copy()
      }
      range.hash.update(buf.subarray(lf+1))
    }
    offset+=buf.length
    let start=0
    while(start<buf.length) {
      const end=buf.indexOf(10,start), part=buf.subarray(start,end<0?buf.length:end)
      size+=part.length
      if(size<=32*1024**2) chunks.push(part)
      if(end<0) break
      line(); start=end+1
    }
  }
  // Checkpoint before the unterminated tail. Count valid final JSON provisionally.
  range.boundary?.(offset-size,idx,size)
  if (size) line()
  return offset
}

// Evidence for pricing only. The differenced ledger below is unchanged.
// Compare disjoint categories so a plausible total cannot hide a negative remainder.
function requestEvidence(v,last,raw){
  const parts=([i,o,c,r])=>[i-c,c,o-r,r]
  if(!last||!last[4])return {totalOnly:true}
  // An omitted optional component is provably zero only when the ledger has none.
  for(const i of [2,3]){
    if(!valid(raw[keys[i]])&&(raw[keys[i]]!==undefined||v[i]!==0))return {totalOnly:true}
  }
  const all=parts(v)
  if(!parts(last).every((n,i)=>valid(n)&&n<=all[i]))return {totalOnly:true}
  if(last[4]===v[4])return {totalOnly:false}
  return {totalOnly:false,pricedPart:tokens(...last)}
}

export function codex(emit,warn,checkpoint={},mask) {
  const observed=new Set(checkpoint.seen)
  let {meta,prev,epoch=0,model,cwd,turn,history,replay=false}=checkpoint
  function parse(line,idx){
    // Validate complete records before filtering. Empty CRLF separators are harmless.
    const head=line.subarray(0,320).toString()
    if(!head.trim()&&!line.toString().trim())return
    const decoded=JSON.parse(line)
    if (!/"type"\s*:\s*"(session_meta|turn_context|token_count|compacted|task_started|turn_started)"/.test(head) &&
        !(/"type"\s*:\s*"event_msg"/.test(head) && line.includes('"token_count"'))) {
      return
    }
    const {timestamp,type,payload:p}=decoded??{}
    // Transform identifiers before storing any state, including replay evidence.
    if(mask && p && typeof p==='object'){
      if(type==='session_meta'){
        p.id=mask.id(p.id)
        p.forked_from_id=mask.id(p.forked_from_id||p.parent_thread_id)
        p.parent_thread_id=undefined
        p.session_id=undefined
        if(!Number.isInteger(p.subagent_history_start_ordinal))p.subagent_history_start_ordinal=undefined
      }
      if(type==='turn_context')p.model=mask.model(p.model)
      if(Object.hasOwn(p,'cwd'))p.cwd=mask.path(p.cwd)
      p.thread_id=mask.id(p.thread_id)
      p.turn_id=mask.id(p.turn_id)
    }
    if(type==='session_meta') {
      if(!meta) {
        meta={id:p.id, parent:p.forked_from_id || p.parent_thread_id, root:p.session_id}
        if(meta.id&&meta.parent) emit.parent?.(meta.id,meta.parent)
        cwd=p.cwd
        history=p.subagent_history_start_ordinal
      } else if(meta.id!==p.id) replay=true
      return
    }
    if(type==='turn_context') {
      model=p.model
      // Only omission inherits the prior directory. An explicit unusable root
      // clears that evidence even when normalisation returns undefined.
      if(Object.hasOwn(p,'cwd'))cwd=p.cwd
      turn=p.turn_id
      return
    }
    if(type!=='event_msg') return
    if(p.type==='task_started'||p.type==='turn_started') {turn=p.turn_id; if(p.thread_id===meta?.id) replay=false;return}
    if(p.type!=='token_count'||!p.info) return
    const at=Date.parse(timestamp)
    const curr=vector(p.info.total_token_usage), last=vector(p.info.last_token_usage)
    if(!meta?.id||!curr) return warn('缺会话或累计异常',idx)
    // A replayed older snapshot must not move the baseline or create a reset epoch.
    // Include the original timestamp (even sub-ms digits) and the turn, not just counts.
    if(turn&&sane(at)){
      const identity=JSON.stringify([meta.id,turn,timestamp,...curr])
      const evidence=mask?mask.id(identity):identity
      if(observed.has(evidence)) return
      observed.add(evidence)
    }
    const before=prev
    prev=curr
    if(!sane(at)) {
      if(before&&curr[4]<before[4]) epoch++
      return warn('无请求时间',idx)
    }
    if(before && curr.every((n,i)=>n===before[i])) return
    const reset=before && curr[4]<before[4]
    if(reset) {epoch++; warn('累计重置',idx)}
    const delta=before && !reset ? curr.map((n,i)=>n-before[i]) : curr
    if (!delta[4]) return
    if(!delta.every(valid)) return warn('累计分项倒退',idx)
    // On truncated/reset histories the cumulative total may include earlier turns.
    let v=delta
    if(!before || reset) {
      if(last?.[4]>0 && last[4]!==curr[4]) {v=last;warn('首条仅取本轮',idx)}
      else if(!last && (meta.parent || reset)) return warn('分叉或重置缺本轮',idx)
    } else if(last && last[4]!==delta[4]) warn('累计与本轮差异',idx)
    if(v[2]>v[0]||v[3]>v[1]) return warn('子项超过总项',idx)
    if(meta.parent && Number.isInteger(history) && idx<=history+1) return warn('分叉历史已隔离',idx)
    if((replay||meta.parent) && !Number.isInteger(history) && !turn) return warn('无法区分分叉历史',idx)
    emit({agent:'Codex',sid:meta.id,cwd,idx,at,model:mask?(model??'模型未知'):modelName(model),
      ...tokens(...v), ...requestEvidence(v,last,p.info.last_token_usage), key:[meta.id,epoch,...curr].join('/'), parent:meta.parent,
      replayKey:turn && [turn,...curr].join('/'), source:'rollout'})
  }
  parse.save=()=>({meta,prev,epoch,model,cwd,turn,history,replay,seen:[...observed]})
  return parse
}

function cacheDuration(split,write){
  if(split===undefined)return {hour:write?null:0}
  if(!split||typeof split!=='object'||Array.isArray(split))return {priceConflict:true}
  const five=split.ephemeral_5m_input_tokens,hour=split.ephemeral_1h_input_tokens
  if([five,hour].some(n=>n!==undefined&&(!valid(n)||n>write))||
      five!==undefined&&hour!==undefined&&five+hour!==write)return {priceConflict:true}
  if(hour!==undefined)return {hour}
  return {hour:five!==undefined?write-five:write?null:0}
}

export function claude(emit,warn,modelLabel=modelName) {
  return (line,idx)=>{
    if(!line.subarray(0,16).toString().trim()&&!line.toString().trim())return
    const r=JSON.parse(line)
    if(r?.type!=='assistant') return
    const m=r.message,u=m?.usage
    if(!u) return warn('无用量',idx)
    const at=Date.parse(r.timestamp)
    if(!sane(at)) return warn('无请求时间',idx)
    if(!r.sessionId||!m.id) return warn('会话或消息缺失',idx)
    const a=[u.input_tokens,u.output_tokens,u.cache_read_input_tokens??0,u.cache_creation_input_tokens??0]
    if(!a.every(valid)) return warn('无效计数',idx)
    const [plain,out,read,write]=a
    if(!a.some(Boolean)) return
    emit({agent:'Claude',sid:r.sessionId,cwd:r.cwd,idx,at,model:modelLabel(m.model),
      ...tokens(plain+read+write,out,read+write,null),write,
      ...cacheDuration(u.cache_creation,write),key:m.id,source:'assistant'})
  }
}
