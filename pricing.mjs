// USD / 1M: uncached input, cache read, output, 5m write, 1h write.
// Orca v1.4.321 c1a350d, Google AI Studio Standard. See README for links.
const book=new Map()
function rates(names,short,limit=0,long){
  for(const name of names.split(' ')) book.set(name,{short,limit,long})
}
rates('gpt-5 gpt-5.1 gpt-5.1-codex gpt-5.1-codex-max',[1.25,.125,10])
rates('gpt-5.1-codex-mini',[.25,.025,2])
rates('gpt-5.2 gpt-5.2-codex gpt-5.3 gpt-5.3-codex gpt-5.3-codex-spark',[1.75,.175,14])
rates('gpt-5.2-pro',[21,21,168])
rates('gpt-5.4-mini',[.75,.075,4.5])
rates('gpt-5.4-nano',[.2,.02,1.25])
rates('gpt-5.4-pro gpt-5.5-pro',[30,30,180],272000,[60,60,270])
rates('gpt-5.4',[2.5,.25,15],272000,[5,.5,22.5])
rates('gpt-5.5',[5,.5,30],272000,[10,1,45])
rates('gpt-5.6-sol',[4,.4,20],272000,[8,.8,30])
rates('gpt-5.6-terra',[2,.2,12],272000,[4,.4,18])
rates('gpt-5.6-luna',[.2,.02,1.2],272000,[.4,.04,1.8])
rates('gpt-6-astra',[10,1,50],272000,[20,2,75])
rates('gpt-6-sol',[2,.2,10],272000,[4,.4,15])
rates('gpt-6.1-sol gpt-6.2-sol',[2,.1,10],272000,[4,.2,15])
rates('gpt-6.1-terra',[1,.05,5],272000,[2,.1,7.5])
rates('gpt-6.2-astra gpt-6.3-astra',[8,.4,40],272000,[16,.8,60])
rates('gpt-6-luna',[.1,.01,.5],272000,[.2,.02,.75])
rates('claude-fable-5-2 claude-mythos-5-2',[8,.2,40,10,16])
rates('claude-fable-5-1 claude-mythos-5-1',[10,.25,50,12.5,20])
rates('claude-fable-5 claude-mythos-5',[10,1,50,12.5,20])
rates('claude-opus-5-6 claude-opus-5-5',[4,.2,20,5,8])
rates('claude-opus-5 claude-opus-4-8 claude-opus-4-7 claude-opus-4-6 claude-opus-4-5',[5,.5,25,6.25,10])
rates('claude-opus-4-1 claude-opus-4',[15,1.5,75,18.75,30])
rates('claude-sonnet-5-6 claude-sonnet-5-5',[2,.1,10,2.5,4])
rates('claude-sonnet-5',[2,.2,10,2.5,4])
rates('claude-sonnet-4-6 claude-sonnet-3-7 claude-sonnet-3-5',[3,.3,15,3.75,6])
rates('claude-sonnet-4-5 claude-sonnet-4',[3,.3,15,3.75,6],200000,[6,.6,22.5,7.5,12])
rates('claude-haiku-5-5',[.1,.01,.5,.125,.2],100000,[.5,.05,2.5,.625,1])
rates('claude-haiku-4-5',[1,.1,5,1.25,2])
rates('claude-haiku-3-5',[.8,.08,4,1,1.6])
rates('claude-haiku-3',[.25,.03,1.25,.3,.5])
rates('gemini-4-neon',[3,.15,15])
rates('gemini-4-hydrogen',[1.5,.075,7.5])

// Current equivalent API rates, not historical account charges. Peak windows
// fall on the same date in UTC and China. No calendar guesses for other years.
const holidays=new Map([
  [2026,[[101,103],[215,223],[404,406],[501,505],[619,621],[925,927],[1001,1007]]],
  [2027,[[101,103],[205,213],[403,405],[501,505],[609,609],[915,915],[1001,1007]]]
])
function dshRate(r){
  if(r.agent!=='DeepSeek'||!['deepseek-official','deepseek-account'].includes(r.provider)||
     !Number.isSafeInteger(r.at)||r.write!==0)return
  const pro=r.model==='deepseek-v4-pro'
  if(!pro&&!['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp'].includes(r.model))return
  const t=new Date(r.at),h=t.getUTCHours(),day=t.getUTCDay(),md=100*(t.getUTCMonth()+1)+t.getUTCDate()
  if(!Number.isFinite(h))return
  let peak=day>=1&&day<=5&&(h>=1&&h<4||h>=6&&h<10)
  if(peak){
    const calendar=holidays.get(t.getUTCFullYear())
    if(!calendar)return
    peak=!calendar.some(([lo,hi])=>md>=lo&&md<=hi)
  }
  return {short:pro?(peak?[1.32,.044,3.96]:[.66,.022,1.98]):(peak?[.3,.006,1.2]:[.15,.003,.6]),
    source:peak?'DeepSeek API · 峰时':'DeepSeek API · 低谷'}
}

// Exact IDs after removing only documented decorations. Never inherit a price
// from the start of an arbitrary slug (particularly -pro, -b or -free).
export function modelKey(r){
  let m=String(r.model).trim().toLowerCase()
  if(r.agent==='DeepSeek')return dshRate(r)?r.model:null
  const oc=r.agent==='OpenCode'
  if(r.agent==='Codex'||oc&&r.provider==='openai'){
    m=m.replace(/\s*\((?:minimal|low|medium|high|xhigh|auto|none|max|ultra)\)$/,'')
      .replace(/(?:-(?:minimal|low|medium|high|xhigh|auto|none)){1,4}$/,'').replace(/-\d{4}-\d\d-\d\d$/,'')
    if(m==='gpt-5-codex')m='gpt-5'
    if(m==='gpt-5.6')m='gpt-5.6-sol'
    return m.startsWith('gpt-')&&book.has(m)?m:null
  }
  if((r.agent==='AGY'||oc&&r.provider==='google')&&m.startsWith('gemini-')&&book.has(m)) return m
  if(r.agent==='Claude'||r.agent==='AGY'||oc&&r.provider==='anthropic'){
    if(m==='model_placeholder_m26')return 'claude-opus-4-6'
    if(m==='model_placeholder_m35')return 'claude-sonnet-4-6'
    m=m.replace(/\./g,'-').replace(/-(?:low|medium|high|xhigh|max)$/,'').replace(/-\d{8}$/,'')
      .replace(/^(?:claude-)?(\d{1,2}(?:-\d{1,2})?)-(opus|sonnet|haiku|fable|mythos)$/,'claude-$2-$1')
      .replace(/^(opus|sonnet|haiku|fable|mythos)-/,'claude-$1-').replace(/^(claude-\w+-\d+)-0$/,'$1')
    return m.startsWith('claude-')&&book.has(m)?m:null
  }
  return null
}

export const rateId=r=>JSON.stringify([r.agent,r.provider||'',r.model])
export const canFill=r=>!!r.model&&r.model!=='模型未知'&&(!['OpenCode','DeepSeek'].includes(r.agent)||!!r.provider)&&!modelKey(r)
export function validRates(a){
  return Array.isArray(a)&&a.length===4&&a.every(n=>Number.isFinite(n)&&n>=0&&n<=10000&&n===Math.round(n*1000)/1000)&&a[0]>=.001&&a[2]>=.001
}
export function settings(value){
  if(value==null)return {rev:0,list:[]}
  if(!Number.isSafeInteger(value.rev)||!Array.isArray(value.list)||
    value.list.some(x=>typeof x?.id!=='string')) throw Error('本地费率存储异常')
  // A legacy invalid price remains removable, never usable or forwarded.
  return {rev:value.rev,list:value.list.map(({id,rates})=>({id,rates:validRates(rates)?rates:null}))}
}

export function recordCost(cost){
  const nano=Math.round(typeof cost==='number'?cost*1e9:NaN)
  return Number.isSafeInteger(nano)&&nano>0?cost:null
}

// Preserve numeric fields in the normal range and serialize larger integers losslessly.
export const wireNano=n=>n<=Number.MAX_SAFE_INTEGER?Number(n):String(n)

// Integer billionths of USD keep every subtotal additive, including tiny events.
export function quote(r,custom=new Map()){
  const unknown=source=>({nano:0,unpriced:r.total,source})
  if(r.priceConflict)return unknown('计价依据冲突')
  if(r.agent==='Codex'&&r.totalOnly)return unknown('缺少可核实的单次用量')
  const cost=r.agent==='OpenCode'?recordCost(r.cost):null
  if(cost!==null)return {nano:Math.round(cost*1e9),unpriced:0,source:'OpenCode · 消息 cost'}
  const key=modelKey(r),entry=r.agent==='DeepSeek'?dshRate(r):book.get(key)
  const local=!entry&&canFill(r)&&custom.get(rateId(r))
  if(!entry&&!local)return unknown('无可靠费率')
  const part=r.agent==='Codex'&&r.pricedPart?r.pricedPart:r
  const long=entry?.limit>0&&part.input>entry.limit
  const chosen=local||(long?entry.long:entry.short)
  const write=r.write??0,hour=r.hour??0
  if(r.agent==='Claude'&&write&&r.hour==null)return unknown('缓存写入时长不明')
  if(![write,hour].every(n=>Number.isSafeInteger(n)&&n>=0)||hour>write||write>r.cache||write&&!local&&chosen.length<5)
    return unknown('缓存写入费率或计数不明')
  const [input,read,out,five,one]=chosen.map(n=>Math.round(n*1000))
  const terms=[[part.input-part.cache,input],[part.cache-write,read],[part.output,out],
    [write-hour,five??0],[hour,one??five??0]]
  const nano=wireNano(terms.reduce((sum,[count,rate])=>sum+BigInt(count)*BigInt(rate),0n))
  const source=local?'本地补价':entry.source??(key?.startsWith('gemini-')?'Google AI Studio':'Orca 1.4.321')
  return {nano,unpriced:r.total-part.total,source,key,chosen,long,limit:entry?.limit||0}
}
