import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {codex,claude} from './logs.mjs'
import {openCode} from './sql.mjs'
import {quote,rateId} from './pricing.mjs'
import {firstDay,ledger} from './scan.mjs'
import {identity} from './identity.mjs'
import {connect} from './worker.mjs'
import {query} from './groups.mjs'

const at=Date.now()-1000,start=firstDay(at),owner=identity('project','demo')
const members=[{key:owner,type:'project',id:'demo',host:'local'}]
const snapshot=rows=>({rows,members,start,issues:[],stats:{},at})
const finish=rows=>{
  const set=ledger(()=>{})
  for(const row of rows)set.emit(row)
  return set.finish({resolve:()=>({owner})})
}
const totals=rows=>{
  const r=query(snapshot(finish(rows)),null,{range:7})
  const {n,total,nano,unpriced}=r.total
  return [n,total,nano,unpriced]
}
const line=r=>Buffer.from(JSON.stringify({timestamp:new Date(at).toISOString(),...r}))
const vector=(i,o,c=0,r=0)=>({input_tokens:i,output_tokens:o,cached_input_tokens:c,reasoning_output_tokens:r,total_tokens:i+o})
function rollout(...pairs){
  const rows=[],read=codex(x=>rows.push(x),()=>{})
  read(line({type:'session_meta',payload:{id:'s'}}),1)
  read(line({type:'turn_context',payload:{turn_id:'t',model:'gpt-6.3-astra'}}),2)
  for(const [i,[total_token_usage,last_token_usage]] of [[vector(0,0),vector(0,0)],...pairs].entries()){
    read(line({type:'event_msg',payload:{type:'token_count',info:{total_token_usage,last_token_usage}}}),3+i)
  }
  return rows
}
test('Codex 缺中间快照，只为可核实的最后一轮计价，余量保持缺价',()=>{
  const a=vector(140000,100),b=vector(280000,200)
  assert.deepEqual(totals(rollout([a,a],[b,a])),[2,280200,2248000000,0])
  assert.deepEqual(totals(rollout([b,a])),[1,280200,1124000000,140100])
  for(const bad of [undefined,vector(0,0),vector(280000,200,1),vector(280000,200,0,1),
    {...a,cached_input_tokens:null},vector(280001,199),vector(5000,100,6000),vector(100,20,0,21),{...a,total_tokens:4}]){
    assert.deepEqual(totals(rollout([b,bad])),[1,280200,0,280200])
  }
  // A remainder cannot contain more read or reasoning tokens than its parent components.
  const c=vector(280000,200,200000,190)
  for(const bad of [vector(140000,100,0,99),vector(140000,100,100000,1),vector(280000,200,200000,189)]){
    assert.deepEqual(totals(rollout([c,bad])),[1,280200,0,280200])
  }
})
test('Codex 整轮含缓存阈值及部分可证实的长档',()=>{
  const a=vector(272000,100,271000,80),b=vector(272001,100,271001,80)
  assert.deepEqual(totals(rollout([a,a])),[1,272100,120400000,0])
  assert.deepEqual(totals(rollout([b,b])),[1,272101,238800800,0])
  assert.deepEqual(totals(rollout([vector(300001,105,271001,81),b])),[1,300106,238800800,28005])
})
function messages(v2,costs){
  const db=new DatabaseSync(':memory:'),out=[]
  try{
    const session=v2?'session_v2':'session',table=v2?'session_message':'message'
    db.exec('create table '+session+'(id,directory,fork_session_id,time_created); create table '+table+'(id,session_id,type,time_created,data)')
    for(const [i,cost] of costs.entries()){
      const model=v2?{model:{providerID:'openai',id:'gpt-6.3-astra'}}:{providerID:'openai',modelID:'gpt-6.3-astra'}
      db.prepare('insert into '+table+' values(?,?,?,?,?)').run('m'+i,'s','assistant',at+i,JSON.stringify({
        ...model,role:'assistant',cost,tokens:{input:10,output:8,cache:{read:20,write:0}}
      }))
    }
    openCode(db,x=>out.push(x),assert.fail)
    return out
  }finally{db.close()}
}
for(const v2 of [false,true]){
  test('OpenCode '+(v2?'v2':'v1')+' 镜像只取一个正数、非法缺失可回退、多正数冲突隔离费用',()=>{
    const copies=[.01,0,null,undefined,true,-1,'0.02',.01].map((cost,i)=>({...messages(i%2?v2:!v2,[cost])[0],at:at+i}))
    for(const mirror of copies.slice(1,-1)){
      assert.deepEqual(totals([mirror,copies[0]]),[1,38,10000000,0])
      assert.deepEqual(totals([copies[0],mirror]),[1,38,10000000,0])
    }
    for(const group of [copies,copies.toReversed(),[...copies.slice(1),copies[0]]]){
      assert.deepEqual(totals(group),[1,38,10000000,0])
      assert.equal(finish(group)[0].at,at)
      const conflict=[...group,{...group[0],cost:.02},...group]
      for(const sequence of [conflict,conflict.toReversed()])assert.deepEqual(totals(sequence),[1,38,0,38])
    }
    assert.deepEqual(totals(copies.slice(1,-1)),[1,38,408000,0])
  })
  test('OpenCode '+(v2?'v2':'v1')+' SQL 超大金额保留本条和后续 Token',()=>{
    const rows=messages(v2,[9007199254740992,.01])
    assert.deepEqual(rows.map(r=>r.total),[38,38])
    assert.deepEqual(totals(rows),[2,76,10408000,0])
  })
}
function anthropic(cache_creation,output_tokens=20){
  let result
  claude(r=>result=r,assert.fail)(line({type:'assistant',sessionId:'s',message:{id:'m',model:'claude-opus-5-5',usage:{
    input_tokens:40,cache_read_input_tokens:70,cache_creation_input_tokens:30,output_tokens,cache_creation
  }}}),1)
  return result
}
const split=(five,hour)=>({ephemeral_5m_input_tokens:five,ephemeral_1h_input_tokens:hour})
test('Claude 缓存写完整、缺一可反算、两者不明、异常类型范围、矛盾与镜像',()=>{
  const good=anthropic(split(20,10)),bad=anthropic(split(30,30))
  for(const row of [good,anthropic(split(20)),anthropic(split(undefined,10))]){
    assert.deepEqual(totals([row]),[1,160,754000,0])
  }
  for(const value of [undefined,{},split(30,30),split(10,10),split(-1,31),split(31,-1),split(31),split(undefined,31),
    split(null,30),split(30,null),split(20.5,9.5),split('20',10),split(20,false),split([],10),split(20,{secret:'secret'})]){
    assert.deepEqual(totals([anthropic(value)]),[1,160,0,160])
  }
  for(const other of [bad,anthropic(split(15,15)),anthropic(split(30,30),5)]){
    for(const pair of [[good,other],[other,good]])assert.deepEqual(totals(pair),[1,160,0,160])
  }
  for(const pair of [[good,anthropic()],[anthropic(),good]])assert.deepEqual(totals(pair),[1,160,754000,0])
})
async function activate(rows,store=new Map()){
  const handlers={}
  connect({panels:{handle:(key,fn)=>handlers[key]=fn},storage:{
    get:k=>structuredClone(store.get(k)),set:(k,v)=>store.set(k,JSON.parse(JSON.stringify(v)))
  }},async()=>snapshot(rows.slice()))
  await handlers.view({range:7})
  await new Promise(ok=>setImmediate(ok))
  return handlers
}
test('实际 Worker view 不透传未验证 TTL 对象或原始元数据',async()=>{
  const injected=anthropic(split(0,{sensitive:'no-raw-value'}))
  const handlers=await activate(finish([{...injected,internalOnly:{sensitive:'no-raw-value'}}]))
  const data=await handlers.view({range:7})
  assert.equal(data.report.total.unpriced,160)
  assert.ok(!JSON.stringify(data).includes('no-raw-value'))
  assert.ok(!Object.hasOwn(data.report.detail[0],'hour'))
})
test('实存补价累积超安全整数，七天刷新、冷启动、分区、明细和清除',async()=>{
  const rows=Array.from({length:5000},(_,i)=>({at,day:start.day,owner,agent:'AGY',model:'demo-unknown',sid:'s',key:String(i),
    input:200000,output:30,cache:0,reason:0,total:200030}))
  const store=new Map(),initial=rows.slice(0,1000),id=rateId(rows[0])
  const api=await activate(initial,store)
  assert.ok((await api.rate({rev:0,id,rates:[10000,0,1,0]})).ok)
  assert.equal((await api.view({range:7})).report.total.nano,2000000030000000)
  initial.push(...rows.slice(1000))
  await api.view({range:7,refresh:true});await new Promise(ok=>setImmediate(ok))
  const reopened=await activate(rows,store)
  for(const h of [api,reopened]){
    const {report:r,error}=await h.view({range:7})
    assert.equal(error,undefined)
    assert.equal(r.total.total,1000150000)
    for(const v of [r.total,r.global,r.parts[0],r.models[0],r.days[0],r.people[0],r.people[0].agents[0],r.agents[0],r.pricing[0]]){
      assert.equal(v.nano,'10000000150000000')
      assert.equal(v.unpriced,0)
    }
    assert.equal(r.detail[0].price.nano,2000000030000)
  }
  assert.ok((await reopened.rate({rev:1,id,clear:true})).ok)
  const cleared=await activate(rows,store)
  assert.equal((await cleared.view({range:7})).report.total.unpriced,1000150000)
  store.set('prices.v1',{rev:3,list:[{id,rates:[10001,0,1,0]}]})
  const legacy=await activate(rows,store)
  const report=(await legacy.view({range:7})).report
  assert.equal(report.total.unpriced,1000150000)
  assert.ok(report.pricing[0].saved&&report.pricing[0].editable)
  assert.ok((await legacy.rate({rev:3,id,clear:true})).ok)
})
