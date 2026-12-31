import test from 'node:test'
import assert from 'node:assert/strict'
import {firstDay,localDay,ledger} from './scan.mjs'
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

function event(time,total,extra={}){
  return {at:time,day:localDay(time),agent:'Claude',model:'claude-sonnet-4-6',owner:'a',wt:true,
    input:total,cache:0,output:0,reason:0,total,sid:'one',hour:0,...extra}
}
const sum=a=>a.reduce((x,y)=>x+y,0)
function reconciled(r){
  assert.equal(r.hours.length,24)
  assert.equal(sum(r.hours),r.total.total)
  assert.equal(sum(r.periods),r.total.total)
  for(const day of r.days)assert.equal(sum(day.periods),day.total)
  for(let i=0;i<4;i++){
    assert.equal(sum(r.hours.slice(i*6,i*6+6)),r.periods[i])
    assert.equal(sum(r.days.map(d=>d.periods[i])),r.periods[i])
  }
}
test('local hour and period boundaries follow the deduplicated event across month end',()=>{
  const midnight=+new Date(2024,1,1)
  const {emit,finish}=ledger(()=>{})
  const put=(ms,n,key=String(ms))=>emit(event(midnight+ms,n,{key}))
  put(0,2)
  put(1,1,'duplicate')
  put(-1,1,'duplicate')
  for(const [hour,n] of [[6,4],[12,16],[18,64],[24,256]]){
    put(hour*3600000-1,n)
    put(hour*3600000,n*2)
  }
  const data={members,rows:finish({resolve:()=>({owner:'a',wt:true})})}
  const get=q=>query(data,null,q,midnight,undefined,all)
  const r=get({range:'all'})
  reconciled(r)
  assert.deepEqual(r.days.map(d=>[d.key,d.periods]),[
    ['2024-02-02',[512,0,0,0]],['2024-02-01',[6,24,96,384]],['2024-01-31',[0,0,0,1]]])
  assert.deepEqual(r.hours.filter(Boolean),[514,4,8,16,32,64,128,257])
  const single=get({range:'custom',from:'2024-02-01',to:'2024-02-01'})
  reconciled(single)
  assert.deepEqual(single.periods,[6,24,96,384])
  assert.equal(single.hours[0],2)
  assert.equal(single.hours[23],256)
  assert.equal(single.total.nano,1530000)
  assert.equal(sum(r.days.map(d=>d.nano)),r.total.nano)
})

test('spring gap, fall repeat and offset midnight use local civil hours, including during zone changes',()=>{
  const saved=process.env.TZ,zone=Intl.DateTimeFormat().resolvedOptions().timeZone
  try{
    process.env.TZ='America/New_York'
    const {emit,finish}=ledger(()=>{})
    for(const [key,iso,n] of [['a','2024-03-10T04:59Z',1],['b','2024-03-10T06:59Z',2],
      ['c','2024-03-10T07:00Z',4],['d','2024-11-03T05:30Z',8],['e','2024-11-03T06:30Z',16]]){
      emit(event(Date.parse(iso),n,{key}))
    }
    const data={members,rows:finish({resolve:()=>({owner:'a'})},{Claude:new Set()})}
    const read=()=>query(data,null,{range:'all'},at,undefined,all)
    const r=read()
    reconciled(r)
    assert.deepEqual(r.hours.slice(0,4),[0,26,0,4])
    assert.equal(r.hours[23],1)
    assert.deepEqual(r.days.map(d=>[d.key,d.total]),[['2024-11-03',24],['2024-03-10',6],['2024-03-09',1]])
    process.env.TZ='Asia/Kathmandu'
    assert.deepEqual(read().hours,r.hours)
    const fresh=query({members,rows:[event(Date.parse('2024-11-03T18:15Z'),11)]},null,{range:'all'},at,undefined,all)
    assert.equal(fresh.days[0].key,'2024-11-04')
    assert.equal(fresh.hours[0],11)
  }finally{
    // Deleting TZ alone leaves Windows Node using the last explicit zone.
    process.env.TZ=saved??zone
    if(saved===undefined)delete process.env.TZ
  }
})

test('hours cover all matching days beyond the detail page, independent of offset and price coverage',()=>{
  const records=Array.from({length:45},(_,i)=>event(+new Date(2024,0,i+1,15),10))
  const stamp=+new Date(2024,0,1,19)
  records.push(...[{owner:null},{owner:'missing'},{owner:'b'},{wt:false},{model:'other'},
    {agent:'Codex'},{at:null},{agent:'DeepSeek',owner:null}].map(x=>event(stamp,1000,x)))
  records.push(event(stamp,5,{priceConflict:true}))
  const get=(patch={},choice=all)=>query({members,rows:records},folders,{range:'all',scope:'g-1',worktree:true,
    agent:'Claude',model:'claude-sonnet-4-6',...patch},at,undefined,choice)
  const r=get()
  reconciled(r)
  assert.deepEqual([r.hours[15],r.hours[19],r.total.unpriced,r.detail.length,r.dshUnassigned.total],[450,5,5,30,1000])
  assert.deepEqual(get({offset:30,scope:'a'}).hours,r.hours)
  assert.deepEqual(get({scope:'loose'}).periods,[0,0,0,1000])
  assert.deepEqual(get({},custom('2024-02-01')).periods,[0,0,140,0])
  assert.deepEqual(get({agent:'none'}).hours,Array(24).fill(0))
  assert.deepEqual(get({worktree:false}).periods,[0,0,450,1005])
  assert.equal(get({model:'other'}).hours[19],1000)
  assert.equal(get({agent:'Codex'}).hours[19],1000)
})

test('long history sends four counts per day and one histogram without a second scan',async t=>{
  const api={},history=Array.from({length:3650},(_,i)=>event(+new Date(2016,0,i+1,9),1000000))
  let scans=0
  t.after(connect({storage:{get:k=>k==='tracking.v1'?{rev:0,mode:'all'}:undefined},panels:{handle:(k,f)=>api[k]=f}},
    async()=>{scans++;return {members,rows:history,issues:[],stats:{},at}},null,null))
  await api.view({open:true})
  await new Promise(resolve=>setImmediate(resolve))
  const r=(await api.view({range:'all'})).report
  reconciled(r)
  assert.equal(r.days.length,3650)
  assert.equal(r.hours[9],3650000000)
  assert.ok(!r.audit&&r.days.every(d=>d.periods.length===4&&!d.hours))
  assert.ok(Buffer.byteLength(JSON.stringify(r))<800000)
  assert.equal((await api.view({range:'custom',from:'2020-01-01',to:'2020-01-01'})).report.hours[9],1000000)
  assert.equal(scans,1)
})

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
