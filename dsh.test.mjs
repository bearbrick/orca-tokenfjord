import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {zstdCompressSync} from 'node:zlib'
import {resolveIndex,identity,loadData} from './identity.mjs'
import {incremental} from './incremental.mjs'
import {scan,firstDay,localDay} from './scan.mjs'
import {query} from './groups.mjs'
import {quote,rateId} from './pricing.mjs'
import {restoreCache,unpack} from './cache.mjs'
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

test('dsh · SQLite derived rows exclude fork history and collapse v4 migration duplicates',async t=>{
  const {base,put,run}=setup(t)
  put(msg(0))
  fs.mkdirSync(path.join(base,'.segments'))
  const file=path.join(base,'.segments/sessions.sqlite'),db=new DatabaseSync(file)
  try{
    db.exec(`PRAGMA application_id=0x44535043; PRAGMA user_version=3;
      CREATE TABLE derivations(name,version,cursor);INSERT INTO derivations VALUES('llm_calls',1,null);
      CREATE TABLE sessions(session_id,head_segment_id,inherited_count);
      INSERT INTO sessions VALUES('synthetic-ID',1,0),('fork',2,1);
      CREATE TABLE segment_paths(segment_id,member_id,end_seq);
      INSERT INTO segment_paths VALUES(1,1,3),(2,1,1);
      CREATE TABLE events(segment_id,seq,type,time);
      INSERT INTO events VALUES(1,0,'assistant/message',${at}),(1,1,'compaction/summary',${later});
      CREATE TABLE llm_calls(segment_id,seq,time,provider,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens);
      INSERT INTO llm_calls VALUES(1,0,${at},'deepseek-account','deepseek-flash',100,20,40,0,12),
        (1,1,${later},'deepseek-official','deepseek-v4-pro',10,5,0,0,NULL);`)
  }finally{db.close()}
  const s=await run()
  assert.equal(s.stats.DeepSeek.sessions,1)
  assert.deepEqual(s.rows.map(r=>r.total),[15,160])
  assert.deepEqual((await run()).rows,s.rows)
  put(msg(0,at,{...usage,inputTokens:99,totalTokens:159}))
  assert.deepEqual((await run()).rows.map(r=>r.total),[15])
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
