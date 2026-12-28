import test from 'node:test'
import assert from 'node:assert/strict'
import {firstDay,localDay} from './scan.mjs'
import {query} from './groups.mjs'
import {connect} from './worker.mjs'

const at=new Date(2024,2,10).getTime()
const start=firstDay(at+3600000)
const members=[{key:'a',type:'project'},{key:'b',type:'bot'}]
const folders={rev:3,folders:[{id:'g-1',name:'One',keys:['a']}]}
const rows=[]
for(const agent of ['Codex','Claude','AGY','OpenCode','DeepSeek']){
  for(const [time,owner,n] of [[at-1,'a',10],[at,'b',20],[at+1,null,500]]){
    rows.push({agent,model:'demo',sid:'one',at:time,day:localDay(time),owner,wt:owner==='a',
      total:n,input:n,output:0,reason:0,cache:0,cost:0.01})
  }
}
const snapshot={start,members,rows,at,stats:{},issues:[]}
const all={mode:'all'}
const custom=day=>({mode:'custom',day})
const report=(choice,q={},now=at)=>query(snapshot,folders,{range:'all',...q},now,undefined,choice)

test('五个来源共用起点，按成员、分组、模型、工作树筛选和计价，排除未知归属',()=>{
  const r=report(all)
  assert.deepEqual([r.total.total,r.total.unpriced,r.total.nano,r.total.sessions],[150,120,20000000,5])
  assert.deepEqual(r.agents.map(a=>a.total),[30,30,30,30,30])
  assert.deepEqual(r.days.map(d=>[d.key,d.total]),[['2024-03-10',100],['2024-03-09',50]])
  assert.deepEqual(r.parts.map(b=>[b.key,b.total]),[['loose',100],['g-1',50]])
  assert.deepEqual([r.models[0].total,r.detail.length,r.pricing.length,r.available.length],[150,10,5,5])
  assert.equal(report(all,{scope:'a',agent:'DeepSeek',model:'demo',worktree:true}).total.total,10)
  assert.equal(report(all,{scope:'g-1',worktree:true}).total.total,50)
  assert.equal(report(all,{scope:'loose'}).total.total,100)
  assert.equal(report(all,{model:'other'}).total.n,0)
  assert.equal(report(undefined,{scope:'g-1'}).total.n,0)
  assert.equal(report(custom('2024-03-10')).total.nano,10000000)
  assert.equal(report(custom('2024-03-11')).available.length,0)
})

test('历史项目候选看有效用量，独立于成员和分组选择，不修改快照',()=>{
  const archives=['a','b','c','d'].map(key=>({key,type:'project',historical:true,name:'同名'}))
  const data={...snapshot,members:archives,rows:[...rows,
    {...rows[1],owner:'c',total:0,input:0},{...rows[1],owner:'d',at:null}]}
  const flags=(scope,filters={},choice=all)=>query(data,folders,{range:'all',scope,...filters},at,undefined,choice)
    .members.map(m=>m.hasUsage)
  for(const scope of ['all','g-1','loose','a','b']){
    assert.deepEqual(flags(scope),[true,true,false,false])
    assert.deepEqual(flags(scope,{worktree:true}),[true,false,false,false])
    assert.deepEqual(flags(scope,{},custom(start.day)),[false,true,false,false])
    assert.deepEqual(flags(scope,{agent:'other'}),[false,false,false,false])
    assert.deepEqual(flags(scope,{model:'other'}),[false,false,false,false])
  }
  assert.ok(archives.every(m=>!('hasUsage' in m)))
})

test('自然日含首尾，取临时日期范围与持久起点的交集，跨夏令时按日计',()=>{
  const before={range:'custom',from:'2024-03-01',to:'2024-03-09'}
  assert.equal(report(undefined,before).total.total,0)
  assert.equal(report(all,before).total.total,50)
  const r=report(custom('2024-03-09'),before)
  assert.deepEqual([r.requestedFrom,r.from,r.to,r.total.total],['2024-03-01','2024-03-09','2024-03-09',50])
  for(const range of [7,30,90]){
    const now=new Date(2024,2,9+range,12).getTime()
    for(const mode of [undefined,all,custom('2024-03-09')]){
      const r=report(mode,{range},now)
      assert.deepEqual([r.from,r.total.total],['2024-03-10',100])
      assert.equal(report(mode,{range},now+86400000).total.n,0)
    }
    assert.equal(report(custom('2024-03-11'),{range},now).total.n,0)
  }
})

async function open(store,start=null,fail=false){
  const api={posts:[]}
  connect({panels:{handle:(k,h)=>api[k]=h,post:(k,v)=>api.posts.push([k,v])},storage:{
    get:k=>structuredClone(store.get(k)),set:(k,v)=>{
      if(fail)throw Error('private detail')
      store.set(k,structuredClone(v))
    }
  }},async()=>({...snapshot,start}))
  await api.view({open:true})
  await new Promise(resolve=>setImmediate(resolve))
  api.read=async()=>(await api.view({range:'all'})).report
  api.posts.length=0
  return api
}

test('缺首次日期只暂停默认模式，非法日期、过期版本与写入失败均不扩大范围',async()=>{
  const store=new Map(),api=await open(store)
  assert.equal((await api.read()).paused,true)
  for(const day of ['','0000-01-01','2024-02-30','2023-02-29','2024-03-9','2024-03-09Z',null,['2024-03-09']]){
    assert.ok((await api.tracking({...custom(day),rev:0})).error)
  }
  assert.equal(store.size,0)
  const results=await Promise.all([api.tracking({...all,rev:0}),api.tracking({...custom('2024-02-29'),rev:0})])
  assert.ok(results[0].ok&&results[1].error)
  assert.deepEqual(api.posts,[['usageChanged',{tracking:true}]])
  assert.equal((await api.read()).total.total,150)
  const other=await open(store,null,true)
  assert.equal((await other.tracking({mode:'orca',rev:1})).error,'无法保存统计起点，请重试')
  assert.deepEqual(other.posts,[])
  assert.equal((await other.read()).total.total,150)
  assert.ok((await api.tracking({...custom('2024-03-10'),rev:1})).ok)
  assert.equal((await (await open(store)).read()).total.total,100)
  assert.ok((await api.tracking({mode:'orca',rev:2})).ok)
  assert.equal((await api.read()).total.total,0)
  const failed=await open(new Map(),start,true)
  assert.equal((await failed.view()).startUnsaved,true)
  assert.equal((await failed.read()).total.total,100)
})

test('旧首次日期、补价、分组和语言保持原值，异常偏好只在显式保存后修复',async()=>{
  const original=new Map([['localSince.v1',start],['folders.v1',folders],['language.v1','en'],
    ['prices.v1',{rev:2,list:[{id:'["Claude","","demo"]',rates:[1,0,1,0]}]}]])
  const store=structuredClone(original)
  const api=await open(store,firstDay(at-1))
  assert.equal((await api.read()).total.nano,10020000)
  assert.deepEqual(store,original)
  store.set('tracking.v1',{rev:5,...custom('2024-02-31')})
  const r=await api.read()
  assert.ok(r.tracking.invalid)
  assert.equal(r.total.total,100)
  assert.equal(store.get('tracking.v1').rev,5)
  assert.ok((await api.tracking({...r.tracking,...all})).ok)
  assert.equal((await api.read()).total.nano,20030000)
  assert.ok((await api.tracking({rev:1,mode:'orca'})).ok)
  assert.deepEqual((await api.read()).start,start)
  store.delete('tracking.v1')
  assert.deepEqual(store,original)
})
