import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {zstdCompressSync} from 'node:zlib'
import {resolveIndex,identity,loadData} from './identity.mjs'
import {incremental} from './incremental.mjs'
import {scan,firstDay,localDay,ledger} from './scan.mjs'
import {dshLog,dshDB} from './dsh.mjs'
import {labels} from './labels.mjs'
import {query} from './groups.mjs'
import {quote,rateId} from './pricing.mjs'
import {restoreCache,unpack,commit} from './cache.mjs'
import {watchToday} from './status.mjs'
import {annual} from './annual.mjs'
import {connect} from './worker.mjs'

const sid='synthetic-ID',cwd='C:/Synthetic-folder',ws='repo::'+cwd,owner=identity('project','test')
const session={sid,agent:'DeepSeek',chat:'synthetic-chat',host:'local',ws,kind:'git-worktree'}
const projects=[{id:'test',hostId:'local'}]
const workspaces=[{kind:'worktree',id:ws,path:cwd,projectId:'test',hostId:'local'}]
const index=resolveIndex({sessions:[session],projects,workspaces})
const at=new Date(2026,0,5,23,59,59).getTime(),later=at+2000,start=firstDay(at)
const route={kind:'model',provider:'deepseek-account',model:'deepseek-flash'}
const usage={inputTokens:100,outputTokens:20,cacheReadTokens:40,cacheWriteTokens:0,reasoningTokens:12,totalTokens:160}
const msg=(seq,time=at,u=usage,source=route)=>({type:'assistant/message',seq,time,data:{turn:0,step:seq,usage:u,
  message:{source,content:'Synthetic-private'},stream:[{type:'chunk',chunk:{type:'usage',usage}}]}})
const header={id:sid,cwd,type:'session',version:4,isSeeded:false}
const line=x=>JSON.stringify(x)+'\n'
function setup(t){
  const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'tf-dsh-'))
  t.after(()=>temp.remove())
  const home=temp.path,root=path.join(home,'host'),dir=path.join(home,'cache'),env={}
  const options={home,root,dir,env,index},base=path.join(home,'.dsh/sessions')
  const file=(name='test',plain=false)=>{
    const p=path.join(base,name,sid)
    fs.mkdirSync(p,{recursive:true})
    return path.join(p,'session.v4.jsonl'+(plain?'':'.zstd'))
  }
  const put=(...events)=>fs.writeFileSync(file(),Buffer.concat([header,...events].map(x=>zstdCompressSync(line(x)))))
  const run=(extra={})=>incremental({...options,...extra})
  return {home,options,base,file,put,run}
}

test('dsh v4 · concatenated frames, local midnight, grouping, source isolation, cold and warm snapshots',async t=>{
  const {put,file,run,options}=setup(t)
  put(msg(0))
  const first=await run()
  assert.equal(first.rows.length,1)
  const {input,output,cache,reason,total}=first.rows[0]
  assert.deepEqual({input,output,cache,reason,total},{input:140,output:20,cache:40,reason:12,total:160})
  fs.appendFileSync(file(),zstdCompressSync(line(msg(1,later,usage,null))))
  fs.writeFileSync(file('mirror',true),line(header)+line(msg(0)))
  const second=await run(),metrics={}
  const hot=await run({metrics}),cold=await run({force:true}),ref=await scan(options)
  assert.equal(metrics.hits,2)
  assert.deepEqual(hot.rows,second.rows)
  assert.deepEqual(hot.rows,cold.rows)
  const view=s=>s.rows.map(r=>[r.day,r.owner,r.wt,r.agent,r.model,r.input,r.output,r.reason,r.cache,r.write,quote(r)])
  assert.deepEqual(view(ref),view(hot))
  assert.deepEqual(hot.rows.map(r=>r.model),['模型未知','deepseek-flash'])
  const state={rev:1,folders:[{id:'g-a',name:'Group',keys:[owner]}]}
  const rows=[...hot.rows,{...hot.rows[1],agent:'OpenCode',cost:.05}]
  const get=q=>query({rows,start,members:hot.members},state,{range:'all',scope:'g-a',...q})
  assert.deepEqual(get().days.map(b=>b.total).sort(),[160,320])
  assert.equal(get({agent:'DeepSeek',worktree:true}).total.total,320)
  assert.equal(get({agent:'OpenCode',model:'deepseek-flash'}).total.nano,50000000)
  assert.equal(get({agent:'DeepSeek',model:'模型未知'}).total.unpriced,160)
  assert.equal(get({range:'custom',from:localDay(later),to:localDay(later)}).total.total,160)
  assert.equal(get().parts[0].total,480)
  for(const {buf} of restoreCache(options.dir).blocks.values())
    assert.doesNotMatch(JSON.stringify(unpack(buf)),/synthetic|C:|\.zstd/i)
  // An exact path or a different agent's native ID is insufficient for dsh.
  const other=resolveIndex({projects,workspaces,sessions:[{...session,agent:'OpenCode'}]})
  assert.equal((await run({index:other})).rows.length,0)
})

test('dsh · inherited cut, last usage sample, retries and invalid evidence',async t=>{
  const {file,run}=setup(t)
  const attempt={type:'assistant/attempt',seq:2,time:at,data:{turn:1,step:1,stream:[
    {type:'chunk',chunk:{type:'usage',usage:{}}},{type:'chunk',chunk:{type:'usage',usage}}]}}
  const retry={type:'llm/retry-started',seq:3,time:at,data:{turn:1,step:1}}
  const final=msg(4)
  Object.assign(final.data,{turn:1,step:1})
  const all=[{...header,isSeeded:true},msg(0),{type:'session/end-seed',seq:1,data:{inherited:true}},attempt,retry,final,
    msg(5,0),msg(6,at,{...usage,totalTokens:161}),msg(7,at,{...usage,reasoningTokens:21}),
    msg(8,at,{...usage,inputTokens:-1}),msg(9,at,{...usage,outputTokens:2**53}),
    msg(10,at,{...usage,cacheWriteTokens:undefined,cacheReadTokens:undefined})]
  const write=()=>fs.writeFileSync(file('a',true),all.map(line).join(''))
  write()
  const s=await run()
  assert.equal(s.rows.length,3)
  assert.equal(s.rows.filter(r=>r.model==='模型未知').length,1)
  assert.ok(s.dshLimited)
  assert.equal(quote(s.rows.find(r=>r.write===null)).unpriced,160)
  all[4]={type:'step/start',seq:3}
  write()
  assert.equal((await run()).rows.length,2)
  all[2].data.inherited=false
  write()
  assert.equal((await run()).rows.length,0)
})

function sqlite(base,events){
  fs.mkdirSync(path.join(base,'.segments'),{recursive:true})
  const file=path.join(base,'.segments/sessions.sqlite'),db=new DatabaseSync(file)
  try{
    db.exec(`PRAGMA application_id=0x44535043; PRAGMA user_version=3;
      CREATE TABLE derivations(name,version,cursor);INSERT INTO derivations VALUES('llm_calls',1,null);
      CREATE TABLE sessions(session_id,head_segment_id,inherited_count);
      INSERT INTO sessions VALUES('synthetic-ID',1,0),('fork',2,1);
      CREATE TABLE segment_paths(segment_id,member_id,end_seq);
      INSERT INTO segment_paths VALUES(1,1,100),(2,1,1);
      CREATE TABLE events(segment_id,seq,type,time,codec,data);
      CREATE TABLE llm_calls(segment_id,seq,time,provider,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,turn,step);`)
    for(const {seq,type,time,data} of events){
      db.prepare('INSERT INTO events VALUES(1,?,?,?,0,?)').run(seq,type,time,JSON.stringify(data))
      if(type!=='assistant/message'&&type!=='compaction/summary')continue
      const {provider,model}=data.message?.source??data,u=data.usage
      db.prepare('INSERT INTO llm_calls VALUES(1,?,?,?,?,?,?,?,?,?,?,?)').run(seq,time,provider,model,
        u.inputTokens,u.outputTokens,u.cacheReadTokens,u.cacheWriteTokens,u.reasoningTokens??null,data.turn??null,data.step??null)
    }
  }finally{db.close()}
  return file
}

test('dsh · SQLite derived rows exclude fork history and collapse v4 migration duplicates',async t=>{
  const {base,put,run}=setup(t)
  put(msg(0))
  sqlite(base,[msg(0),{type:'compaction/summary',seq:1,time:later,data:{
    provider:'deepseek-official',model:'deepseek-v4-pro',usage:{inputTokens:10,outputTokens:5,cacheReadTokens:0,cacheWriteTokens:0}}}])
  const s=await run()
  assert.equal(s.stats.DeepSeek.sessions,1)
  assert.deepEqual(s.rows.map(r=>r.total),[15,160])
  assert.deepEqual((await run()).rows,s.rows)
  put(msg(0,at,{...usage,inputTokens:99,totalTokens:159}))
  assert.deepEqual((await run()).rows.map(r=>r.total),[15])
})

// The two settlements straddle local midnight on a weekend. Only a matching
// retry-started makes both billable. Keep expected prices independent of quote().
const midnight=new Date(2026,0,10,23,59,59).getTime()
const initial=msg(0,midnight)
const attempt={...initial,type:'assistant/attempt',data:{turn:0,step:0,stream:initial.data.stream}}
const retry={type:'llm/retry-started',seq:1,time:midnight+1000,data:{turn:0,step:0}}
const update=(seq=1,turn=0,step=0)=>{
  const row=msg(seq,midnight+2000,{...usage,inputTokens:120,totalTokens:180})
  return {...row,data:{...row.data,turn,step}}
}
function checkDays(rows,both=false){
  const get=day=>query({rows,start,members:index.members},null,
    {agent:'DeepSeek',...(day?{range:'custom',from:day,to:day}:{range:'all'})}).total
  const counts=t=>[t.total,t.nano,t.n]
  assert.deepEqual(counts(get()),both?[340,57240,2]:[180,30120,1])
  assert.deepEqual(counts(get(localDay(midnight))),both?[160,27120,1]:[0,0,0])
  assert.deepEqual(counts(get(localDay(midnight+2000))),[180,30120,1])
}
for(const first of [initial,attempt])for(const plainFirst of [true,false]){
  test('dsh · stale '+first.type+' mirror, plain first = '+plainFirst,async t=>{
    const {file,put,run,options}=setup(t)
    const plain=file(plainFirst?'a':'z',true)
    fs.writeFileSync(plain,line(header)+line(first))
    put(first)
    assert.equal((await run()).rows[0].total,160)
    fs.appendFileSync(file(),zstdCompressSync(line(update())))
    const metrics={}
    checkDays((await run({metrics})).rows)
    assert.equal(metrics.hits,1)
    let published
    checkDays((await run({warm:s=>{published=s}})).rows)
    checkDays(published.rows)
    checkDays((await run({force:true})).rows)
    checkDays((await scan(options)).rows)
    const old=restoreCache(options.dir)
    for(const block of old.blocks.values()){
      assert.doesNotMatch(JSON.stringify(unpack(block.buf)),/synthetic|C:|\.zstd/i)
      block.stamp.length=4 // pre-fix log stamp
    }
    commit(options.dir,old.blocks,old.at)
    published=null
    checkDays((await run({metrics,warm:s=>{published=s}})).rows)
    assert.equal(published,null)
    assert.equal(metrics.hits,0)
  })
}
for(const [name,events,both] of [
  ['replacement',[initial,update()],false],
  ['retry',[initial,retry,update(2)],true],
  ['unrelated retry',[initial,{...retry,data:{turn:1,step:0}},update(2)],false],
  ['different turn',[initial,update(1,1)],true],
  ['different step',[initial,update(1,0,1)],true],
  ['stream attempt',[attempt,update()],false]
]){
  test('dsh · SQLite and mixed logs in either order · '+name,async t=>{
    const {base,run,put,file,options}=setup(t)
    const dbFile=sqlite(base,events)
    checkDays((await run()).rows,both)
    put(events[0])
    checkDays((await run()).rows,both)
    checkDays((await run()).rows,both)
    checkDays((await run({force:true})).rows,both)
    const db=new DatabaseSync(dbFile,{readOnly:true})
    try{
      for(const reverse of [true,false]){
        const {emit,finish}=ledger(()=>{})
        const log=()=>dshLog(file(),emit,()=>{},labels)
        if(reverse)await log()
        dshDB(db,emit,()=>{},labels)
        if(!reverse)await log()
        checkDays(finish(index),both)
      }
    }finally{db.close()}
    put(...events)
    checkDays((await scan(options)).rows,both)
    checkDays((await run()).rows,both)
  })
}

test('dsh · a matching SQLite retry separates a log attempt, missing evidence does not',async t=>{
  const {base,run,put,options}=setup(t)
  put(attempt)
  const file=sqlite(base,[attempt,retry,update(2)])
  const s=await run()
  assert.deepEqual(s.rows.map(r=>[r.total,r.model]),[[180,'deepseek-flash'],[160,'模型未知']])
  const db=new DatabaseSync(file)
  try{db.exec("UPDATE events SET data='{}' WHERE seq=1")}finally{db.close()}
  const changed=await run()
  checkDays(changed.rows)
  assert.ok(changed.issues.some(x=>x.kind.includes('结算缺少轮次')))
  for(const {buf} of restoreCache(options.dir).blocks.values())
    assert.doesNotMatch(JSON.stringify(unpack(buf)),/synthetic|C:|\.zstd|content|stream/i)
})

test('dsh · exact USD nanodollars, UTC boundaries, holidays, weekends, unsupported routes and writes',()=>{
  const row={...route,agent:'DeepSeek',input:140,output:20,reason:12,cache:40,write:0,total:160}
  const price=(time,more={})=>quote({...row,at:Date.parse(time+'Z'),...more})
  // 100*150 + 40*3 + 20*600 = 27120 nano USD.
  for(const h of ['00:59','04:00','05:59','10:00'])assert.equal(price('2026-12-21T'+h).nano,27120)
  for(const h of ['01:00','03:59','06:00','09:59'])assert.equal(price('2026-12-21T'+h).nano,54240)
  for(const d of ['2026-10-01','2026-12-27','2027-06-09'])assert.equal(price(d+'T01:05').nano,27120)
  assert.equal(price('2026-12-21T07:00',{model:'deepseek-v4-pro',provider:'deepseek-official'}).nano,212960)
  for(const more of [{write:1},{provider:'custom'},{model:'deepseek-flash-b'},{agent:'OpenCode'}])
    assert.equal(price('2026-12-21T07:00',more).unpriced,160)
  assert.equal(price('2028-01-04T01:00').unpriced,160)
})

test('dsh · worker persists route-specific prices and masks unsafe labels',async t=>{
  const {put,run,options}=setup(t)
  put(msg(0,at,{...usage,cacheWriteTokens:10,totalTokens:170},{...route,model:'custom'}),
    msg(1,at,usage,{...route,model:'sk-SYNTHETIC',provider:'secret-PRIVATE'}))
  const s=await run(),api={},map=new Map()
  for(const {buf} of restoreCache(options.dir).blocks.values())
    assert.doesNotMatch(JSON.stringify(unpack(buf)),/synthetic|secret-private/i)
  connect({panels:{handle:(name,fn)=>api[name]=fn},storage:{get:k=>map.get(k),set:(k,v)=>map.set(k,v)}},async()=>({...s,start}))
  await api.view()
  await new Promise(resolve=>setImmediate(resolve))
  const id=rateId(s.rows[0])
  assert.ok((await api.rate({id,rev:0,rates:[1,.5,2,3]})).ok)
  const {report}=await api.view({range:'all'})
  assert.equal(report.total.nano,190000)
  assert.equal(report.total.unpriced,160)
})

test('dsh · ACP handle projection, one local owner only, across projects and bots',async t=>{
  const {put,run,options}=setup(t)
  put(msg(0))
  fs.mkdirSync(options.root)
  const db=new DatabaseSync(path.join(options.root,'agent-session-domain.db'))
  try{
    db.exec('create table agent_session_records(session_id,record_json)')
    const put=db.prepare('insert into agent_session_records values(?,?)')
    for(const host of ['local','remote']){
      put.run('chat-'+host,JSON.stringify({location:{workspaceId:ws,workspaceKind:'git-worktree',executionHostId:host},
        providerHandleChain:[{handle:{agent:'dsh',nativeId:sid}}]}))
    }
  }finally{db.close()}
  const {sessions}=await loadData(DatabaseSync,options.root,null,()=>{})
  assert.equal(sessions.find(s=>s.host==='local').agent,'DeepSeek')
  const check=(sessions,bots=[])=>run({index:resolveIndex({projects,workspaces,sessions,bots})})
  assert.equal((await check(sessions)).rows[0].owner,owner)
  const bot={id:'helper',name:'Helper',hostId:'local',chatSessionId:'chat-local'}
  assert.equal((await check(sessions,[bot])).rows[0].owner,identity('bot','helper'))
  assert.equal((await check([...sessions,session],[bot])).rows.length,0)
  assert.equal((await check(sessions.filter(s=>s.host==='remote'))).rows.length,0)
})

for(const expected of [189,160]){
  test('worker · unreadable dsh directory pauses '+expected+' tokens and keeps the last good snapshot',async t=>{
    const {home,base,put,run,options,file:log}=setup(t)
    const now=new Date(2025,2,9,12).getTime()
    t.mock.timers.enable({apis:['Date'],now})
    put(msg(0,now))
    const other=path.join(home,'.claude/projects')
    if(expected===189){
      fs.mkdirSync(other,{recursive:true})
      fs.writeFileSync(path.join(other,'sample.jsonl'),line({type:'assistant',sessionId:'other',cwd,
        timestamp:new Date(now).toISOString(),message:{id:'one',model:'demo',usage:{input_tokens:27,output_tokens:2}}}))
    }
    let denied
    const list=fs.readdirSync
    t.mock.method(fs,'readdirSync',(dir,...args)=>{
      if(dir===denied)throw Object.assign(Error('denied'),{code:'EACCES'})
      return list(dir,...args)
    })
    const stat=fs.statSync
    t.mock.method(fs,'statSync',(file,...args)=>{
      if(file===denied)throw Object.assign(Error('denied'),{code:'EACCES'})
      return stat(file,...args)
    })
    const api={},updates=[],storage=new Map([['language.v1','en'],['localSince.v1',firstDay(now)]])
    const stop=connect({panels:{handle:(k,f)=>api[k]=f},storage,host:{call:async(k,v)=>updates.push(v.text)}},run)
    t.after(stop)
    async function read(refresh=false){
      let v=await api.view({range:7,refresh})
      for(let i=0;v.running&&i<300;i++){
        await new Promise(resolve=>setTimeout(resolve,5))
        v=await api.view({range:7})
      }
      assert.equal(v.running,false)
      await new Promise(resolve=>setImmediate(resolve))
      return v
    }
    const first=await read()
    assert.equal(first.report.total.total,expected)
    assert.equal(updates.at(-1),'Today '+expected+' tokens')
    const file=path.join(options.dir,'usage-v1.bin'),bytes=fs.readFileSync(file)
    let lastGood=now
    for(const target of expected===189?[base,other,log()]:[base]){
      denied=target
      t.mock.timers.tick(1000)
      for(let i=0;i<2;i++){
        const v=await read(true)
        assert.equal(updates.at(-1),'Today Pending')
        assert.ok(v.failed)
        assert.equal(v.at,lastGood)
        assert.equal(v.report.total.total,expected)
        assert.deepEqual(fs.readFileSync(file),bytes)
      }
      denied=null
      const recovered=await read(true)
      assert.equal(recovered.failed,false)
      lastGood+=1000
      assert.equal(recovered.at,lastGood)
      assert.equal(recovered.report.total.total,expected)
      assert.equal(updates.at(-1),'Today '+expected+' tokens')
    }
  })
}

test('resident cache · a missing or unattributed source is distinct from an inaccessible directory',async t=>{
  const {base,run,put}=setup(t)
  const opts={resident:{},background:true,index:resolveIndex({projects,workspaces})}
  const empty=await run(opts)
  assert.equal(empty.rows.length,0)
  const list=fs.readdirSync
  const denied=t.mock.method(fs,'readdirSync',(dir,...args)=>{
    if(dir===base)throw Object.assign(Error('denied'),{code:'EACCES'})
    return list(dir,...args)
  })
  await assert.rejects(run(opts),/incomplete index/)
  denied.mock.restore()
  assert.equal((await run(opts)).rows,empty.rows)
  put(msg(0))
  const unmatched=await run(opts)
  assert.equal(unmatched.rows.length,0)
  assert.ok(unmatched.dshLimited)
  assert.equal(unmatched.stats.DeepSeek.failed,0)
})

test('dsh · unsupported generation or damaged archive surfaces a gap without losing unrelated usage',async t=>{
  const {file,put,run}=setup(t)
  put(msg(0))
  fs.writeFileSync(file('broken'),'not zstd')
  const newer=path.join(path.dirname(file('next')),'session.v5.jsonl')
  fs.writeFileSync(newer,'')
  const data=await run()
  assert.ok(data.dshLimited)
  assert.equal(data.rows.length,1)
  assert.equal(data.stats.DeepSeek.failed,1)
  assert.ok(data.issues.some(i=>i.kind.includes('不支持')))
  fs.unlinkSync(newer)
  fs.writeFileSync(file('broken'),zstdCompressSync(line(header)+line(msg(0))))
  const recovered=await run()
  assert.equal(recovered.rows.length,1)
  assert.ok(!recovered.dshLimited)
  assert.equal(recovered.stats.DeepSeek.failed,0)
})

// A workspace claim is independent of bot ownership and cannot match by path.
test('folder identities require complete local evidence, preserve bots and reject ambiguous claims',()=>{
  const f={id:'plain',name:'Example',creator:'host',executionHostId:'local',connectionId:null,folderPath:cwd}
  const s={...session,ws:'folder:plain',kind:'folder'}
  const data={sessions:[s],folders:[f]},key=identity('workspace',s.ws)
  const ownerOf=options=>resolveIndex({...data,...options}).resolve({...s,cwd}).owner
  assert.equal(ownerOf({}),key)
  const marked={botChats:[s.chat],sessions:[{...s,context:true}]}
  assert.equal(ownerOf(marked),null)
  assert.equal(ownerOf({...marked,ownerChats:[s.chat]}),key)
  for(const change of [{partial:true},{incomplete:true},{workers:[s.chat]},
    {folders:[f,f]},{folders:[{...f,connectionId:'ssh'}]},{folders:[{...f,hostId:'ssh'}]},
    {folders:[{...f,creator:'bot'}]},{folders:[{...f,botId:'deleted'}]},
    {folderClaims:[{...s,chat:'old',context:true,sid:null}]},{sessions:[{...s,kind:'git-worktree'}]},
    {sessions:[{...s,host:'remote'}]},{sessions:[s,{...s,chat:'other',host:'remote',ws:'other'}]},
    {sessions:[s,{...s,chat:'other',ws:'folder:other'}]},
    {workspaces:[{id:s.ws,kind:'folder',hostId:'remote'}]},
    {bots:[{id:'foreign',hostId:'ssh',folderWorkspaceId:f.id}]},
    {sessions:[s,{...s,chat:'retired',context:true,sid:'other'}]}])
    assert.equal(ownerOf(change),null,JSON.stringify(change))
  const bot={id:'active',hostId:'local',folderWorkspaceId:f.id}
  assert.equal(ownerOf({...marked,ownerChats:[s.chat],bots:[bot]}),identity('bot','active'))
  assert.equal(ownerOf({bots:[bot]}),null)
  assert.equal(resolveIndex(data).resolve({...s,sid:'missing',cwd}).owner,null)
})

test('folder owner-only projection reassigns cached events without a rebuild, gaps stay out of totals',async t=>{
  const {put,options,run,file}=setup(t)
  const folder='folder:desk',member=identity('workspace',folder)
  const orphan={...header,id:'unmapped'}
  put(msg(0),msg(1,later))
  fs.writeFileSync(file('other',true),line(orphan)+line(msg(0))+line(msg(1,later)))
  fs.writeFileSync(file('copy',true),line(orphan)+line(msg(0)))
  const {root}=options
  function database(name,fill){
    const target=path.join(root,name)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    const db=new DatabaseSync(target)
    try{fill(db)}finally{db.close()}
  }
  database('profiles/local-default/profile-state.db',db=>{
    db.exec('create table profile_state_documents(domain,payload);create table profile_state_document_parts(domain,part_key,payload)')
    const row=db.prepare('insert into profile_state_documents values(?,?)')
    row.run('bots','[]')
    row.run('folderWorkspaces',JSON.stringify([{id:'desk',executionHostId:'local',connectionId:null,name:'Example',creatorProvenance:{kind:'host'}}]))
  })
  database('agent-session-domain.db',db=>{
    db.exec('create table agent_session_records(session_id,record_json)')
    const insert=db.prepare('insert into agent_session_records values(?,?)')
    const handle={agent:'dsh',transport:'acp',nativeId:sid}
    insert.run('test',JSON.stringify({location:{workspaceKind:'folder',workspaceId:folder,executionHostId:'local'},
      botContextKeys:{},providerHandleChain:[{handle},{handle},{handle:{agent:'dsh',threadId:orphan.id}},
        {handle:{agent:'dsh',transport:'invalid',nativeId:orphan.id}}]}))
  })
  database('orchestration.db',db=>{
    db.exec('create table dispatch_contexts(assignee_orca_session_id); create table bot_conversation_acts_for(session_id,acts_for,triggered_by,list_holder,automation_id)')
    db.prepare('insert into bot_conversation_acts_for values(?,?,null,null,null)').run('test','[{"kind":"bot"}]')
  })
  const opts={index:undefined},metrics={}
  const before=await run(opts)
  assert.equal(before.rows.length,0)
  assert.equal(before.dshUnassigned.reduce((n,b)=>n+b.n,0),4)
  database('orchestration.db',db=>db.prepare('update bot_conversation_acts_for set acts_for=?').run('[{"kind":"owner"}]'))
  let warm
  const hot=await run({...opts,metrics,warm:s=>{warm=s}})
  assert.equal(metrics.hits,3)
  const cold=await run({...opts,force:true}),reference=await scan({...options,...opts})
  const state={rev:1,folders:[{id:'g-1',name:'Workspace',keys:[member]}]}
  for(const snapshot of [hot,warm,cold,reference]){
    const report=(q={},tracking)=>query({...snapshot,start},state,{range:'all',...q},Date.now(),undefined,tracking)
    const all=report({scope:'g-1'})
    assert.deepEqual(all.dshUnassigned,{n:2,total:320})
    assert.deepEqual([all.total.total,all.global.total,all.total.n,all.detail.length,all.pricing[0].n],[320,320,2,2,2])
    assert.ok(all.detail.every(r=>r.owner===member))
    assert.equal(report({worktree:true}).total.total,0)
    assert.deepEqual(report({worktree:true,agent:'OpenCode'}).dshUnassigned,all.dshUnassigned)
    assert.deepEqual(report({range:'custom',from:start.day,to:start.day}).dshUnassigned,{n:1,total:160})
    assert.deepEqual(report({},{mode:'custom',day:localDay(later)}).dshUnassigned,{n:1,total:160})
    assert.equal(query({...snapshot,start:null},null,{range:'all'}).dshUnassigned,null)
  }
  assert.deepEqual(hot.rows,cold.rows)
  assert.deepEqual(hot.rows,warm.rows)
  assert.ok(hot.rows.every(r=>r.wt===false))
  assert.ok(hot.dshUnassigned.every(bin=>Object.keys(bin).sort().join()==='day,n,total'))
  for(const {buf} of restoreCache(options.dir).blocks.values())
    assert.doesNotMatch(JSON.stringify(unpack(buf)),/folder:desk|Example|unmapped|synthetic/i)
})

test('dsh · interleaved replay replaces its own slot unless a real retry separates it',async t=>{
  const {put,run,file}=setup(t)
  const other=update(1,0,1)
  fs.writeFileSync(file('copy',true),line(header)+line(attempt)+line(other))
  for(const retrying of [false,true]){
    put(attempt,other,...(retrying?[{...retry,seq:2}]:[]),update(retrying?3:2))
    const snap=await run()
    assert.deepEqual(snap.rows.map(r=>r.total).sort(),retrying?[160,180,180]:[180,180])
    assert.deepEqual((await run({force:true})).rows,snap.rows)
  }
})

test('dsh · compressed and unversioned names require v4 evidence and share one ledger',async t=>{
  const {file,run}=setup(t)
  const dir=path.dirname(file())
  fs.writeFileSync(path.join(dir,'session.jsonl.zst'),zstdCompressSync(line(header)+line(msg(0))))
  fs.writeFileSync(path.join(dir,'session.v4.jsonl.zst'),zstdCompressSync(line(header)+line(msg(0))+line(msg(1))))
  fs.writeFileSync(path.join(dir,'session.jsonl'),line({...header,id:'unknown',version:3})+line(msg(0)))
  const snap=await run()
  assert.equal(snap.stats.DeepSeek.files,3)
  assert.equal(snap.rows.length,2)
  assert.equal(snap.dshUnassigned.length,0)
  assert.ok(snap.issues.some(x=>x.kind.includes('会话格式')))
})

function folderFixture(t){
  const {put,options,run}=setup(t)
  const {root}=options
  const folder={id:'x',name:'Local',folderPath:cwd,creatorProvenance:{kind:'host'},projectGroupId:'g',connectionId:null}
  const group={id:'g',connectionId:null},bot={id:'b',hostId:'local',folderWorkspaceId:'home',chatSessionId:'primary'}
  const handover={installationId:'here',botId:'b',how:'handed-over'}
  const api={id:'folder:x',kind:'folder',hostId:null,projectId:null,path:cwd}
  put(msg(0,Date.now(),{...usage,inputTokens:273,totalTokens:333}))
  function db(name,fn){
    const file=path.join(root,name)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    const handle=new DatabaseSync(file)
    try{fn(handle)}finally{handle.close()}
  }
  function profile(f=folder,g=group,b=bot,repos=[{id:'repo',projectGroupId:'g'}],extraGroups=[]){
    db('profiles/local-default/profile-state.db',d=>{
      d.exec('create table if not exists profile_state_documents(domain primary key,payload);create table if not exists profile_state_document_parts(domain,part_key,payload)')
      const insert=d.prepare('insert or replace into profile_state_documents values(?,?)')
      if(repos===null)d.exec("delete from profile_state_documents where domain='repos'")
      for(const [k,rows] of Object.entries({folderWorkspaces:[f],projectGroups:[g,...extraGroups],bots:[b],...(repos===null?{}:{repos}),
        projectHostSetups:repos?.some(r=>r.id==='repo')?[{repoId:'repo',hostId:'local'}]:[]}))
        insert.run(k,JSON.stringify(rows))
    })
  }
  profile({...folder,executionHostId:'local'})
  fs.writeFileSync(path.join(root,'host-installation.json'),JSON.stringify({installationId:'here'}))
  db('agent-session-domain.db',d=>{
    d.exec('create table agent_session_records(session_id,record_json)')
    const handle={agent:'dsh',transport:'acp',nativeId:sid}
    d.prepare('insert into agent_session_records values(?,?)').run('chat',JSON.stringify({
      location:{workspaceId:api.id,workspaceKind:'folder',executionHostId:'local'},
      providerHandleChain:[{handle},{handle}]}))
  })
  db('orchestration.db',d=>{
    d.exec('create table dispatch_contexts(assignee_orca_session_id);create table bot_conversation_acts_for(session_id,acts_for,triggered_by,list_holder,automation_id)')
    d.prepare('insert into bot_conversation_acts_for values(?,?,null,null,null)').run('chat','[{"kind":"owner"}]')
  })
  const index=undefined,resident={}
  async function pass(mode='full',row=api,extra={}){
    const host={call:async key=>{
      if(key==='project.list')return {projects:[]}
      if(mode==='failed')throw Error('offline')
      if(mode==='truncated')return {truncated:true,workspaces:Array.from({length:500},(_,i)=>({...api,id:'folder:other-'+i}))}
      return {workspaces:[row]}
    }}
    return run({host,index,resident,...extra})
  }
  async function verify(expected=null,mode='full',row=api){
    let warm
    const metrics={},snap=await pass(mode,row,{metrics,warm:s=>{warm=s}})
    assert.equal(metrics.hits,1)
    const residentSnap=await pass(mode,row,{background:true})
    const cold=await pass(mode,row,{force:true})
    for(const s of [warm,snap,residentSnap,cold]){
      assert.deepEqual(s.rows.map(r=>r.owner),expected?[expected]:[],mode)
      const result=query(s,null,{range:'all'},Date.now(),undefined,{mode:'all'})
      assert.deepEqual(result.dshUnassigned,expected?{n:0,total:0}:{n:1,total:333})
      assert.equal(result.total.total,expected?333:0)
      assert.equal(result.detail.length,expected?1:0)
      assert.equal(result.pricing.length,expected?1:0)
      assert.equal(result.total.nano>0,!!expected)
      assert.equal(result.total.nano,expected?quote(s.rows[0]).nano:0)
      const card=annual(s,{mode:'all'},{list:[]},s.at)
      assert.equal(expected?card.card.total:card.state,expected?333:'empty')
    }
    let last
    const bar=watchToday({storage:{get:()=> 'en'},host:{call:(_,item)=>{last=item}}},()=>{},()=>({mode:'all'}))
    try{
      bar.begin()
      bar.finish(snap,false)
      await new Promise(resolve=>setImmediate(resolve))
      assert.equal(last.text,expected?'Today 333 tokens':'Today 0 tokens')
    }finally{bar.stop()}
  }
  return {folder,group,bot,handover,api,profile,pass,verify}
}

test('folder handover never assigns an owner-only historical chat to the ordinary folder',async t=>{
  const {folder,bot,handover,profile,pass,verify}=folderFixture(t)
  const handed={...folder,executionHostId:'local',botOwner:handover}
  assert.equal((await pass()).rows[0].owner,identity('workspace','folder:x'))
  profile(handed)
  await verify()
  profile(handed,undefined,{...bot,chatSessionId:'chat'})
  await verify(identity('bot','b'))
  for(const claim of [{...handover,botId:'deleted'},{...handover,installationId:'other'},
    {...handover,released:true},{...handover,how:'unknown'},{}]){
    profile({...handed,botOwner:claim},undefined,{...bot,chatSessionId:'chat'})
    await verify()
  }
})

for(const mode of ['full','truncated','failed']){
  test('folder execution host overrides a historical local handle · '+mode,async t=>{
    const {folder,group,profile,pass,verify,api}=folderFixture(t)
    const member=identity('workspace',api.id)
    assert.equal((await pass(mode)).rows[0].owner,member)
    profile({...folder,executionHostId:'ssh:lab'})
    await verify(null,mode)
    profile(folder,{...group,connectionId:'lab'})
    await verify(null,mode)
    profile(folder,{...group,executionHostId:'ssh:lab'})
    await verify(null,mode)
    profile(folder,{...group,executionHostId:'local'})
    await verify(member,mode)
    profile({...folder,projectGroupId:'missing'})
    await verify(null,mode)
    profile(folder,group,undefined,[{id:'remote',projectGroupId:'g',connectionId:'lab'}])
    await verify(null,mode)
    profile(folder,group,undefined,null)
    await verify(null,mode)
    profile({...folder,connectionId:undefined})
    await verify(null,mode)
    profile(folder)
    await verify(member,mode)
    if(mode==='full'){
      await verify(null,mode,{...api,hostId:'ssh:lab'})
      await verify(member,mode,{...api,hostId:'local',projectId:undefined})
      await verify(null,mode,{...api,projectId:'conflict'})
      profile({...folder,connectionId:undefined})
      await verify(member,mode,{...api,hostId:'local'})
    }
  })
  for(const primary of [false,true])for(const empty of [true,false]){
    test('default host · '+(primary?'Bot primary':'folder')+' · '+(empty?'empty':'unrelated SSH')+' · '+mode,async t=>{
      const {folder,group,bot,profile,pass,verify,api}=folderFixture(t)
      const b=primary?{...bot,chatSessionId:'chat',folderWorkspaceId:folder.id}:bot
      const member=primary?identity('bot',b.id):identity('workspace',api.id)
      const local={id:'repo',projectGroupId:group.id,path:cwd+'/local',connectionId:null}
      const remote={id:'ssh',projectGroupId:'other',path:cwd+'-other/repo',connectionId:'lab'}
      const groups=[{id:'other',connectionId:'lab'}]
      profile(folder,group,b,[local],groups)
      assert.equal((await pass(mode)).rows[0].owner,member)
      profile(folder,group,b,empty?[]:[local,remote],groups)
      await verify(member,mode)
      profile(folder,group,b,empty?null:[remote],groups)
      await verify(empty?null:member,mode)
      profile(folder,group,b,[{...remote,projectGroupId:'g'}])
      await verify(null,mode)
    })
  }
}

test('default host uses descendant groups before path scope, without inferring ownership',async t=>{
  const {folder,group,bot,handover,profile,pass,verify,api}=folderFixture(t)
  const member=identity('workspace',api.id)
  const children=[{id:'child',parentGroupId:'g'},{id:'leaf',parentGroupId:'child'}]
  const local={id:'repo',projectGroupId:'leaf',path:'D:/elsewhere',connectionId:null}
  const ssh={id:'ssh',projectGroupId:'other',executionHostId:'ssh:lab',connectionId:null}
  const nested={...ssh,path:'c:\\SYNTHETIC-folder\\repo'}
  await pass()
  for(const repos of [[nested],[{...ssh,path:cwd}],[{...ssh,projectGroupId:'leaf'}],
    [local,{...ssh,projectGroupId:'child'}],[{id:'unknown',projectGroupId:'g'}]]){
    profile(folder,group,bot,repos,children)
    await verify()
  }
  profile(folder,group,bot,[local,nested],children)
  await verify(member)
  profile({...folder,folderPath:'/'},group,bot,[{...ssh,path:'/remote'}])
  await verify()
  profile({...folder,botOwner:handover},group,bot,[])
  await verify()
  profile({...folder,botOwner:handover},group,{...bot,chatSessionId:'chat'},[])
  await verify(identity('bot','b'))
})
