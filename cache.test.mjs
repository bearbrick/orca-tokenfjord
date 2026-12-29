import test from 'node:test'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import zlib from 'node:zlib'
import {incremental} from './incremental.mjs'
import {scan,firstDay} from './scan.mjs'
import {resolveIndex,identity} from './identity.mjs'
import {quote,rateId} from './pricing.mjs'
import {query} from './groups.mjs'
import {connect} from './worker.mjs'
import {restoreCache,unpack,privateDir} from './cache.mjs'

const at=Date.now()-3600000,stamp=new Date(at).toISOString(),start=firstDay(at)
const cwd='C:/Private-root',sid='sensitive-session'
const owner=(id='P')=>resolveIndex({
  projects:[{id,hostId:'local'}],
  workspaces:[{hostId:'local',id:'R::'+cwd,projectId:id,kind:'worktree',path:cwd}]
})
const line=x=>JSON.stringify(x)+'\n'
const meta=(id=sid,parent)=>line({type:'session_meta',payload:{id,cwd,parent_thread_id:parent,session_id:'sensitive-id',extra:'private-prompt'}})
const turn=(turn_id='sensitive-turn')=>line({type:'turn_context',payload:{turn_id,model:'gpt-6.3-astra',cwd}})
const usage=(i,o=1)=>({input_tokens:i,output_tokens:o,total_tokens:i+o})
const event=(i,o=1,last=i)=>line({type:'event_msg',timestamp:stamp,payload:{type:'token_count',
  info:{total_token_usage:usage(i,o),last_token_usage:usage(last)}}})
const claude=(id='private-message',amount=3)=>line({type:'assistant',timestamp:stamp,sessionId:sid,cwd,
  message:{id,model:'claude-sonnet-5-5',content:'private-content',usage:usage(amount)}})
const total=s=>s.rows.reduce((n,r)=>n+r.total,0)
function setup(t){
  const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'tokenfjord-test-'))
  t.after(()=>temp.remove())
  const home=temp.path,dir=path.join(home,'index'),root=path.join(home,'host')
  const options={home,dir,root,index:owner(),env:{}}
  const file=name=>{
    const p=path.join(home,name)
    fs.mkdirSync(path.dirname(p),{recursive:true})
    return p
  }
  const run=async(extra={})=>{
    const metrics={}
    const result=await incremental({...options,metrics,...extra})
    assert.ok(!result.volatile)
    return {...result,metrics}
  }
  const compare=async(result)=>{
    const ref=await scan(options)
    const view=s=>s.rows.filter(r=>r.owner).map(r=>[r.day,r.owner,r.wt,r.model,r.total,r.input,r.output,r.cache,r.reason,quote(r)])
    assert.deepEqual(view(result),view(ref))
  }
  return {options,dir,file,run,compare,log:file('.codex/sessions/private-source.jsonl'),
    c:file('.claude/projects/p/session.jsonl'),target:path.join(dir,'usage-v1.bin')}
}

test('跨块、半行、无换行末尾与多源追加，回放和重置跨刷新保持一致',async t=>{
  const {log,c,run,compare,dir}=setup(t)
  const prefix=meta()+turn()+event(100)
  const tail=event(125,2,25)
  fs.writeFileSync(log,prefix+tail.slice(0,-14))
  fs.writeFileSync(c,claude())
  const a=await run()
  assert.equal(total(a),105)
  let warm
  fs.appendFileSync(log,tail.slice(-14).trimEnd())
  fs.appendFileSync(c,claude('other',8))
  const b=await run({warm:s=>{warm=s}})
  assert.equal(total(warm),105)
  assert.equal(total(b),140)
  assert.equal(b.metrics.appended,2)
  await compare(b)
  const padding=line({unused:'x'.repeat(512*1024+17)})
  fs.appendFileSync(log,'\n'+padding+event(100)+event(130,3,5)+turn('private-reset')+event(7))
  const d=await run()
  assert.equal(total(d),154)
  await compare(d)
  const e=await run()
  assert.equal(e.metrics.hits,2)
  assert.equal(e.metrics.sourceBytes,0)
  const disk=restoreCache(dir)
  for(const {buf} of disk.blocks.values())
    assert.doesNotMatch(JSON.stringify(unpack(buf)),/private-|sensitive-|C:|\.jsonl|private-content|x{20}/i)
})

test('前缀改写加长、截断、改名压缩、镜像与删除，重新求归属',async t=>{
  const {log,c,file,run,compare}=setup(t)
  const base=meta()+turn()
  fs.writeFileSync(log,base+event(10))
  assert.equal(total(await run()),11)
  fs.writeFileSync(log,base+event(20)+event(30,2,10))
  const rewrite=await run()
  assert.equal(rewrite.metrics.appended,0)
  assert.equal(total(rewrite),32)
  fs.writeFileSync(log,base+event(15))
  assert.equal(total(await run()),16)
  const archive=file('.codex/archived_sessions/f.jsonl.zst')
  fs.writeFileSync(archive,zlib.zstdCompressSync(fs.readFileSync(log)))
  fs.writeFileSync(c,claude())
  const mirror=await run()
  assert.equal(total(mirror),20)
  assert.equal(mirror.metrics.archives,1)
  await compare(mirror)
  fs.unlinkSync(log)
  const mapped=await run({index:owner('Q')})
  assert.equal(mapped.metrics.archiveHits,1)
  assert.equal(mapped.metrics.logs,0)
  assert.equal(total(mapped),20)
  assert.ok(mapped.rows.every(r=>r.owner===identity('project','Q')))
  assert.equal(total(await run({index:resolveIndex({})})),0)
  fs.unlinkSync(archive)
  assert.equal(total(await run()),4)
  fs.unlinkSync(c)
  assert.equal(total(await run()),0)
})

test('跨源分叉与重放证据，父会话晚于子会话发现',async t=>{
  const {log,file,run,compare}=setup(t)
  fs.writeFileSync(log,meta('child',sid)+turn()+event(20))
  assert.equal(total(await run()),21)
  fs.writeFileSync(file('.codex/sessions/root.jsonl'),meta()+turn()+event(20))
  const merged=await run()
  assert.equal(total(merged),21)
  assert.ok(merged.issues.some(i=>i.kind.includes('父子重放')))
  await compare(merged)
  fs.appendFileSync(log,turn('next')+event(40,2,20))
  const next=await run()
  assert.equal(total(next),42)
  await compare(next)
})

test('WAL 新增、原位更正、checkpoint 和删除，补价仅出现在缺价项目',async t=>{
  const {file,run,compare}=setup(t)
  const dbfile=file('.local/share/opencode/opencode.db')
  const db=new DatabaseSync(dbfile)
  try{
    db.exec("pragma journal_mode=WAL;pragma wal_autocheckpoint=0; create table session(id,directory,time_created);insert into session values('s','C:/Private-root',1);create table message(id,session_id,time_created,data)")
    const row=cost=>JSON.stringify({modelID:'demo-small',providerID:'demo',role:'assistant',cost,tokens:{input:37,output:1}})
    const put=db.prepare("insert into message values(?,'s',?,?)")
    put.run('private-a',at,row(.01))
    assert.equal(total(await run()),38)
    assert.equal((await run()).metrics.databases,0)
    put.run('private-b',at,row(0))
    const b=await run()
    assert.equal(b.metrics.databases,1)
    assert.equal(total(b),76)
    const report=query({...b,start},null,{range:'all'},Date.now(),{rev:1,list:[{id:rateId(b.rows[0]),rates:[1,0,1,0]}]})
    assert.equal(report.total.nano,10038000)
    assert.deepEqual(report.pricing.map(x=>[x.source,x.saved,x.editable]).sort(),[['OpenCode · 消息 cost',false,false],['本地补价',true,true]])
    db.prepare("update message set data=? where id='private-b'").run(row(.05))
    const changed=await run()
    assert.equal(changed.rows.reduce((n,r)=>n+quote(r).nano,0),60000000)
    await compare(changed)
    db.exec("pragma wal_checkpoint(truncate);delete from message where id='private-a'")
    assert.equal(total(await run()),38)
  }finally{db.close()}
  fs.unlinkSync(dbfile)
  assert.equal(total(await run()),0)
})

test('坏缓存重建，坏归档或中断不覆盖，强制全读与残留临时文件',async t=>{
  const {log,run,file,target}=setup(t)
  fs.writeFileSync(log,meta()+turn()+event(10))
  await run()
  const ok=fs.readFileSync(target)
  const bad=file('.codex/sessions/invalid.jsonl.zst')
  fs.writeFileSync(bad,'broken')
  let warm
  await assert.rejects(run({warm:s=>{warm=s}}))
  assert.equal(total(warm),11)
  assert.deepEqual(fs.readFileSync(target),ok)
  fs.unlinkSync(bad)
  fs.appendFileSync(log,'invalid\n')
  await assert.rejects(run())
  assert.deepEqual(fs.readFileSync(target),ok)
  fs.writeFileSync(log,meta()+turn()+event(10))
  await assert.rejects(run({progress:p=>{if(p.done)throw Error('interrupt')}}))
  assert.deepEqual(fs.readFileSync(target),ok)
  fs.writeFileSync(target+'.next','partial')
  fs.writeFileSync(target,ok.subarray(0,ok.length-1))
  const next=await run()
  assert.equal(next.metrics.logs,1)
  assert.equal(total(next),11)
  assert.equal(fs.existsSync(target+'.next'),false)
  const old=fs.readFileSync(target)
  const marker=old.indexOf('TF04/')
  assert.ok(marker>=36)
  old[marker+5]=50
  createHash('sha256').update(old.subarray(32)).digest().copy(old)
  fs.writeFileSync(target,old)
  assert.equal((await run()).metrics.logs,1)
  assert.equal((await run({force:true})).metrics.logs,1)
  assert.equal(privateDir({}),null)
})

// Check the handler result before transport. Orca rejects even nested undefined.
const strictView=handler=>async q=>{
  const reply=await handler(q)
  assert.deepEqual(reply,JSON.parse(JSON.stringify(reply)))
  return reply
}

test('首次打开、扫描失败和查询出错均向面板返回严格 JSON',async()=>{
  let view,fail,progress
  connect({panels:{handle:(k,v)=>{if(k==='view')view=strictView(v)}},
    storage:{get:()=>null}},async opts=>{
    if(fail)return {at,rows:[],members:[],issues:[],stats:{},dshLimited:true}
    progress=opts.progress
    return new Promise((_,reject)=>fail=reject)
  })
  const first=await view({open:true})
  assert.ok(first.running&&!first.failed&&!first.report)
  assert.deepEqual(first.progress,{agent:'会话索引',done:0,total:0})
  progress({agent:'DeepSeek',done:1,total:2})
  assert.equal((await view()).progress.done,1)
  fail(Object.assign(Error('invalid usage'),{code:'BAD_USAGE'}))
  await new Promise(setImmediate)
  const failed=await view()
  assert.ok(!failed.running&&failed.failed&&failed.decodeFailed&&!failed.report)
  await view({refresh:true})
  await new Promise(setImmediate)
  const invalid=await view({range:'custom'})
  assert.equal(invalid.error,'请选择有效的起止日期')
  assert.equal(invalid.dshLimited,true)
  const recovered=await view()
  assert.ok(recovered.report&&!recovered.failed&&!recovered.decodeFailed)
})

test('并发打开、热快照、后台换新、筛选、刷新失败与重建',async()=>{
  const calls={},posts=[],state=new Map([['localSince.v1',start]])
  let runs=0,release,full
  const snap=(n,at)=>({rows:[],members:[],at,start,stats:{},issues:[],n})
  connect({panels:{handle:(k,v)=>calls[k]=v,post:k=>posts.push(k)},storage:{
    get:k=>state.get(k),set:()=>assert.fail('should not write')
  }},async({warm,force})=>{
    runs++;full=force
    if(warm)await warm(snap(1,at))
    await new Promise(r=>release=r)
    if(runs===2)throw Error('read failed')
    return snap(2,at+runs)
  })
  const tick=()=>new Promise(r=>setImmediate(r))
  calls.view=strictView(calls.view)
  await Promise.all([calls.view({open:true}),calls.view({open:true}),calls.view({refresh:true})])
  await tick()
  assert.equal(runs,1)
  assert.equal((await calls.view({range:7})).at,at)
  release();await tick()
  const current=await calls.view({scope:'loose'})
  assert.equal(current.at,at+1)
  assert.equal(current.running,false)
  assert.equal(runs,1)
  assert.deepEqual(posts,['usageChanged','usageChanged'])
  await calls.view({refresh:true})
  assert.equal(full,false)
  release();await tick()
  const failed=await calls.view()
  assert.equal(failed.failed,true)
  assert.equal(failed.at,at+1)
  await calls.view({rebuild:true})
  assert.equal(full,true)
  release();await tick()
  assert.equal((await calls.view()).at,at+3)
})

test('AGY 跨库合并，另一库补型号、删除后回到缺价',async t=>{
  const {file,run,target}=setup(t)
  const uuid='12345678-0123-4567-89ab-0123456789ab'
  const bot={id:'b',hostId:'local',chatSessionId:'private-chat'}
  const index=resolveIndex({bots:[bot],sessions:[{sid:uuid,agent:'AGY',chat:bot.chatSessionId,host:'local'}]})
  const vi=n=>n<128?[n]:[128+n%128,...vi(Math.floor(n/128))]
  const pb=obj=>Buffer.from(Object.entries(obj).flatMap(([key,value])=>{
    if(typeof value==='number')return [...vi(8*key),...vi(value)]
    const b=Buffer.from(value)
    return [...vi(8*key+2),...vi(b.length),...b]
  }))
  const message=pb({2:10,3:5,5:30,9:2,10:3,11:'private-response'})
  const timestamp=pb({1:Math.trunc(at/1000)})
  function make(name,step){
    const db=new DatabaseSync(name)
    db.exec('create table steps(idx,metadata);create table gen_metadata(idx,data)')
    if(step)db.prepare('insert into steps values(1,?)').run(pb({1:timestamp,9:message}))
    else db.prepare('insert into gen_metadata values(1,?)').run(pb({1:pb({4:message,19:'gemini-4-neon'})}))
    db.close()
  }
  const f=n=>file('host/agy-sessions/'+n+'/conversations/'+uuid+'.db')
  make(f(1),true)
  assert.equal(quote((await run({index})).rows[0]).unpriced,45)
  const intact=fs.readFileSync(target)
  const broken=new DatabaseSync(f(1))
  broken.exec("update steps set metadata=X'FF'")
  broken.close()
  await assert.rejects(run({index}))
  assert.deepEqual(fs.readFileSync(target),intact)
  fs.unlinkSync(f(1))
  make(f(1),true)
  assert.equal(total(await run({index})),45)
  make(f(2),false)
  const b=await run({index})
  assert.equal(total(b),45)
  assert.equal(b.metrics.hits,1)
  assert.equal(quote(b.rows[0]).nano,109500)
  assert.equal(b.rows[0].owner,identity('bot','b'))
  fs.unlinkSync(f(2))
  assert.equal(quote((await run({index})).rows[0]).unpriced,45)
})

test('原路径等长替换、不可写缓存回退与敏感值过滤',async t=>{
  const {log,file,dir,run,target,options}=setup(t)
  fs.writeFileSync(log,meta()+turn()+event(10))
  assert.equal(total(await run()),11)
  const prior=fs.statSync(log)
  const tmp=file('replacement')
  fs.writeFileSync(tmp,meta()+turn()+event(20))
  fs.utimesSync(tmp,prior.atime,prior.mtime)
  fs.renameSync(tmp,log)
  assert.equal(total(await run()),21)
  const before=fs.readFileSync(target)
  fs.appendFileSync(log,turn('private-turn').replace('gpt-6.3-astra','sk-secret-token')+event(30,2,10))
  const volatile=await incremental({...options,dir:null})
  assert.equal(volatile.volatile,true)
  assert.equal(total(volatile),32)
  assert.deepEqual(fs.readFileSync(target),before)
  assert.equal(total(await run()),32)
  for(const {buf} of restoreCache(dir).blocks.values())
    assert.doesNotMatch(JSON.stringify(unpack(buf)),/sk-secret-token|private-turn/)
})

test('Codex 显式不可归属根清空路径，省略才继承，跨断点切回',async t=>{
  const {log,run,compare}=setup(t)
  const change=(cwd,n)=>line({type:'turn_context',payload:{turn_id:'t'+n,model:'gpt-6.3-astra',cwd}})
  for(const bad of ['C:/','/home/example']){
    fs.writeFileSync(log,meta()+turn()+event(10))
    assert.equal(total(await run()),11)
    fs.appendFileSync(log,change(bad,2)+event(30,2,20))
    const updated=await run()
    assert.equal(total(updated),11)
    assert.equal(updated.metrics.appended,1)
    await compare(updated)
    assert.equal(total(await run({force:true})),11)
    fs.appendFileSync(log,change(undefined,3)+event(50,3,20))
    assert.equal(total(await run()),11)
    fs.appendFileSync(log,change(cwd,4)+event(70,4,20))
    assert.equal(total(await run()),32)
    fs.appendFileSync(log,change(undefined,5)+event(90,5,20))
    assert.equal(total(await run({force:true})),53)
    await compare(await run())
  }
})

test('完整坏行不能被非计量过滤吞掉，保留快照和时间，修复后恢复',async t=>{
  const {log,c,run,target,dir}=setup(t)
  const inputs=[[log,meta()+turn()+event(10)],[c,claude()]]
  for(const [file,data] of inputs)fs.writeFileSync(file,data)
  const good=await run()
  assert.equal(total(good),15)
  const before=fs.readFileSync(target)
  for(const [file,data] of inputs){
    for(const bad of ['not-json','{"type":','{"type":"other","v":}']){
      fs.writeFileSync(file,bad+'\n')
      for(const force of [false,true]){
        let warm
        await assert.rejects(run({force,warm:s=>{warm=s}}))
        assert.equal(total(warm),15)
        assert.equal(warm.at,good.at)
        assert.equal(restoreCache(dir).at,good.at)
        assert.deepEqual(fs.readFileSync(target),before)
      }
    }
    fs.writeFileSync(file,data+'\r\n'+line({type:'user',text:'harmless'})+'{"type":')
  }
  assert.equal(total(await run()),15)
  fs.appendFileSync(c,'"note"}\n'+claude('fresh'))
  assert.equal(total(await run()),19)
})

test('嵌套凭据样式只留不同的不可逆索引，解压逐字段检查',async t=>{
  const {log,c,run,dir,file}=setup(t)
  const value='SYNTHETIC_ONLY_98765'
  const models=['openai/sk-proj-','abc:def-ghp_','route.prefix.sk-ant-','model_part_bearer-','provider/aws_AKIA','C:/private/']
  fs.writeFileSync(log,meta()+models.map((m,i)=>turn('private-turn'+i).replace('gpt-6.3-astra',m+value)+event(i+1,i+1,1)).join(''))
  fs.writeFileSync(c,claude().replace('claude-sonnet-5-5','org/team/sk-proj-'+value))
  const db=new DatabaseSync(file('.local/share/opencode/opencode.db'))
  db.exec("create table session(id,directory,time_created);insert into session values('s','C:/Private-root',1);create table message(id,session_id,time_created,data)")
  db.prepare("insert into message values('s','s',?,?)").run(at,JSON.stringify({role:'assistant',modelID:'group.sk-proj-'+value,
    providerID:'route_ghp_'+value,cost:'sk-proj-'+value,tokens:{input:37,output:1}}))
  db.close()
  const cold=await run()
  assert.equal(new Set(cold.rows.filter(r=>r.agent==='Codex').map(r=>r.model)).size,models.length)
  assert.equal(total(cold),models.length*2+4+38)
  for(const s of [cold,await run(),await run({force:true})]){
    assert.doesNotMatch(JSON.stringify(s.rows),/SYNTHETIC|sk-proj|ghp_|private-turn/)
    assert.equal(s.rows.reduce((a,r)=>a+quote(r).nano,0),0)
  }
  for(const [key,{agent,stamp,buf}] of restoreCache(dir).blocks)
    assert.doesNotMatch(JSON.stringify([key,agent,stamp,unpack(buf)]),/SYNTHETIC|98765|sk-proj|ghp_|private-|sensitive-|C:|\.jsonl/i)
})

test('保留 Claude @日期旧费率，后缀不同的镜像按原型号隔离',async t=>{
  const {c,file,run}=setup(t)
  const model='claude-3-5-sonnet@20241022',row=claude().replace('claude-sonnet-5-5',model)
  fs.writeFileSync(c,row)
  const prices={rev:1,list:[{id:JSON.stringify(['Claude','',model]),rates:[2,.1,10,0]}]}
  for(const s of [await run(),await run(),await run({force:true})]){
    assert.equal(s.rows[0].model,model)
    assert.equal(query({...s,start},null,{range:'all'},Date.now(),prices).total.nano,16000)
  }
  fs.writeFileSync(file('.claude/projects/p/mirror.jsonl'),row.replace('20241022','20241023'))
  assert.equal(total(await run()),0)
  assert.equal(total(await run({force:true})),0)
})

test('增量时另一入口确认重建，多次确认合为一次真正全量',async()=>{
  const calls={},runs=[]
  let release
  connect({panels:{handle:(k,v)=>calls[k]=v},storage:{get:k=>k==='localSince.v1'?start:null}},async({force})=>{
    runs.push(force)
    await new Promise(r=>release=r)
    return {rows:[],members:[],at,start,stats:{},issues:[]}
  })
  const tick=()=>new Promise(r=>setImmediate(r))
  await calls.view({open:true})
  release();await tick()
  await calls.view({refresh:true})
  for(let i=0;i<2;i++)assert.equal((await calls.view({rebuild:true})).queued,true)
  assert.deepEqual(runs,[false,false])
  release();await tick()
  const active=await calls.view({rebuild:true})
  assert.equal(active.rebuilding,true)
  assert.equal(active.queued,false)
  release();await tick()
  assert.deepEqual(runs,[false,false,true])
  assert.equal((await calls.view()).running,false)
})

test('真实后台接口保留损坏前快照与时间，恢复后解除错误',async t=>{
  const {options,log,c}=setup(t)
  const calls={}
  fs.writeFileSync(log,meta()+turn()+event(10))
  fs.writeFileSync(c,claude())
  connect({panels:{handle:(k,v)=>calls[k]=v},storage:{get:k=>k==='localSince.v1'?start:null}},opts=>incremental({...options,...opts}))
  async function refresh(){
    let v=await calls.view({refresh:true,range:'all'})
    for(let i=0;v.running&&i<500;i++){
      await new Promise(r=>setTimeout(r,5))
      v=await calls.view({range:'all'})
    }
    assert.ok(!v.running)
    return v
  }
  const snapshot=await refresh()
  assert.equal(snapshot.report.total.total,15)
  fs.writeFileSync(c,'not-json\n')
  const failed=await refresh()
  assert.ok(failed.failed&&failed.decodeFailed)
  assert.equal(failed.at,snapshot.at)
  assert.equal(failed.report.total.total,15)
  fs.writeFileSync(c,claude()+claude('new'))
  const next=await refresh()
  assert.equal(next.report.total.total,19)
  assert.ok(!next.failed&&!next.decodeFailed&&next.at>snapshot.at)
})

test('隔离模拟 Worker 用户目录，文件同步后才替换，失败时不发布半份',async t=>{
  const {options,log}=setup(t)
  const env={ORCA_USER_DATA_PATH:options.root,APPDATA:options.home}
  const dir=privateDir(env)
  assert.equal(path.dirname(dir),path.join(options.root,'plugins-data','tokenfjord'))
  assert.match(path.basename(dir),/^[\w-]{27}$/)
  const file=path.join(dir,'usage-v1.bin')
  const run=()=>incremental({...options,dir:undefined,env})
  fs.writeFileSync(log,meta()+turn()+event(10))
  const sync=t.mock.method(fs,'fsyncSync')
  assert.equal(total(await run()),11)
  assert.equal(sync.mock.callCount(),1)
  const first=fs.readFileSync(file)
  fs.appendFileSync(log,event(30,2,20))
  sync.mock.mockImplementationOnce(()=>{throw Error('simulated sync failure')})
  const v=await run()
  assert.ok(v.volatile)
  assert.deepEqual(fs.readFileSync(file),first)
  assert.equal(fs.existsSync(file+'.next'),false)
  assert.equal(total(await run()),32)
  assert.notDeepEqual(fs.readFileSync(file),first)
  assert.equal(fs.existsSync(path.join(options.home,'orca')),false)
})

function panel(options,store=new Map([['localSince.v1',start]])){
  const calls={}
  connect({panels:{handle:(k,v)=>calls[k]=v},storage:{
    get:k=>structuredClone(store.get(k)),set:(k,v)=>store.set(k,structuredClone(v))
  }},opts=>incremental({...options,...opts}))
  calls.view=strictView(calls.view)
  calls.done=async q=>{
    let v=await calls.view({range:'all',...q})
    for(let i=0;v.running&&i<500;i++){
      await new Promise(r=>setTimeout(r,5))
      v=await calls.view({range:'all'})
    }
    assert.ok(!v.running)
    return v
  }
  return calls
}
function corrupt(text,word){
  const b=Buffer.from(text),i=b.indexOf(word)
  assert.ok(i>0)
  b[i+1]=0xff
  return b
}

test('UTF-8 完整坏字节不能被解码替换，刷新增量和强制重建均保留原时间和磁盘',async t=>{
  const {options,log,c,target}=setup(t)
  const rollout=meta()+turn()+event(10)
  fs.writeFileSync(log,rollout)
  fs.writeFileSync(c,claude())
  const worker=panel(options)
  let ok=await worker.done()
  for(const [f,text,key] of [[c,claude(),'assistant'],[log,rollout,'event_msg']]){
    assert.equal(ok.report.total.total,15)
    const prior=fs.readFileSync(target)
    fs.writeFileSync(f,corrupt(text,key))
    for(const current of [worker,panel(options)]){
      for(const request of [{refresh:true},{rebuild:true}]){
        const fail=await current.done(request)
        assert.ok(fail.failed&&fail.decodeFailed)
        assert.equal(fail.report.total.total,15)
        assert.equal(fail.at,ok.at)
        assert.deepEqual(fs.readFileSync(target),prior)
      }
    }
    fs.writeFileSync(f,text)
    ok=await worker.done({refresh:true})
    assert.ok(!ok.failed&&ok.report.total.total===15)
  }
  const before=fs.readFileSync(target)
  fs.appendFileSync(c,corrupt(claude('new'),'assistant'))
  assert.ok((await worker.done({refresh:true})).decodeFailed)
  assert.deepEqual(fs.readFileSync(target),before)
  fs.writeFileSync(c,claude()+claude('new'))
  assert.equal((await worker.done({refresh:true})).report.total.total,19)
})

test('UTF-8 压缩与普通日志共用完整行校验，中文跨块、合法替换字符及未完成尾部',async t=>{
  const {file,run,c,dir,target}=setup(t)
  const f=file('.codex/archived_sessions/z.jsonl.zst')
  const archive=meta()+turn()+event(10)
  fs.writeFileSync(f,zlib.zstdCompressSync(archive))
  const record=claude().replace('private-content','中文\uFFFD')
  const pos=Buffer.byteLength(record.split('中')[0])
  const row=record.replace('中文','x'.repeat(512*1024-1-pos)+'中文')
  assert.equal(Buffer.from(row).indexOf('中'),512*1024-1)
  fs.writeFileSync(c,row)
  assert.equal(total(await run()),15)
  const previous=fs.readFileSync(target)
  fs.writeFileSync(f,zlib.zstdCompressSync(corrupt(archive,'event_msg')))
  await assert.rejects(run(),{code:'BAD_USAGE'})
  assert.deepEqual(fs.readFileSync(target),previous)
  fs.writeFileSync(f,zlib.zstdCompressSync(archive))
  const next=Buffer.from(record.replace('private-message','next'))
  const split=next.indexOf('中')+1
  fs.appendFileSync(c,next.subarray(0,split))
  const partial=await run()
  assert.equal(total(partial),15)
  assert.equal(partial.metrics.appended,1)
  fs.appendFileSync(c,next.subarray(split))
  const complete=await run()
  assert.equal(complete.metrics.appended,1)
  assert.equal(total(complete),19)
  assert.equal(total(await run({force:true})),19)
  assert.equal(restoreCache(dir).blocks.size,2)
})

test('OpenCode 旧补价按提供方和型号精确投影，面板回填、双键优先级、修改和清除不复活',async t=>{
  const {options,dir,file}=setup(t)
  const db=new DatabaseSync(file('.local/share/opencode/opencode.db'))
  db.exec("create table session(id,directory,time_created);insert into session values('s','C:/Private-root',1);create table message(id,session_id,time_created,data)")
  const put=db.prepare("insert into message values(?,'s',?,?)")
  const model='Local Chat 7B',secret='openai/sk-proj-SYNTHETIC_ONLY_89765',foreign='route_ghp_SYNTHETIC_ONLY_80135'
  const other='Local Chat 8B',dated='claude-3-5-sonnet@20241022'
  const key=(p,m)=>rateId({agent:'OpenCode',provider:p,model:m})
  for(const [i,[providerID,modelID]] of [['local',model],['other',model],['local',other],['local',dated],[foreign,secret]].entries())
    put.run(String(i),at,JSON.stringify({role:'assistant',modelID,providerID,tokens:{input:3,output:1}}))
  db.close()
  const legacy=key('local',model),rates=[2,.1,10,0]
  const first={id:legacy,rates},extra={id:key(foreign,secret),rates:[3,.1,11,0]}
  const initial={rev:3,list:[first,extra,{id:key('local',dated),rates}]}
  const store=new Map([['localSince.v1',start],['prices.v1',structuredClone(initial)]])
  const read=async api=>{
    const view=await api.done()
    assert.ok(!view.failed)
    assert.doesNotMatch(JSON.stringify(view),/Local Chat|SYNTHETIC_ONLY|sk-proj|ghp_/)
    return view.report
  }
  const api=panel(options,store),report=await read(api)
  const digest=s=>'#'+createHash('sha256').update(s).digest('base64url').slice(0,27)
  const id=key('local',digest(model))
  const lookup=(r,k=id)=>r.pricing.find(p=>p.id===k)
  assert.equal(report.total.nano,52000)
  assert.equal(report.total.unpriced,8)
  assert.equal(lookup(report).nano,16000)
  assert.ok(lookup(report).saved&&lookup(report).editable)
  assert.deepEqual(lookup(report).chosen,rates)
  assert.equal(lookup(report,key('local',dated)).nano,16000)
  assert.equal(lookup(report,key('other',digest(model))).unpriced,4)
  assert.equal(lookup(report,key('local',digest(other))).unpriced,4)
  assert.equal(lookup(report,key(digest(foreign),digest(secret))).nano,20000)
  assert.deepEqual(store.get('prices.v1'),initial)
  for(const [token,b] of restoreCache(dir).blocks)
    assert.doesNotMatch(JSON.stringify([token,b.stamp,unpack(b.buf)]),/Local Chat|SYNTHETIC_ONLY|sk-proj|ghp_/)
  const newer={id,rates:[2,.1,12,0]}
  for(const list of [[first,newer,extra],[newer,first,extra]]){
    store.set('prices.v1',{rev:5,list})
    assert.deepEqual(lookup(await read(api)).chosen,newer.rates)
    assert.equal(lookup(await read(panel(options,store))).nano,18000)
    assert.deepEqual(store.get('prices.v1'),{rev:5,list})
  }
  assert.ok((await api.rate({id,rev:5,rates})).ok)
  assert.deepEqual(store.get('prices.v1'),{rev:6,list:[extra,{id,rates}]})
  for(let i=0;i<2;i++)assert.deepEqual(lookup(await read(panel(options,store))).chosen,rates)
  assert.ok((await api.rate({id,rev:6,clear:true})).ok)
  assert.equal(lookup(await read(panel(options,store))).unpriced,4)
  store.set('prices.v1',{rev:7,list:[first,extra,newer]})
  assert.ok((await api.rate({id,rev:7,clear:true})).ok)
  assert.deepEqual(store.get('prices.v1'),{rev:8,list:[extra]})
  assert.equal(lookup(await read(panel(options,store))).saved,false)
  assert.ok((await api.rate({id,rev:8,rates})).ok)
  assert.equal(lookup(await read(panel(options,store))).nano,16000)
  assert.equal(await api.rate({id,rev:9,clear:true}).then(v=>v.ok),true)
  assert.equal(lookup(await read(panel(options,store))).unpriced,4)
})

test('自定义数据根、默认目录和本地回退均从同一位置读取起点与计量并隔离缓存',async t=>{
  const {options:{home,index},file}=setup(t)
  const config=process.platform==='win32'?'AppData/Roaming':process.platform==='darwin'?'Library/Application Support':'.config'
  const custom=path.join(home,'测试 host #1')
  const alternate=path.join(home,'other profile')
  for(const [i,[env,root]] of [
    [{ORCA_USER_DATA_PATH:custom,APPDATA:alternate},custom],
    ...(process.platform==='darwin'?[]:[[{APPDATA:alternate,XDG_CONFIG_HOME:alternate},path.join(alternate,'orca')]]),
    [{},path.join(home,config,'orca')]
  ].entries()){
    const stats=file(path.relative(home,path.join(root,'orca-stats.json')))
    const log=file(path.relative(home,path.join(root,'codex-runtime-home/home/sessions/usage.jsonl')))
    const evidence=at-(i+1)*86400000
    fs.writeFileSync(stats,line({aggregates:{firstEventAt:evidence}}))
    fs.writeFileSync(log,meta()+turn()+event(10+i))
    const opts={env,home,index},metrics={}
    for(const s of [await scan(opts),await incremental(opts),await incremental({...opts,metrics})]){
      assert.deepEqual(s.start,firstDay(evidence))
      assert.equal(total(s),11+i)
      assert.equal(s.stats.Codex.files,1)
      assert.ok(!s.volatile)
    }
    assert.equal(metrics.hits,1)
    assert.deepEqual(fs.readdirSync(path.join(root,'plugins-data')),['tokenfjord'])
  }
  const env={ORCA_USER_DATA_PATH:'relative',APPDATA:alternate}
  assert.equal(privateDir(env),null)
  await assert.rejects(incremental({env,home,index}),/invalid Orca data directory/)
})

test('无可信起点时暂停汇总，有效本机证据出现后记住当地零点',async t=>{
  const {options,log,file}=setup(t)
  const stats=file('host/orca-stats.json'),store=new Map()
  fs.writeFileSync(log,meta()+turn()+event(10))
  for(const value of [undefined,'{',line({aggregates:{firstEventAt:Date.now()+86400000}}),' '.repeat(4*1024**2+1)]){
    if(value!==undefined)fs.writeFileSync(stats,value)
    const {report}=await panel(options,store).done()
    assert.equal(report.start,null)
    assert.equal(report.total.total,0)
    assert.equal(store.size,0)
  }
  fs.writeFileSync(stats,line({aggregates:{firstEventAt:at}}))
  assert.equal((await panel(options,store).done()).report.total.total,11)
  assert.deepEqual(store.get('localSince.v1'),start)
  fs.unlinkSync(stats)
  assert.deepEqual((await panel(options,store).done()).report.start,start)
})

test('常驻检查复用已归属快照和压缩块，归属变化重算，追加和重建才写缓存',async t=>{
  const {log,run,target}=setup(t)
  const resident={},task={resident,background:true}
  fs.writeFileSync(log,meta()+turn()+event(10))
  const sync=t.mock.method(fs,'fsyncSync')
  const first=await run(task)
  assert.equal(sync.mock.callCount(),1)
  const same=await run(task)
  assert.equal(same.metrics.sourceBytes,0)
  assert.equal(same.rows,first.rows)
  const other=await run({...task,index:owner('Q')})
  assert.notEqual(other.rows[0].owner,same.rows[0].owner)
  assert.equal(sync.mock.callCount(),1)
  fs.appendFileSync(log,event(30,2,20))
  const next=await run(task)
  assert.equal(next.metrics.appended,1)
  assert.equal(total(next),32)
  assert.equal(sync.mock.callCount(),2)
  const forced=await run({...task,force:true})
  assert.equal(forced.metrics.hits,0)
  assert.equal(total(forced),32)
  assert.equal(sync.mock.callCount(),3)
  fs.writeFileSync(target,'invalid')
  assert.equal(total(await run({resident})),32)
  assert.equal(sync.mock.callCount(),4)
})

test('统计起点只筛选差分，跨午夜追加、缓存重开、重建和切回首次日一致',async t=>{
  const {options,log,file,target}=setup(t)
  const at=new Date(2024,2,1).getTime()
  const tick=(ms,i,o,lastIn,lastOut)=>line({type:'event_msg',timestamp:new Date(at+ms).toISOString(),
    payload:{type:'token_count',info:{total_token_usage:usage(i,o),last_token_usage:usage(lastIn,lastOut)}}})
  const early=tick(-1,100,5,10,1),late=tick(0,120,7,20,2)
  fs.writeFileSync(log,meta()+turn()+early)
  fs.writeFileSync(file('host/orca-stats.json'),line({aggregates:{firstEventAt:at+3600000}}))
  const store=new Map(),api=panel(options,store)
  assert.equal((await api.done()).report.total.total,0)
  assert.deepEqual(store.get('localSince.v1'),{day:'2024-03-01',at})
  fs.appendFileSync(log,late+early+late)
  const check=async(h,q,tokens,nano)=>{
    const {report:r,failed}=await h.done(q)
    assert.equal(failed,false)
    assert.deepEqual([r.total.total,r.total.nano,r.total.unpriced],[tokens,nano,0])
  }
  await check(api,{refresh:true},22,240000)
  const bytes=fs.readFileSync(target)
  assert.ok((await api.tracking({rev:0,mode:'all'})).ok)
  await check(api,{},33,360000)
  assert.ok((await api.tracking({rev:1,mode:'custom',day:'2024-02-29'})).ok)
  await check(api,{},33,360000)
  assert.deepEqual(fs.readFileSync(target),bytes)
  const reopened=panel(options,store)
  await check(reopened,{},33,360000)
  await check(reopened,{rebuild:true},33,360000)
  assert.ok((await reopened.tracking({rev:2,mode:'orca'})).ok)
  await check(reopened,{},22,240000)
  assert.equal(fs.readFileSync(log,'utf8'),meta()+turn()+early+late+early+late)
})

test('OpenCode 调用 DeepSeek，优先消息金额，无内置费率',async t=>{
  const {file,run}=setup(t)
  const db=new DatabaseSync(file('.local/share/opencode/opencode.db'))
  try{
    db.exec("create table session(id,directory,time_created);insert into session values('s','C:/Private-root',1);create table message(id,session_id,time_created,data)")
    const put=db.prepare("insert into message values(?,'s',?,?)")
    for(const cost of [0,0.025])put.run(String(cost),at,line({role:'assistant',modelID:'deepseek-chat',
      providerID:'deepseek',cost,tokens:{input:10,output:1}}))
  }finally{db.close()}
  const s=await run(),q={range:'all',agent:'OpenCode',model:'deepseek-chat'}
  const get=prices=>query({...s,start},null,q,Date.now(),prices).total
  assert.deepEqual([get().total,get().unpriced,get().nano],[22,11,25000000])
  const priced=get({rev:1,list:[{id:rateId(s.rows[0]),rates:[1,0,2,0]}]})
  assert.deepEqual([priced.total,priced.unpriced,priced.nano],[22,0,25012000])
})
