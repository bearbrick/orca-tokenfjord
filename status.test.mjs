import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {connect} from './worker.mjs'
import {usageClient} from './cli.mjs'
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

function harness(t,now=new Date(2025,2,9,12).getTime(),disposable=false,openUsage=null){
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
  const commands=new Map()
  const stop=connect({host,storage,commands:{register:(k,v)=>{
    commands.set(k,v)
    return {dispose:()=>commands.delete(k)}
  }},panels:{handle:(k,v)=>handlers[k]=v,post:(...args)=>posts.push(args)}},
    opts=>new Promise((resolve,reject)=>runs.push({...opts,resolve,reject})),null,openUsage)
  t.after(stop)
  return {...handlers,commands,updates,runs,posts,storage,store,host,stop,time,last:()=>updates.at(-1),
    tick:async ms=>{time.tick(ms);await flush()},
    done:async s=>{runs.at(-1).resolve(s);await flush()}}
}

const profile='C:\\Mock profile',command='D:\\Orca & Co\\resources\\bin\\orca.exe'
const env={ORCA_CLI_COMMAND:command,ORCA_USER_DATA_PATH:profile,ORCA_ENVIRONMENT:'remote',ORCA_PAIRING_CODE:'private'}
const install=profile+'\\plugins\\bearbrick.tokenfjord\\'+'a'.repeat(64)
const success=pluginKey=>JSON.stringify({ok:true,result:{kind:'panel',pluginKey,panelId:'usage'}})

test('today uses the workspace command in every state, without a panel RPC, scan or filter edit',async t=>{
  const calls=[]
  const client=usageClient(manifest,{platform:'win32',root:install,env,run:(cmd,args,options,cb)=>{
    calls.push({cmd,args,options})
    cb(null,success('bearbrick.tokenfjord'))
  }})
  const h=harness(t,Date.now(),false,client)
  const {statusBarItems:[item],commands:[entry],panels:[panel]}=manifest.contributes
  assert.equal(item.id,'today')
  assert.equal(item.command,entry.id)
  assert.equal(entry.when,'workspace')
  assert.equal(entry.action,undefined)
  assert.equal(panel.id,'usage')
  assert.equal(panel.whenHidden,'keep')
  assert.match(item.tooltip,/打开统计面板.*Open dashboard/)
  const click=h.commands.get(item.command)
  assert.equal(h.openUsage,undefined)
  await flush()
  assert.equal(calls.length,0)
  assert.match(h.last().text,/Pending/)
  assert.match(h.last().tooltip,/Open dashboard/)
  await click({command:'other.exe',pluginKey:'other.plugin',panel:'editor',args:['--editor','x']})
  await h.done(sample(0))
  assert.equal(h.last().text,'Today 0 tokens')
  await click()
  h.storage.set('language.v1','zh')
  await h.tick(5*minute)
  await h.done(sample(65944100))
  assert.equal(h.last().text,'今日 6,594.41万 Token')
  assert.match(h.last().tooltip,/打开统计面板/)
  const prior=[...h.store],posts=h.posts.length
  await click()
  await click()
  assert.deepEqual([...h.store],prior)
  assert.equal(h.posts.length,posts)
  assert.equal(h.runs.length,2)
  assert.ok(h.runs.every(r=>r.background&&!r.force))
  assert.equal(calls.length,4)
  for(const {cmd,args,options} of calls){
    assert.equal(cmd,command)
    assert.deepEqual(args,['plugin','open','bearbrick.tokenfjord','--panel','usage','--environment','local','--json'])
    assert.deepEqual(options.env,{ORCA_USER_DATA_PATH:profile})
    assert.equal(options.shell,false)
    assert.equal(options.windowsHide,true)
    assert.ok(options.timeout>0&&options.timeout<30000)
    assert.ok(options.maxBuffer<=65536)
  }
})

test('open only the owning install, with the bundled launcher or the host resources on older Orca',async()=>{
  const calls=[]
  const run=(cmd,args,options,cb)=>{calls.push([cmd,args[2]]);cb(null,success(args[2]))}
  const old={ORCA_USER_DATA_PATH:profile,ORCA_APP_RESOURCES_PATH:'D:\\Orca & Co\\resources'}
  for(const [root,config] of [[install,old],[install.replace('bearbrick.','local.'),env],['D:\\src\\tokenfjord',env]]){
    assert.equal(await usageClient(manifest,{platform:'win32',root,env:config,run})(),true)
  }
  assert.deepEqual(calls,[[command,'bearbrick.tokenfjord'],[command,'local.tokenfjord'],[command,'local.tokenfjord']])
  const client=(root,config=env,m=manifest)=>usageClient(m,{platform:'win32',root,env:config,resources:null,run})
  for(const root of [install+'\\nested',install.slice(0,-1),install.replace('bearbrick','other'),
    install.replace(profile,'E:\\Elsewhere'),'relative'])assert.equal(client(root),null)
  for(const path of [undefined,'','orca','orca.exe','C:\\temp\\orca.cmd','D:\\other.exe']){
    assert.equal(client(install,{...env,ORCA_CLI_COMMAND:path}),null)
  }
  assert.equal(client(install,{ORCA_CLI_COMMAND:command}),null)
  assert.equal(client(install,env,{id:'other'}),null)
  assert.equal(client(install,env,{...manifest,publisher:'other'}),null)
})

test('coalesce presses, cancel on host abort and disable, release registration and ignore stale presses',async t=>{
  const calls=[]
  const h=harness(t,Date.now(),false,signal=>new Promise(resolve=>{
    calls.push(signal)
    signal.addEventListener('abort',()=>resolve(false),{once:true})
  }))
  const click=h.commands.get('openUsage'),host=new AbortController()
  const first=click(null,{signal:host.signal})
  await click()
  assert.equal(calls.length,1)
  host.abort()
  await first
  await click(null,{signal:host.signal})
  assert.equal(calls.length,1)
  const second=click()
  h.stop()
  await second
  await click()
  assert.equal(h.commands.size,0)
  assert.equal(calls.length,2)
  assert.ok(calls.every(signal=>signal.aborted))
})

test('failed CLI requests are sanitized, never retried automatically and recover on a new press',async t=>{
  const replies=[
    [Error('private'),JSON.stringify({ok:false,error:{code:'no_workspace'}})],
    [Error('ENOENT private')],[Error('timeout private')],[null,'private'],
    [null,success('local.tokenfjord')],[null,success('bearbrick.tokenfjord')]
  ]
  const client=usageClient(manifest,{platform:'win32',root:install,env,run:(_cmd,_args,_opts,cb)=>cb(...replies.shift())})
  const h=harness(t,Date.now(),false,client),click=h.commands.get('openUsage')
  for(let i=5;i>0;i--){
    await assert.rejects(click(),{message:'Open TokenFjord from the right sidebar.'})
    await h.tick(30000)
    assert.match(h.last().tooltip,/Retry or use the whale tail/)
    assert.equal(replies.length,i)
  }
  await click()
  await h.done(sample(42))
  assert.equal(h.last().text,'Today 42 tokens')
  assert.match(h.last().tooltip,/Open dashboard/)
})

test('a missing launcher leaves measurements and the regular panel available',async t=>{
  const h=harness(t)
  await assert.rejects(h.commands.get('openUsage')(),/right sidebar/)
  h.storage.set('language.v1','zh')
  await h.done(sample(42))
  assert.match(h.last().tooltip,/打开失败/)
  assert.equal((await h.view({range:7})).report.total.total,42)
})

test('Today includes local workspaces and excludes unowned DeepSeek counters',async t=>{
  const h=harness(t)
  await flush()
  const s=sample(444)
  s.members[0].type='workspace'
  s.dshUnassigned=[{day:localDay(s.at),n:2,total:256}]
  await h.done(s)
  assert.equal(h.last().text,'Today 444 tokens')
  const {report}=await h.view({range:'all'})
  assert.deepEqual(report.dshUnassigned,{n:2,total:256})
  assert.equal(report.total.total,444)
})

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
  assert.match(h.last().tooltip,/123,456 tokens.*\n.*attributed members\n.*As of/)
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
