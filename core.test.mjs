import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {codex,claude} from './logs.mjs'
import {agy,openCode} from './sql.mjs'
import {identity,resolveIndex,winPath} from './identity.mjs'
import {firstDay,ledger,localDay} from './scan.mjs'
import {restore,edit,query} from './groups.mjs'
import {connect} from './worker.mjs'

const A=identity('bot','a'),P=identity('project','p'),B=identity('bot','b')
const remote=identity('bot','a','ssh:other')
const local={hostId:'local',name:'同名'}
const session=(sid,chat,ws='repo::C:\\root',agent='Codex')=>({sid,chat,ws,agent,host:'local',kind:'git-worktree'})
const fixture={
  projects:[{...local,id:'p'}],
  bots:[{...local,id:'a',chatSessionId:'home',folderWorkspaceId:'a'},{...local,id:'b',chatSessionId:'home2'},
    {...local,id:'a',hostId:'ssh:other',chatSessionId:'home'}],
  workspaces:[{...local,id:'repo::C:\\root',projectId:'p',path:'C:\\root',kind:'worktree'}],
  sessions:[session('s1','home'),session('s1','home'),session('s2','worker'),session('s3','home2'),
    {...session('history','other','folder:a','AGY'),kind:'folder'},session('collision','home'),session('collision','worker')],
  workers:['worker'],botChats:['worker','other']
}
const index=resolveIndex(fixture)
test('主会话优先、派工独立、旧 Bot 会话、跨主机、同名、冲突与根目录',()=>{
  const find=(sid,agent='Codex')=>index.resolve({sid,agent})
  assert.notEqual(remote,A)
  assert.equal(index.members.length,3)
  assert.equal(find('s1').owner,A)
  assert.equal(find('s2').owner,P)
  assert.equal(find('s3').owner,B)
  assert.equal(find('history','AGY').owner,A)
  assert.equal(find('collision').owner,null)
  assert.equal(find('history').owner,null)
  assert.equal(index.resolve({cwd:'c:/ROOT'}).owner,P)
  assert.equal(index.resolve({cwd:'C:/rootOther'}).owner,null)
  assert.equal(index.resolve({parent:'s1'}).owner,null)
})
test('稳定 ID 的多仓与 SVN 文件夹、历史派工工作树，禁止前缀或名字绑定',()=>{
  const data={...fixture,setups:[
    {hostId:'local',repoId:'r1',projectId:'p',path:'D:/svn/示例',kind:'folder'},
    {hostId:'local',repoId:'r2',projectId:'p',path:'D:/git/同名',kind:'git'}],
    history:['r1::D:/old-a','r2::D:/old-b']}
  const idx=resolveIndex(data)
  for(const cwd of ['d:\\svn\\示例\\','D:/git/同名','d:/OLD-a','\\\\?\\D:\\old-b']){
    assert.equal(idx.resolve({cwd}).owner,P)
  }
  assert.equal(idx.resolve({cwd:'d:/old-b'}).wt,true)
  assert.equal(idx.resolve({cwd:'d:/svn/示例/child'}).owner,null)
  assert.equal(idx.resolve({cwd:'C:/git/同名'}).owner,null)
  assert.equal(winPath('C:relative'),'')
  assert.equal(winPath('\\\\?\\UNC\\SERVER\\Share\\Dir\\'),'\\\\server\\share\\dir')
})
test('复用路径不重绑，原生 ID 保留历史身份，缺失成员不转交',()=>{
  const old='11111111-1111-4111-8111-111111111111'
  const archived=identity('project','archive:'+old)
  const idx=resolveIndex({...fixture,history:[old+'::C:/Root::workspace:'+old,old+'::D:/old::workspace:'+old],
    sessions:[...fixture.sessions,session('prev','old',old+'::C:/Root::workspace:'+old)]})
  assert.equal(idx.resolve({cwd:'c:/root'}).owner,null)
  assert.equal(idx.resolve({cwd:'C:/root',sid:'prev',agent:'Codex'}).owner,archived)
  assert.equal(idx.resolve({cwd:'D:/old'}).owner,archived)
  assert.equal(idx.resolve({cwd:'D:/old',sid:'s2',agent:'Codex'}).owner,P)
  assert.equal(idx.members.filter(m=>m.historical).length,1)
  const groups=edit(null,{rev:0,name:'旧',keys:[archived]},idx.members)
  const s=query({rows:[],members:index.members},groups,{range:'all',scope:groups.folders[0].id})
  assert.ok(s.members.find(m=>m.key===archived).missing)
  assert.ok(!s.people.some(m=>m.key===P))
})
test('Bot 根路径精确关联、独立 Worker 与子轮隔离、重复目录和不完整索引退回',()=>{
  const folders=[{id:'a',folderPath:'C:/bots/A'}]
  const i=resolveIndex({...fixture,folders})
  const r={cwd:'c:/bots/a',agent:'Codex'}
  assert.equal(i.resolve(r).owner,A)
  assert.equal(i.resolve({...r,parent:'s1'}).owner,null)
  assert.equal(i.resolve({...r,sid:'s2'}).owner,P)
  assert.equal(resolveIndex({...fixture,folders,partial:true}).resolve(r).owner,null)
  assert.equal(resolveIndex({...fixture,folders,incomplete:true}).resolve(r).owner,null)
  assert.equal(resolveIndex({...fixture,folders:[{id:'a',folderPath:'C:/root'}]}).resolve({cwd:'c:/root'}).owner,null)
})
function parser(fn){
  const warnings=[],out=[]
  const parse=fn(row=>out.push(row),w=>warnings.push(w))
  let i=0
  return {warnings,out,send:(type,payload,timestamp='2026-02-04T18:02:00Z')=>parse(Buffer.from(JSON.stringify({timestamp,type,payload})),++i),raw:r=>parse(Buffer.from(JSON.stringify(r)),++i)}
}
const vector=(a,b,c=0,d=0)=>({input_tokens:a,output_tokens:b,cached_input_tokens:c,reasoning_output_tokens:d,total_tokens:a+b})
const tick=(total,last=total)=>({type:'token_count',info:{total_token_usage:total,last_token_usage:last}})
test('Codex 增量、重复轮询、累计重置、压缩、独立子轮与分叉重放',()=>{
  const {send,out,warnings}=parser(codex)
  send('session_meta',{id:'parent'})
  send('turn_context',{turn_id:'T',model:'gpt-a'})
  send('event_msg',tick(vector(100,10,80,3)))
  send('event_msg',tick(vector(100,10,80,3)))
  send('compacted',{})
  send('event_msg',tick(vector(135,13,100,4),vector(35,3,20,1)))
  send('event_msg',tick(vector(11,1,2,0)))
  assert.deepEqual(out.map(r=>[r.total,r.cache,r.reason]),[[110,80,3],[38,20,1],[12,2,0]])
  assert.deepEqual(warnings,['累计重置'])
  const child=parser(codex)
  child.send('session_meta',{id:'child',forked_from_id:'parent'})
  child.send('turn_context',{turn_id:'T',model:'gpt-a'})
  child.send('event_msg',tick(vector(100,10,80,3)))
  child.send('turn_context',{turn_id:'U',model:'gpt-b'})
  child.send('event_msg',tick(vector(110,12,80,3),vector(10,2)))
  for(const items of [[...child.out,...out],[...out,...child.out]]){
    const set=ledger(()=>{})
    for(const r of [...items,...items]) set.emit({...r})
    const all=set.finish(index)
    assert.equal(all.length,4)
    assert.equal(all.reduce((n,r)=>n+r.total,0),172)
  }
})
test('Claude 缓存读写各计一次、同消息流式更新、跨源同 ID',()=>{
  const p=parser(claude),set=ledger(()=>{})
  for(const output_tokens of [1,7,7]){
    p.raw({type:'assistant',timestamp:'2026-03-05T00:00Z',sessionId:'x',message:{id:'same',model:'example',
      usage:{input_tokens:10,output_tokens,cache_read_input_tokens:100,cache_creation_input_tokens:20}}})
  }
  p.out.forEach(set.emit)
  set.emit({...p.out[0],agent:'OpenCode'})
  assert.deepEqual(set.finish(index).map(t=>t.total),[137,131])
})
test('没有轮次和历史边界的分叉、同键异数均隔离并提示',()=>{
  const fork=parser(codex)
  fork.send('session_meta',{id:'fork',forked_from_id:'parent'})
  fork.send('event_msg',tick(vector(21,2)))
  assert.equal(fork.out.length,0)
  assert.deepEqual(fork.warnings,['无法区分分叉历史'])
  const warnings=[],set=ledger(w=>warnings.push(w))
  for(const input of [3,4,3]) set.emit({agent:'AGY',key:'response',sid:'a',input,output:10,cache:0,reason:2})
  assert.equal(set.finish(index).length,0)
  assert.deepEqual(warnings,['响应计数、会话或模型冲突'])
})

// Independently encode small protobuf fixtures, including missing and conflicting responses.
function vi(n){
  const a=[]
  while(n>127){a.push(128+n%128);n=Math.floor(n/128)}
  return [...a,n]
}
function pb(obj){
  return Buffer.from(Object.entries(obj).flatMap(([key,value])=>{
    if(typeof value==='number')return [...vi(8*key),...vi(value)]
    const b=Buffer.from(value)
    return [...vi(8*key+2),...vi(b.length),...b]
  }))
}
test('AGY 以响应 ID 去重、补有证据 steps，拒绝计数冲突与缺时间',()=>{
  const db=new DatabaseSync(':memory:')
  db.exec('create table steps(idx,metadata); create table gen_metadata(idx,data)')
  const usage=(id,extra)=>pb({2:10,3:5,4:2,5:30,9:2,10:3,11:id,...extra})
  const stamp=pb({1:1770000000})
  const step=(n,id,extra)=>db.prepare('insert into steps values(?,?)').run(n,pb({1:stamp,9:usage(id,extra)}))
  const gen=(n,id,at=true)=>db.prepare('insert into gen_metadata values(?,?)').run(n,pb({1:pb({4:usage(id),9:at?pb({4:stamp}):pb({}),19:'gemini-4-neon'})}))
  step(1,'both');step(2,'both');gen(1,'both')
  step(3,'step');step(4,'');step(5,'bad',{9:1})
  gen(2,'conflict');step(6,'conflict',{2:99})
  gen(3,'only');gen(4,'no-time',false)
  const out=[],warnings=[]
  agy(db,'x',r=>out.push(r),w=>warnings.push(w));db.close()
  assert.deepEqual(out.map(r=>[r.key,r.model,r.total]),[['both','gemini-4-neon',47],['step','模型未知',47],['only','gemini-4-neon',47]])
  assert.ok(warnings.includes('无请求时间'))
  assert.ok(warnings.includes('响应计数或模型冲突'))
})
test('OpenCode v2 取代迁移旧表、保留独立子消息、排除分叉复制',()=>{
  const db=new DatabaseSync(':memory:')
  db.exec("create table message(id);create table session_v2(id,directory,fork_session_id,time_created);insert into session_v2 values('s','C:/root','old',1770000000000);create table session_message(id,session_id,type,time_created,data)")
  for(const i of [-1,1,2]){
    const data={model:{id:'o'},tokens:{input:5,output:7,reasoning:2,cache:{read:13,write:3}}}
    if(i===2)data.tokens.total=28
    db.prepare("insert into session_message values(?,'s','assistant',?,?)").run('m'+i,1770000000000+i,JSON.stringify(data))
  }
  const out=[]
  openCode(db,r=>out.push(r),()=>{});db.close()
  assert.deepEqual(out.map(t=>t.total),[30,28])
})

const start=new Date(2026,2,5,23,59).getTime()
const rows=[ [A,10,'Codex',false], [P,17,'Codex',true], [A,23,'AGY',false], [B,41,'Claude',true], [null,59,'AGY',false] ]
  .map(([owner,total,agent,wt],i)=>({owner,total,agent,wt,sid:'x'+i,model:i===2?'gemini':'m',day:localDay(start+i*30000),at:start+i*30000,input:total-1,output:1,cache:0,reason:0}))
const snapshot={start:firstDay(start),rows,members:index.members,stats:{},issues:[],at:start}
const all={range:'all'}
const empty=restore(null).state
const one=edit(empty,{name:'一',keys:[A,P,A],rev:0},index.members)
const id=one.folders[0].id
test('混合分组、空组、重名改名、重启、历史换组、移出、删除、冲突、缺失',()=>{
  const two=edit(one,{name:'二',keys:[],rev:1},index.members)
  const renamed=edit(two,{id,name:'改名',keys:[P,A],rev:2},index.members)
  const stored=restore(JSON.parse(JSON.stringify(renamed))).state
  const moved=edit(stored,{id:two.folders[1].id,name:'二',keys:[A],rev:3},index.members)
  const removed=edit(moved,{id,name:'改名',keys:[],rev:4},index.members)
  const deleted=edit(removed,{id:two.folders[1].id,remove:true,rev:5},index.members)
  for(const [state,expected] of [[one,50],[two,50],[stored,50],[moved,17],[removed,0],[deleted,0]]){
    const r=query(snapshot,state,{...all,scope:id})
    assert.equal(r.total.total,expected)
    assert.equal(r.global.total,91)
    assert.ok(!r.parts.some(t=>t.key==='unknown'))
    assert.equal(r.parts.reduce((n,t)=>n+t.total,0),91)
    assert.equal(r.checks,3) // day 1 Codex, day 2 AGY and Claude
  }
  assert.equal(query(snapshot,deleted,{...all,scope:'loose'}).total.total,91)
  const conflict=structuredClone(two)
  conflict.folders[1].keys=[A]
  assert.deepEqual(query(snapshot,conflict,all).duplicates,[A])
  assert.equal(query(snapshot,conflict,{...all,scope:id}).total.total,17)
  const missing=query({...snapshot,members:index.members.filter(m=>m.key!==A)},one,all)
  assert.ok(missing.members.find(m=>m.key===A).missing)
  assert.throws(()=>edit(one,{name:'一',rev:1,keys:[]},index.members))
})
test('本地跨日、Agent、模型、仅工作树、空日期、未知',()=>{
  const value=opts=>query(snapshot,one,{...all,...opts}).total.total
  assert.equal(value({range:'custom',from:'2026-03-05',to:'2026-03-05'}),27)
  assert.equal(value({agent:'AGY'}),23)
  assert.equal(value({scope:A,model:'gemini'}),23)
  assert.equal(value({worktree:true}),58)
  assert.equal(value({scope:'unknown'}),91)
  assert.deepEqual(query(snapshot,one,all).audit,[
    ['2026-03-05/Codex',27,0,27],
    ['2026-03-06/AGY',23,0,23],
    ['2026-03-06/Claude',41,41,0]
  ])
  assert.equal(value({range:'custom',from:'2026-03-04',to:'2026-03-04'}),0)
  assert.throws(()=>value({range:'custom',from:'2026-03-05',to:'2026-03-04'}))
})
test('全来源统一下限、跨界 Codex 去重差分、未知时间隔离、成员守恒',()=>{
  const start=firstDay(new Date(2025,10,30,19,30).getTime())
  assert.equal(start.day,'2025-11-30')
  assert.equal(firstDay(0),null)
  const p=parser(codex)
  const stamp=ms=>new Date(start.at+ms).toISOString()
  p.send('session_meta',{id:'s1'},stamp(-10))
  p.send('event_msg',tick(vector(100,10)),stamp(-1))
  p.send('event_msg',tick(vector(100,10)),stamp(0))
  p.send('event_msg',tick(vector(112,12),vector(12,2)),stamp(0))
  p.send('event_msg',tick(vector(120,14),vector(8,2)),'invalid')
  p.send('event_msg',tick(vector(125,15),vector(5,1)),stamp(100))
  assert.deepEqual(p.warnings,['无请求时间'])
  const l=ledger(()=>{})
  for(const t of p.out) l.emit(t)
  const base=l.finish(index)
  assert.deepEqual(base.map(b=>b.total),[6,14,110])
  const data={start,members:index.members,rows:base}
  for(const agent of ['AGY','Claude','OpenCode']){
    for(const ms of [-1,0]) data.rows.push({agent,at:start.at+ms,day:localDay(start.at+ms),sid:agent,
      owner:agent==='AGY'?P:agent==='Claude'?B:null,total:11,input:10,output:1,cache:2,reason:1})
  }
  data.rows.push({...base[0],at:null})
  const r=query(data,one,all)
  assert.equal(r.unknownTime,1)
  assert.equal(r.global.total,42)
  assert.equal(r.parts.find(b=>b.key===id).total,31)
  assert.ok(!r.parts.some(b=>b.key==='unknown'))
  assert.equal(r.parts.find(b=>b.key==='loose').total,11)
  assert.equal(query(data,one,{range:'custom',from:'2025-11-01',to:'2025-11-29'}).global.total,0)
  assert.equal(query(data,one,{range:'custom',from:'2025-11-01',to:'2025-11-30',scope:A}).total.total,20)
  for(const range of [7,30,90])assert.equal(query(data,one,{range},start.at+1000).from,start.day)
})
test('本地首次统计日只初始化一次，重启后与文件更新和插件加载时间无关',async()=>{
  const storage=new Map(),handlers={}
  const api={panels:{handle:(k,h)=>handlers[k]=h},storage:{set:(k,v)=>storage.set(k,v),get:k=>storage.get(k)}}
  for(const d of ['2025-11-30','2025-12-18']){
    connect(api,async()=>({...snapshot,start:firstDay(Date.parse(d+'T15:00:00'))}))
    await handlers.view(all)
    await new Promise(ok=>setImmediate(ok))
    const v=await handlers.view(all)
    assert.equal(v.report.start.day,'2025-11-30')
  }
})
test('worker 真实协议、刷新单飞、旧版本写入被拒、冷建一致',async()=>{
  const api={},store=new Map()
  let runs=0
  function activate(){
    connect({panels:{handle:(name,fn)=>api[name]=fn},storage:{get:k=>store.get(k),set:(k,v)=>store.set(k,v)}},async()=>{runs++;return snapshot})
  }
  const wait=()=>new Promise(resolve=>setImmediate(resolve))
  activate()
  assert.ok((await api.view(all)).running);await wait()
  const cmd={keys:[A,P],name:'测试',rev:0}
  const a=await Promise.all([api.save(cmd),api.save(cmd)])
  assert.equal(a[0].ok,true);assert.ok(a[1].error)
  const before=(await api.view(all)).report
  await Promise.all([api.view({...all,refresh:true}),api.view({...all,refresh:true})])
  await wait()
  assert.deepEqual((await api.view(all)).report,before)
  activate();await api.view(all);await wait()
  assert.deepEqual((await api.view(all)).report,before)
  assert.equal(runs,3)
})

test('整批无法归属、已失效成员、无可靠起点不产生选项、会话、卡片和明细',()=>{
  const unassigned={...snapshot,rows:[rows[4],{...rows[0],owner:null},{...rows[3],owner:remote}]}
  for(const data of [unassigned,{...snapshot,start:null}]){
    for(const scope of ['unknown','all',A,'loose',id]){
      const q=query(data,one,{scope,range:'all'})
      assert.deepEqual([q.total.total,q.total.sessions,q.global.n,q.checks],[0,0,0,0])
      for(const k of ['available','agents','models','days','detail','audit'])assert.deepEqual(q[k],[])
      assert.ok(q.parts.every(b=>b.n===0&&b.key!=='unknown'))
      assert.ok(q.people.every(b=>b.total===0&&b.agents.length===0))
    }
  }
})
test('同会话跨日交替归属先差分，排除中段后保留真实末轮，镜像不重复',()=>{
  const p=parser(codex)
  const at=new Date(2025,10,30).getTime()
  p.send('session_meta',{id:'mixed'})
  for(const [ms,cwd,model,curr,last] of [
    [-1,'C:/root','A',vector(50,5,10,2),vector(50,5,10,2)],
    [0,'C:/root','A',vector(60,6,15,2),vector(10,1,5,0)],
    [1,'C:/else','hidden',vector(160,16,85,7),vector(100,10,70,5)],
    [86400000,'C:/root','B',vector(180,19,90,8),vector(20,3,5,1)]
  ]){
    p.send('turn_context',{cwd,model})
    p.send('event_msg',tick(curr,last),new Date(at+ms).toISOString())
  }
  const l=ledger(()=>{})
  for(const r of [...p.out,...p.out]) l.emit({...r})
  const s={...snapshot,start:firstDay(at),rows:l.finish(index)}
  assert.deepEqual(s.rows.map(r=>r.total),[23,110,11,55])
  const before=structuredClone(s)
  const q=query(s,one,all)
  assert.deepEqual(q.total,{key:'selected',nano:0,unpriced:34,total:34,n:2,input:30,output:4,cache:10,reason:1,unknownReason:0,sessions:1})
  assert.deepEqual(q.available,[{agent:'Codex',models:['B','A']}])
  assert.deepEqual(q.detail.map(r=>r.total),[23,11])
  assert.deepEqual(q.days.map(d=>d.total),[23,11])
  assert.deepEqual(q.people.find(p=>p.key===P).agents.map(b=>b.total),[34])
  assert.deepEqual(query(s,one,{...all,scope:'unknown',offset:90}),q)
  assert.equal(query(s,one,{...all,model:'hidden'}).total.n,0)
  assert.equal(query(s,one,{range:'custom',from:'2025-11-30',to:'2025-11-30'}).total.total,11)
  assert.equal(query(s,one,{range:'custom',from:'2025-12-01',to:'2025-12-01'}).total.total,23)
  assert.deepEqual(s,before)
})
test('交错事件分页和会话去重仅按可见记录，换组后分区会话可以相交',()=>{
  const rs=Array.from({length:90},(_,i)=>({...rows[0],key:String(i),owner:[null,A,B][i%3],wt:true}))
  const s={...snapshot,rows:rs}
  const opts={...all,worktree:true}
  const r=query(s,one,opts),page=query(s,one,{...opts,offset:30})
  assert.equal(r.global.sessions,1)
  assert.deepEqual(r.parts.map(t=>[t.total,t.n,t.sessions]),[[300,30,1],[300,30,1]])
  assert.deepEqual([...r.detail,...page.detail].map(t=>t.key),rs.filter(t=>t.owner).map(t=>t.key))
  const changed=edit(one,{name:'二',keys:[B,A],rev:1},index.members)
  assert.deepEqual(query(s,changed,opts).global,r.global)
  assert.equal(query(s,changed,{...opts,scope:'loose'}).total.n,0)
})

// The totals below come from the fixtures, never from keys generated by the ledger.
const boundary=firstDay(new Date(2025,10,30,12).getTime())
const iso=ms=>new Date(boundary.at+ms).toISOString()
function checkMeasured(l,idx,raw,visible){
  const rows=l.finish(idx)
  assert.deepEqual(rows.map(r=>r.total).sort((a,b)=>a-b),raw)
  const r=query({start:boundary,members:idx.members,rows},one,all)
  assert.deepEqual([r.total.n,r.total.total,r.parts.find(p=>p.key===id).total],visible)
  return rows
}
test('Codex 跨界 A B A B C 回放与相同累计的独立重置',()=>{
  for(const reset of [false,true]){
    const p=parser(codex),l=ledger(()=>{})
    p.send('session_meta',{id:'s1'})
    for(const [i,[ms,sum,delta]] of [[-1,10,10],[0,30,20],[-1,10,10],[0,30,20],[1,45,15]].entries()){
      p.send('turn_context',{turn_id:reset&&i>=2?'independent':'original'})
      p.send('event_msg',tick(vector(sum,0),vector(delta,0)),iso(ms))
    }
    assert.deepEqual(p.warnings,reset?['累计重置']:[])
    for(const r of p.out) l.emit(r)
    const rs=checkMeasured(l,index,reset?[10,10,15,20,20]:[10,15,20],reset?[3,55,55]:[2,35,35])
    assert.equal(rs.reduce((s,r)=>s+r.total,0),reset?75:45)
  }
})
test('三代 Codex 分叉全部六种顺序只保留根轮和各自新增',()=>{
  for(const extra of [false,true])for(const order of ['PQR','PRQ','QPR','QRP','RPQ','RQP']){
    const l=ledger(()=>{})
    for(const sid of order){
      const p=parser(codex)
      p.send('session_meta',{id:sid,cwd:'C:/root',forked_from_id:({Q:'P',R:'Q'})[sid]})
      p.send('turn_context',{turn_id:'shared'})
      p.send('event_msg',tick(vector(10,0)),iso(0))
      if(extra&&sid!=='P'){
        p.send('turn_context',{turn_id:'own-'+sid})
        p.send('event_msg',tick(vector(14,0),vector(4,0)),iso(1))
      }
      p.out.forEach(l.emit)
    }
    const rows=checkMeasured(l,index,extra?[4,4,10]:[10],extra?[3,18,18]:[1,10,10])
    assert.equal(rows.find(r=>r.total===10).sid,'P')
    if(extra) assert.deepEqual(rows.filter(r=>r.total===4).map(r=>r.sid).sort(),['Q','R'])
  }
  const l=ledger(()=>{})
  for(const id of ['R','P','Q']){
    const parse=codex(l.emit,()=>{})
    const send=(type,payload)=>parse(Buffer.from(JSON.stringify({type,payload,timestamp:iso(0)})),1)
    send('session_meta',{id,cwd:'C:/root',forked_from_id:({Q:'P',R:'Q'})[id]})
    if(id==='Q')continue // A parent may supply only metadata.
    send('turn_context',{turn_id:'shared'})
    send('event_msg',tick(vector(10,0)))
  }
  assert.equal(checkMeasured(l,index,[10],[1,10,10])[0].sid,'P')
})
const agyIndex=resolveIndex({...fixture,sessions:[session('ag','home','folder:a','AGY')]})
function replayAGY(copies,conflict=false){
  const warnings=[],l=ledger(w=>warnings.push(w))
  for(const rows of copies){
    const db=new DatabaseSync(':memory:')
    try {
      db.exec('create table steps(idx,metadata); create table gen_metadata(idx,data)')
      for(const [i,{step,time=true,model='gemini-test',input=10}] of rows.entries()){
        const u=pb({2:input,3:5,4:2,5:30,9:2,10:3,11:'same-response'})
        const stamp=time?pb({1:Math.floor(boundary.at/1000)+1}):pb({})
        if(step) db.prepare('insert into steps values(?,?)').run(i,pb({1:stamp,9:u}))
        else db.prepare('insert into gen_metadata values(?,?)').run(i,pb({1:pb({4:u,9:pb({4:stamp}),19:model})}))
      }
      agy(db,'ag',l.emit,w=>warnings.push(w))
    } finally {db.close()}
  }
  const rows=checkMeasured(l,agyIndex,conflict?[]:[47],conflict?[0,0,0]:[1,47,47])
  if(conflict) assert.ok(warnings.some(w=>w.includes('冲突')))
  else {
    assert.equal(rows[0].at,boundary.at+1000)
    assert.equal(rows[0].owner,A)
    assert.deepEqual([rows[0].input,rows[0].output,rows[0].cache,rows[0].reason],[42,5,32,2])
  }
  return rows[0]
}
test('AGY 重复 steps 或 gen 互补时间，两个顺序均计入 Bot 47',()=>{
  for(const step of [true,false])for(const reverse of [false,true]){
    const pair=[{step,time:false},{step}]
    if(reverse)pair.reverse()
    for(const copies of [[pair],pair.map(x=>[x])])
      assert.equal(replayAGY(copies).model,step?'模型未知':'gemini-test')
  }
})
test('AGY 跨库互补模型和时间，已知模型或计数冲突不受读取顺序影响',()=>{
  for(const reverse of [false,true]){
    const order=pair=>reverse?pair.toReversed():pair
    for(const other of [[{}],[{time:false}],[{step:true},{}]]){
      assert.equal(replayAGY(order([[{step:true}],other])).model,'gemini-test')
    }
    assert.equal(replayAGY([order([{model:''},{time:false}])]).model,'gemini-test')
    for(const other of [{model:'other'},{input:12},{step:true,input:12}]){
      const pair=order([{},other])
      replayAGY([pair],true)
      replayAGY(pair.map(x=>[x]),true)
      replayAGY(order([pair,[{step:true}]]),true)
    }
  }
})
