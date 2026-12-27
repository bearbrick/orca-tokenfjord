import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {connect} from './worker.mjs'
import {firstDay,localDay} from './scan.mjs'

const minute=60000,flush=()=>new Promise(resolve=>setImmediate(resolve))
const manifest=JSON.parse(readFileSync(new URL('./orca-plugin.json',import.meta.url)))
function sample(n,at=Date.now()){
  const members=[{key:'a',type:'project'},{key:'b',type:'bot'}]
  const row=(owner,total,time=at)=>({owner,total,input:total,output:0,reason:0,cache:0,
    day:localDay(time),at:time,model:'demo',agent:owner==='b'?'Claude':'Codex',sid:'s'})
  return {at,members,issues:[],stats:{},start:firstDay(at),
    rows:n?[row('a',n-1),row('b',1),row(null,77),row('missing',99),row('a',500,firstDay(at).at-1)]:[]}
}

function harness(t,now=new Date(2025,2,9,12).getTime(),disposable=false){
  const time=t.mock.timers
  time.enable({apis:['Date','setTimeout'],now})
  const handlers={},updates=[],runs=[],posts=[],store=new Map([['language.v1','en']])
  let onChange
  const host={has:name=>name==='statusBar.update',call:async(name,args)=>{
    updates.push({name,...args})
    return {ok:true}
  }}
  const storage={get:k=>store.get(k),set:(key,v)=>{store.set(key,v);onChange?.({key})},
    onDidChange:f=>{
      onChange=f
      const dispose=()=>{onChange=null;storage.disposed=(storage.disposed||0)+1}
      return disposable?{dispose}:dispose
    }}
  const stop=connect({host,storage,panels:{handle:(k,v)=>handlers[k]=v,post:(...args)=>posts.push(args)}},
    opts=>new Promise((resolve,reject)=>runs.push({...opts,resolve,reject})))
  t.after(stop)
  return {...handlers,updates,runs,posts,storage,store,host,stop,time,last:()=>updates.at(-1),
    tick:async ms=>{time.tick(ms);await flush()},
    done:async s=>{runs.at(-1).resolve(s);await flush()}}
}

test('resident worker starts without a panel, reports exact local totals and ignores temporary filters',async t=>{
  const h=harness(t)
  await flush()
  assert.equal(h.runs.length,1)
  assert.equal(h.last().name,'statusBar.update')
  assert.equal(h.last().id,manifest.contributes.statusBarItems[0].id)
  assert.match(h.last().text,/Pending/)
  await h.runs[0].warm(sample(777))
  await flush()
  assert.match(h.last().text,/Pending/)
  await h.done(sample(123456))
  assert.equal(h.last().text,'Today 123.46K tokens')
  assert.match(h.last().tooltip,/123,456 tokens.*\n.*projects and bots\n.*As of/)
  const count=h.updates.length
  const q={range:'custom',from:'2025-03-09',to:'2025-03-09'}
  const {version,report}=await h.view(q)
  assert.equal(version,manifest.version)
  assert.equal(report.total.total,123456)
  assert.equal((await h.view({...q,agent:'Claude',scope:'loose'})).report.total.total,1)
  assert.equal((await h.view({...q,model:'other',worktree:true})).report.total.total,0)
  await flush()
  assert.equal(h.updates.length,count)
  h.storage.set('language.v1','zh')
  await flush()
  assert.equal(h.last().text,'今日 12.35万 Token')
  assert.match(h.last().tooltip,/123,456 Token.*\n.*已归属.*\n.*截至/)
  await h.tracking({mode:'custom',day:'2025-03-10',rev:0})
  await flush()
  assert.equal(h.last().text,'今日 0 Token')
  await h.tracking({mode:'all',rev:1})
  await flush()
  assert.equal(h.last().text,'今日 12.35万 Token')
  assert.equal(h.runs.length,1)
  await h.view({refresh:true})
  await h.done(sample(123456789))
  assert.equal(h.last().text,'今日 1.23亿 Token')
  assert.ok(h.updates.every(u=>u.text.length<=64&&u.tooltip.length<=256))
})

test('unknown start, confirmed zero, auto locale and host errors are isolated from the panel',async t=>{
  const h=harness(t)
  await h.done({...sample(0),start:null})
  assert.match(h.last().tooltip,/First use date unavailable/)
  await h.tracking({mode:'all',rev:0})
  await flush()
  assert.equal(h.last().text,'Today 0 tokens')
  h.storage.set('language.v1','auto')
  await h.view({open:true,hostLocale:'zh-CN'})
  await h.done({...sample(91),start:null})
  assert.equal(h.last().text,'今日 91 Token')
  h.host.call=async()=>{throw Error('status unavailable')}
  await h.view({refresh:true})
  await h.done(sample(180))
  assert.equal((await h.view({range:7})).report.total.total,680) // All history still includes yesterday on the dashboard.
  h.stop()
  await h.tick(15*minute)
  assert.equal(h.runs.length,3)
})

test('local midnight and resume invalidate the old reading before a new pass finishes',async t=>{
  const h=harness(t,new Date(2025,2,9,23,59,58).getTime())
  await h.done(sample(55))
  await h.tick(1999)
  assert.equal(h.runs.length,1)
  await h.tick(1)
  assert.equal(h.runs.length,2)
  assert.match(h.last().text,/Pending/)
  assert.match(h.last().tooltip,/2025-03-10/)
  await h.done(sample(0))
  assert.equal(h.last().text,'Today 0 tokens')
  h.time.setTime(new Date(2025,10,2,23,59,59).getTime())
  await h.tick(0)
  assert.match(h.last().text,/Pending/)
  assert.equal(h.runs.length,3)
  const previous=sample(500)
  await h.tick(1000)
  await h.done(previous)
  assert.match(h.last().text,/Pending/)
  await h.tick(1)
  assert.equal(h.runs.length,4)
  await h.done(sample(78))
  assert.equal(h.last().text,'Today 78 tokens')
  assert.match(h.last().tooltip,/2025-11-03/)
})

for(const month of [2,10]){
  test('local day survives the daylight saving transition in month '+(month+1),async t=>{
    const start=new Date(2025,month,month===2?9:2,1,59,59).getTime()
    const h=harness(t,start)
    await h.done(sample(32))
    await h.tick(2000)
    assert.equal(h.runs.length,1)
    assert.equal(localDay(Date.now()),localDay(start))
    await h.tick(5*minute)
    await h.done(sample(33))
    assert.equal(h.last().text,'Today 33 tokens')
    assert.ok(h.last().tooltip.includes(localDay(start)))
  })
}

function rejectOnce(h){
  const send=h.host.call
  h.host.call=async(...args)=>{
    h.host.call=send
    throw Error('temporary status failure')
  }
}

test('retry a missed expiry while automatic scans are paused, without rescanning',async t=>{
  const h=harness(t)
  for(let i=0;i<3;i++){
    if(i)await h.view({refresh:true})
    await h.done({...sample(32),volatile:true})
  }
  assert.equal(h.last().text,'Today 32 tokens')
  assert.match(h.last().tooltip,/paused/)
  rejectOnce(h)
  await h.tick(10*minute)
  assert.equal(h.last().text,'Today 32 tokens')
  await h.tick(30000)
  assert.equal(h.last().text,'Today Pending')
  await h.tick(15*minute)
  assert.equal(h.runs.length,3)
})

test('retry a rejected start change from current storage, then stop retrying',async t=>{
  const h=harness(t)
  await h.done(sample(32))
  rejectOnce(h)
  assert.ok((await h.tracking({mode:'custom',day:'2025-03-10',rev:0})).ok)
  await flush()
  assert.equal(h.last().text,'Today 32 tokens')
  await h.tick(30000)
  assert.equal(h.last().text,'Today 0 tokens')
  const n=h.updates.length
  await h.tick(30000)
  assert.equal(h.updates.length,n)
  assert.equal(h.runs.length,1)
})

test('a retry reads the latest language and start, late failures do not replay stale values',async t=>{
  const h=harness(t)
  await h.done(sample(32))
  rejectOnce(h)
  await h.tracking({mode:'custom',day:'2025-03-10',rev:0})
  await flush()
  h.store.set('language.v1','zh')
  h.store.set('tracking.v1',{rev:2,mode:'all'})
  await h.tick(30000)
  assert.equal(h.last().text,'今日 32 Token')
  assert.match(h.last().tooltip,/全部历史记录/)
  const send=h.host.call
  let reject
  h.host.call=()=>new Promise((_,fail)=>{reject=fail})
  h.storage.set('language.v1','en')
  await flush()
  await h.tracking({mode:'custom',day:'2025-03-10',rev:2})
  h.host.call=send
  reject(Error('late rejection'))
  await flush()
  assert.equal(h.last().text,'Today 0 tokens')
  const count=h.updates.length
  await h.tick(30000)
  assert.deepEqual([h.updates.length,h.runs.length],[count,1])
})

test('stop releases the Disposable and cancels queued rebuilds, updates and timers',async t=>{
  const h=harness(t,Date.now(),true)
  await h.done(sample(32))
  await h.view({refresh:true})
  await h.view({rebuild:true})
  rejectOnce(h)
  h.storage.set('language.v1','zh')
  await flush()
  const n=h.updates.length,posts=h.posts.length
  h.stop()
  h.stop()
  h.storage.set('language.v1','en')
  await h.done(sample(99))
  await h.tick(20*minute)
  assert.deepEqual([h.storage.disposed,h.runs.length,h.updates.length,h.posts.length],[1,2,n,posts])
})

test('one scan at a time, one queued rebuild, stale timeout and bounded automatic retries',async t=>{
  const h=harness(t)
  await h.done(sample(65))
  await h.tick(5*minute)
  await Promise.all([h.view({refresh:true}),h.view({rebuild:true}),h.view({rebuild:true})])
  assert.equal(h.runs.length,2)
  await h.tick(6*minute)
  assert.match(h.last().text,/Pending/)
  await h.done(sample(67))
  assert.deepEqual(h.runs.map(r=>r.force),[false,false,true])
  for(const delay of [5,10,60]){
    h.runs.at(-1).reject(Error('bad source'))
    await flush()
    assert.match(h.last().tooltip,/Refresh failed/)
    await h.tick(delay*minute)
  }
  assert.equal(h.runs.length,5)
  assert.equal((await h.view({range:7})).report.total.total,67)
  await h.view({refresh:true})
  await h.done(sample(68))
  assert.equal(h.last().text,'Today 68 tokens')
  await h.tick(5*minute)
  assert.equal(h.runs.length,7)
  await h.done({...sample(69),stats:{DeepSeek:{failed:1}}})
  assert.match(h.last().text,/Pending/)
})
