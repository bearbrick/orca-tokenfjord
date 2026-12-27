import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {quote,rateId,modelKey,validRates} from './pricing.mjs'
import {query} from './groups.mjs'
import {identity} from './identity.mjs'
import {connect} from './worker.mjs'
import {claude} from './logs.mjs'
import {openCode} from './sql.mjs'
import {firstDay,ledger} from './scan.mjs'

const at=Date.parse('2026-12-05T05:00:00Z'),start=firstDay(at),owner=identity('bot','test')
const members=[{key:owner,type:'bot',host:'local',id:'test'}]
const row=(model,input=100,agent='Codex',extra={})=>({at,owner,day:start.day,sid:'s',key:'test',
  model,input,agent,output:10,reason:6,cache:input-10,total:input+10,...extra})
const q={range:'all'}
test('Codex 严格按单事件切档，读缓存与推理各计一次，总量差分无 last 不上浮',()=>{
  const m='gpt-6.3-astra',a=row(m,272000),b=row(m,272001)
  assert.equal(quote(a).nano,10*8000+271990*400+10*40000)
  assert.equal(quote(b).nano,10*16000+271991*800+10*60000)
  assert.equal(quote({...b,totalOnly:true}).unpriced,b.total)
  assert.equal(quote(row('gpt-6.2-sol',272001)).nano,10*4000+271991*200+10*15000)
  const {total}=query({start,members,rows:[a,a,b]},null,q)
  assert.equal(total.nano,quote(a).nano*2+quote(b).nano)
  assert.equal(total.total,816031)
})
test('精确版本、快照、推理后缀、占位符与拒绝相似未知型号',()=>{
  assert.equal(modelKey(row('gpt-6.2-astra-2026-12-01-high')),'gpt-6.2-astra')
  assert.equal(modelKey(row('gpt-5-codex')),'gpt-5')
  assert.equal(modelKey(row('claude-3-5-haiku-20241022',100,'Claude')),'claude-haiku-3-5')
  assert.equal(modelKey(row('MODEL_PLACEHOLDER_M26',100,'AGY')),'claude-opus-4-6')
  for(const x of ['gpt-6.2-sol-pro','gpt-6.3-astra-new','gpt-5.4-secret','gpt-6','constructor','模型未知'])
    assert.equal(quote(row(x)).unpriced,110)
  assert.equal(quote(row('gpt-6.3-astra',100,'AGY')).unpriced,110)
})
test('AGY 仅用实际模型，Neon 隐式缓存，Claude 不是 Gemini，缺型号与不支持写入保持未计价',()=>{
  const gem=m=>row(m,100,'AGY')
  assert.equal(quote(gem('gemini-4-neon')).nano,10*3000+90*150+10*15000)
  assert.equal(quote(gem('gemini-4-hydrogen')).nano,10*1500+90*75+10*7500)
  assert.equal(quote(gem('claude-opus-5-5-high')).nano,10*4000+90*200+10*20000)
  assert.equal(quote(gem('claude-sonnet-5-5-high')).nano,10*2000+90*100+10*10000)
  for(const x of ['gemini-4-neon-b','模型未知','claude-opus-5-5-new'])assert.equal(quote(gem(x)).unpriced,110)
  assert.equal(quote({...gem('gemini-4-neon'),write:30}).unpriced,110)
})
test('Claude 流式解析保留长写子项，5m 与 1h 互斥，含读写输入判阶梯',()=>{
  let event
  claude(r=>event=r,assert.fail)(Buffer.from(JSON.stringify({
    type:'assistant',sessionId:'s',timestamp:new Date(at).toISOString(),
    message:{model:'claude-opus-5-5',id:'a',usage:{input_tokens:30,output_tokens:20,
      cache_read_input_tokens:100,cache_creation_input_tokens:80,cache_creation:{ephemeral_1h_input_tokens:25}}}
  })),1)
  assert.equal(event.total,230)
  assert.equal(quote(event).nano,30*4000+20*20000+100*200+55*5000+25*8000)
  for(const [m,n] of [['claude-sonnet-4',200000],['claude-sonnet-4-5',200000],['claude-haiku-5-5',100000]]){
    const x=row(m,n,'Claude',{write:50,hour:4})
    assert.equal(quote(x).long,false)
    assert.equal(quote({...x,input:n+1,total:n+11}).long,true)
  }
  assert.equal(quote(row('claude-sonnet-4-6',300000,'Claude')).long,false)
})
test('OpenCode 正数优先，零与缺失仅可用明确供应商和准确型号补算',()=>{
  const db=new DatabaseSync(':memory:'),rows=[]
  db.exec("create table session(id,directory,time_created);create table message(id,session_id,time_created,data)")
  for(const [i,cost] of [.017,0,undefined,true].entries()){
    db.prepare("insert into message values(?,'s',?,?)").run('m'+i,at,JSON.stringify({
      role:'assistant',modelID:'gpt-6.3-astra',providerID:'openai',cost,tokens:{input:10,output:4,reasoning:6,cache:{read:90,write:0}}
    }))
  }
  openCode(db,r=>rows.push(r),assert.fail);db.close()
  assert.deepEqual(rows.map(r=>quote(r).nano),[17000000,516000,516000,516000])
  assert.equal(quote({...rows[1],provider:'other'}).unpriced,110)
  assert.equal(quote({...rows[1],model:'muse-free'}).unpriced,110)
  assert.equal(quote({...rows[2],write:30}).unpriced,110)
})
test('同键费用依据冲突仅影响标价，不影响原始 Token 折叠',()=>{
  for(const agent of ['OpenCode','AGY']){
    const a=row('gemini-4-neon',100,agent,{write:0,cost:1})
    const set=ledger(()=>{})
    set.emit(a);set.emit({...a,write:1,cost:2})
    const rows=set.finish({resolve:()=>({owner})})
    assert.deepEqual(rows.map(r=>[r.total,quote(r).unpriced]),[[110,110]])
  }
})
test('本地补价逐来源命中、校验和并发、清除、重开与刷新不改分组',async()=>{
  const a=row('gemini-4-neon-b',100,'AGY'),b={...a,agent:'OpenCode',provider:'other'}
  const rows=[a,b,row('模型未知',100,'AGY'),row('gpt-6.3-astra')]
  const storage=new Map(),api={},rates=[3,.15,15,0]
  const open=async()=>{
    connect({panels:{handle:(name,fn)=>api[name]=fn},storage:{get:k=>storage.get(k),set:(k,v)=>storage.set(k,v)}},async()=>({start,members,rows}))
    await api.view(q)
    await new Promise(resolve=>setImmediate(resolve))
  }
  for(const v of [[0,0,0,0],[1,-1,1,1],[1,.0001,1,1],[1,1,Infinity,1],[1,1,1,null]])assert.equal(validRates(v),false)
  await open()
  const initial=(await api.view(q)).report
  assert.equal(initial.total.unpriced,330)
  for(const r of rows.slice(2))assert.ok((await api.rate({rev:0,id:rateId(r),rates})).error)
  const cmd={rev:0,id:rateId(a),rates}
  const result=await Promise.all([api.rate(cmd),api.rate(cmd)])
  assert.ok(result[0].ok&&result[1].error)
  await open()
  const after=(await api.view({...q,refresh:true})).report
  assert.equal(after.total.unpriced,220)
  assert.equal(after.total.nano-initial.total.nano,193500)
  assert.equal(after.total.total,initial.total.total)
  assert.ok((await api.rate({...cmd,rev:1,clear:true})).ok)
  await open()
  assert.deepEqual((await api.view(q)).report.total,initial.total)
  assert.equal(storage.has('folders.v1'),false)
})
