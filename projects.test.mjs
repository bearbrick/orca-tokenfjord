import test from 'node:test'
import assert from 'node:assert/strict'
import {identity,resolveIndex} from './identity.mjs'
import {edit,query,restore} from './groups.mjs'
import {firstDay,localDay} from './scan.mjs'
import {connect} from './worker.mjs'

const a='11111111-1111-4111-8111-111111111111'
const b='22222222-2222-4222-8222-222222222222'
const hostId='local',config='cfg-A',remote='ssh:elsewhere'
const project=id=>identity('project',id)
const key=project(a),former=project('archive:'+a),named=project(config)
const p=(id,path)=>({id,name:'相同名字',hostId,path})
const setup=(repoId,projectId,path)=>({hostId,repoId,projectId,path})
const session=(sid,ws)=>({agent:'Codex',host:'local',sid,chat:sid,ws,kind:'git-worktree'})
const current=a+'::C:/new',past=a+'::D:/past::workspace:'+b
const data={
  projects:[p(a,'C:/new'),p(b,'C:/other'),{...p(a,'C:/new'),hostId:remote}],
  setups:[setup(a,config,'C:/new'),setup(b,'cfg-B','C:/other'),{...setup(a,'cfg-B','C:/other'),hostId:remote}],
  history:[past],workers:['child'],sessions:[session('child',past),session('main',current)],
  workspaces:[{id:current,projectId:config,path:'C:/new',hostId,kind:'worktree'},
    {id:current,projectId:a,path:'C:/new',hostId,kind:'worktree'}]
}
const idx=resolveIndex(data)
const api=(i,sid)=>i.resolve({agent:'Codex',sid})
const start=firstDay(new Date(2025,10,30,14).getTime())
const row=(owner,total,agent='Codex',day=0)=>{
  const at=start.at+86400000*day
  return {owner,agent,day:localDay(at),at,model:agent==='AGY'?'M2':'M1',key:agent+total,sid:agent+total,
    wt:true,total,input:total-2,output:2,reason:1,cache:1}
}
// Four visible events worth 11 + 13 + 17 + 19. Unknown and pre-start
// events must never affect any card, rank, filter or page.
const snap={start,at:start.at,issues:[],stats:{},members:idx.members,
  rows:[row(key,11),row(named,13),row(former,17,'AGY',1),row(project(b),19),row(null,101),row(key,211,'Codex',-1)]}
const folder=(id,keys)=>({id:'g-'+id,name:id,keys})
const same={rev:2,folders:[folder('1',[key,former,named,former])]}
const split={rev:2,folders:[folder('1',[former]),folder('2',[named,key])]}
const report=(state,q={})=>query(snap,state,{range:'all',...q})

const AID='abcdef01-1234-4abc-8abc-0123456789ab'
const CID='cdefab01-1234-4abc-8abc-0123456789ab'
const collisionKey=project(CID),activeKey=project(AID),historicKey=project('archive:'+CID)
const legacyGroup=k=>({rev:2,folders:[folder('1',[k])]})
test('多仓配置 C 与历史仓库 C 共用旧键，真实面板确认、直勾、切换和移组冷启动读回',async()=>{
  const confirmed=JSON.stringify(['local','project',CID,'config'])
  const old=CID+'::D:/old'
  for(const reversed of [false,true])for(const profile of [false,true]){
    const store=new Map([['localSince.v1',start]])
    let handlers,flip=reversed
    async function reopen(scope='g-1'){
      const order=xs=>flip?xs.toReversed():xs
      const projects=profile?[{...p(CID),idSource:'config'}]:[p(AID,'C:/new'),p(b,'C:/second')]
      const index=resolveIndex({projects:order(projects),
        setups:order([setup(AID,CID,'C:/new'),setup(b,CID,'C:/second')]),
        history:order([old,AID+'::C:/new']),
        workspaces:[{hostId,id:old,projectId:CID,kind:'worktree',path:'D:/old'}]})
      const s=pair(index,[10,50])
      s.members=order(s.members)
      flip=!flip
      assert.deepEqual(s.rows.map(r=>r.owner),[confirmed,historicKey])
      assert.equal(index.resolve({cwd:'C:/second'}).owner,confirmed)
      handlers={}
      connect({panels:{handle:(k,h)=>handlers[k]=h},storage:{
        get:k=>structuredClone(store.get(k)),set:(k,v)=>store.set(k,JSON.parse(JSON.stringify(v)))
      }},async()=>s)
      await handlers.view({range:'all'})
      await new Promise(ok=>setImmediate(ok))
      const {report:r}=await handlers.view({scope,range:'all'})
      assert.equal(r.global.total,60)
      assert.equal(r.parts.reduce((n,f)=>n+f.total,0),60)
      assert.deepEqual(r.duplicates,[])
      return r
    }
    const raw=()=>store.get('folders.v1')
    const stored=()=>raw().folders.map(f=>f.keys)
    async function save(keys,changes={}){
      const result=await handlers.save({rev:raw().rev,id:'g-1',name:'改名',keys,...changes})
      assert.equal(result.ok,true,result.error)
      return reopen(result.id)
    }
    for(const [target,total] of [[confirmed,10],[historicKey,50],[null,0]]){
      store.set('folders.v1',legacyGroup(collisionKey))
      const first=await reopen()
      assert.deepEqual(first.pending,[{key:collisionKey,choices:[confirmed,historicKey].sort()}])
      assert.equal(first.total.total,0)
      const renamed=await save([collisionKey])
      assert.deepEqual([renamed.total.total,renamed.pending.length,raw().folders[0].name],[0,1,'改名'])
      assert.deepEqual(stored(),[[collisionKey]])
      const chosen=await save([],{resolve:[{key:collisionKey,target}]})
      const keys=target?[target]:[]
      assert.deepEqual(stored(),[keys])
      assert.deepEqual([chosen.total.total,chosen.pending.length],[total,0])
      assert.equal((await save(keys)).total.total,total)
      assert.deepEqual(stored(),[keys])
    }
    store.set('folders.v1',{rev:0,folders:[]})
    await reopen('all')
    const added=await save([confirmed],{id:undefined,name:'新组'})
    assert.deepEqual([added.total.total,added.pending.length],[10,0])
    assert.deepEqual(stored(),[[confirmed]])
    const moved=await save([confirmed],{id:undefined,name:'换组'})
    assert.deepEqual(stored(),[[],[confirmed]])
    assert.equal(moved.total.total,10)
    assert.equal((await reopen(added.scope)).total.total,0)
    assert.equal((await save([historicKey],{id:moved.scope})).total.total,50)
    assert.deepEqual(stored(),[[],[historicKey]])
    assert.equal((await save([],{id:moved.scope})).total.total,0)
    assert.deepEqual(stored(),[[],[]])
    assert.equal((await reopen('loose')).total.total,60)
  }
})
test('多仓配置 C 无同号历史时兼容旧组，标记键不与异主机或大小写不同的配置混用',()=>{
  const i=resolveIndex({projects:[p(AID),p(b)],setups:[setup(AID,CID,'C:/new'),setup(b,CID,'C:/second')]})
  const saved=legacyGroup(collisionKey),s=pair(i,[10,50])
  const r=query(s,saved,{range:'all',scope:'g-1'})
  assert.deepEqual([r.total.total,r.pending.length],[10,0])
  assert.deepEqual(saved,legacyGroup(collisionKey))
  for(const k of [JSON.stringify([remote,'project',CID,'config']),project(CID.toUpperCase()),
    JSON.stringify(['local','project',CID.toUpperCase(),'config']),project('config:'+CID)])
    assert.equal(query(s,legacyGroup(k),{scope:'g-1',range:'all'}).total.total,0)
})
function pair(i,values){
  const rows=['C:/new','D:/old'].map((cwd,n)=>row(i.resolve({cwd}).owner,values[n]))
  return {...snap,members:i.members,rows}
}
test('配置 ID 恰等于另一仓库 UUID，原键待确认，改名及反序重开保留两项 10 / 50',()=>{
  const configProject={...p(CID,'C:/new'),idSource:'config'}
  for(const projects of [[configProject],[p(CID,'C:/new')],[p(AID,'C:/new')],[configProject,p(AID,'C:/new')]]){
    const cases=[false,true].map(reverse=>{
      const old=CID+'::D:/old'
      const i=resolveIndex({projects:reverse?projects.toReversed():projects,
        setups:[setup(AID,CID,'C:/new')],history:reverse?[old,AID+'::C:/new']:[AID+'::C:/new',old],
        workspaces:[{id:old,kind:'worktree',projectId:CID,hostId,path:'D:/old'}],
        sessions:[session('old',old),session('new',AID+'::C:/new')]})
      assert.equal(api(i,'old').owner,historicKey)
      assert.equal(api(i,'new').owner,activeKey)
      const s=pair(i,[10,50])
      if(reverse)s.members=s.members.toReversed()
      return s
    })
    for(const [s,next] of [cases,cases.toReversed()]){
      const saved=legacyGroup(collisionKey)
      const q=(state,scope)=>query(s,state,{range:'all',scope})
      const group=q(saved,'g-1')
      assert.deepEqual([group.global.total,group.total.total,q(saved,'loose').total.total],[60,0,60])
      assert.deepEqual([q(saved,activeKey).total.total,q(saved,historicKey).total.total],[10,50])
      assert.equal(q(saved,collisionKey).ambiguousScope,true)
      assert.deepEqual(group.pending,[{key:collisionKey,choices:[activeKey,historicKey].sort()}])
      assert.deepEqual(group.state,saved)
      const renamed=edit(saved,{id:'g-1',rev:2,name:'新名',keys:[collisionKey]},s.members)
      assert.deepEqual(renamed.folders[0].keys,[collisionKey])
      const reopened=JSON.parse(JSON.stringify(renamed))
      const show=state=>query(next,state,{range:'all',scope:'g-1'})
      assert.deepEqual(show(reopened).pending,group.pending)
      for(const [target,amount] of [[activeKey,10],[historicKey,50],[null,0]]){
        const chosen=edit(reopened,{rev:3,id:'g-1',name:'新名',keys:[],resolve:[{key:collisionKey,target}]},next.members)
        const after=show(JSON.parse(JSON.stringify(chosen)))
        assert.deepEqual([after.total.total,after.global.total,after.pending.length],[amount,60,0])
        assert.deepEqual(chosen.folders[0].keys,target?[target]:[])
      }
      assert.throws(()=>edit(reopened,{rev:3,id:'g-1',name:'新名',keys:[],
        resolve:[{key:collisionKey,target:project('unrelated')}]},next.members))
    }
  }
})
test('只有仓库 UUID 和工作树前缀忽略大小写，大小写旧键均只计 7 + 10',()=>{
  const upper=AID.toUpperCase(),mixed='AB'+AID.slice(2)
  for(const [host,setupId,ws] of [[upper,AID,AID],[AID,upper,mixed],[mixed,AID,upper]]){
    const i=resolveIndex({projects:[p(host,'C:/new')],setups:[setup(setupId,'cfg-A','C:/new')],
      history:[AID+'::D:/old',upper+'::D:/old'],
      workspaces:[{id:ws+'::C:/new',hostId,projectId:'cfg-A',kind:'worktree',path:'C:/new'}],
      sessions:[{...session('work',upper+'::C:/new'),kind:null},session('prev',mixed+'::D:/old')]})
    assert.deepEqual(i.members.map(m=>m.key),[activeKey])
    assert.equal(api(i,'work').owner,activeKey)
    assert.equal(api(i,'work').wt,true)
    assert.equal(api(i,'prev').owner,activeKey)
    const s=pair(i,[7,10])
    for(const id of [upper,mixed,AID,'archive:'+upper,'archive:'+mixed,'cfg-A']){
      const old=project(id),saved=legacyGroup(old)
      const r=query(s,saved,{scope:'g-1',range:'all'})
      assert.deepEqual([r.global.total,r.total.total,r.total.n],[17,17,2])
      assert.equal(query(s,saved,{scope:old,range:'all'}).total.total,17)
      assert.deepEqual(r.state.folders[0].keys,[activeKey])
      assert.deepEqual(r.pending,[])
    }
    for(const k of [project('CFG-A'),identity('project',upper,remote),identity('bot',upper)])
      assert.equal(query(s,legacyGroup(k),{scope:'g-1',range:'all'}).total.total,0)
    const distinct=resolveIndex({projects:[p('cfg-A','C:/new'),p('cfg-a','D:/old')]})
    assert.notEqual(distinct.resolve({cwd:'C:/new'}).owner,distinct.resolve({cwd:'D:/old'}).owner)
  }
})
test('重复别名不以最后写入为准，按组单独确认，不覆盖另一个组的原键',()=>{
  const members=[activeKey,historicKey].map(key=>({key,aliases:[collisionKey,collisionKey]}))
  const state={rev:1,folders:[folder('1',[collisionKey]),folder('2',[collisionKey])]}
  for(const list of [members,members.toReversed()]){
    const r=restore(state,list)
    assert.equal(r.canonical(collisionKey),collisionKey)
    assert.equal(r.owners.size,0)
    const next=edit(state,{id:'g-1',rev:1,name:'新名',keys:[activeKey]},list)
    assert.deepEqual(next.folders.map(f=>f.keys),[[activeKey],[collisionKey]])
    assert.equal(restore(next,list).pending.size,1)
  }
})

test('历史 C 再次列入当前仓库时，仍需区分项目配置 C，手选结果可重开',()=>{
  for(const reverse of [false,true]){
    const order=xs=>reverse?xs.toReversed():xs
    const i=resolveIndex({projects:order([p(AID,'C:/new'),p(CID,'D:/old')]),
      setups:order([setup(AID,CID,'C:/new'),setup(CID,'cfg-C','D:/old')]),
      history:[CID+'::D:/old']})
    const s=pair(i,[10,50]),saved=legacyGroup(collisionKey)
    const show=state=>query(s,state,{scope:'g-1',range:'all'})
    assert.deepEqual(show(saved).pending,[{key:collisionKey,choices:[activeKey,historicKey].sort()}])
    assert.equal(show(saved).global.total,60)
    for(const [target,total] of [[activeKey,10],[historicKey,50]]){
      const state=edit(saved,{id:'g-1',rev:2,name:'已选',keys:[],resolve:[{key:collisionKey,target}]},i.members)
      const report=show(JSON.parse(JSON.stringify(state)))
      assert.deepEqual([report.pending.length,report.total.total],[0,total])
    }
  }
})

test('宿主、配置和混合读序得到同一身份，精确区分同名、跨主机、历史 Worker 与根目录',()=>{
  const local=[p(config,'C:/new'),p('cfg-B','C:/other')]
  for(const projects of [data.projects,local,[...local,...data.projects]])for(const reverse of [false,true]){
    const input={...data,projects}
    const i=resolveIndex(Object.fromEntries(Object.entries(input).map(([k,v])=>[k,reverse?v.toReversed():v])))
    assert.deepEqual(i.members.map(m=>m.key).sort(),[key,project(b)])
    assert.deepEqual(i.members.find(m=>m.key===key).aliases,[former,named].sort())
    assert.equal(api(i,'child').owner,key)
    assert.equal(api(i,'main').owner,key)
    for(const cwd of ['c:/NEW','D:/Past']){
      assert.equal(i.resolve({cwd}).owner,key)
      assert.equal(i.resolve({cwd}).wt,true)
    }
    assert.equal(i.resolve({cwd:'C:/other'}).owner,project(b))
    assert.equal(i.resolve({cwd:'C:/new/sub'}).owner,null)
    const foreign=identity('project','archive:'+a,remote)
    assert.equal(restore(null,i.members).canonical(foreign),foreign)
  }
})

test('同仓配置冲突、路径复用、同一会话多身份均隔离，顺序无关',()=>{
  for(const reverse of [false,true]){
    const ordered=xs=>reverse?xs.toReversed():xs
    const bad=resolveIndex({...data,setups:ordered([...data.setups,setup(a,'other-id','C:/new')])})
    assert.equal(api(bad,'child').owner,null)
    assert.equal(bad.resolve({cwd:'C:/new'}).owner,null)
    assert.equal(restore(null,bad.members).canonical(former),former)
    const reused=resolveIndex({...data,history:ordered([past,b+'::D:/past'])})
    assert.equal(reused.resolve({cwd:'d:/past'}).owner,null)
    assert.equal(api(reused,'child').owner,key)
    const collision=resolveIndex({...data,sessions:ordered([...data.sessions,session('main',b+'::C:/other')])})
    assert.equal(api(collision,'main').owner,null)
    const incompatible=resolveIndex({...data,workspaces:ordered([...data.workspaces,{...data.workspaces[0],projectId:b}])})
    assert.equal(api(incompatible,'main').owner,null)
    assert.equal(incompatible.resolve({cwd:'c:/new'}).owner,null)
  }
})

test('仅凭项目明确列出的多仓关系合并，未知历史仓库单列',()=>{
  const multi=resolveIndex({...data,setups:[setup(a,config,'C:/new'),setup(b,config,'C:/other')]})
  assert.equal(multi.members.length,1)
  assert.equal(api(multi,'child').owner,named)
  assert.equal(multi.resolve({cwd:'c:/other'}).owner,named)
  const archive=resolveIndex({history:[past]})
  assert.equal(archive.members.length,1)
  assert.equal(archive.resolve({cwd:'d:/past'}).owner,former)
  assert.equal(restore(null,archive.members).canonical(key),former)
})

test('升级同组去重，旧成员筛选、明细、分项与每日一致，读取不修改存储',()=>{
  const before=structuredClone(same)
  for(const scope of ['g-1',former,key,named]){
    const r=report(same,{scope})
    assert.equal(r.scope,scope==='g-1'?scope:key)
    assert.deepEqual(r.state.folders[0].keys,[key])
    assert.equal(r.detail.length,3)
    assert.ok(r.detail.every(t=>t.owner===key))
    assert.deepEqual([r.total.n,r.total.total,r.total.cache,r.total.reason,r.global.total],[3,41,3,3,60])
    assert.deepEqual(r.people[0].agents.map(t=>t.total),[24,17])
    assert.equal(report(same,{scope,worktree:true,agent:'AGY',model:'M2'}).total.total,17)
    assert.equal(report(same,{scope,range:'custom',from:start.day,to:start.day}).total.total,24)
  }
  assert.equal(report(same,{scope:'loose'}).total.total,19)
  assert.deepEqual(before,same)
})

test('升级跨组冲突暂留未分组，改名或删除不选赢家，明确勾选后可换组',()=>{
  for(const state of [split,{...split,folders:split.folders.toReversed()}]){
    assert.deepEqual(report(state).duplicates,[key])
    assert.equal(report(state,{scope:'g-1'}).total.total,0)
    assert.equal(report(state,{scope:'g-2'}).total.total,0)
    assert.equal(report(state,{scope:'loose'}).total.total,60)
    const renamed=edit(state,{rev:2,id:'g-1',name:'甲',keys:[]},idx.members)
    assert.deepEqual(report(renamed).duplicates,[key])
    const removed=edit(renamed,{rev:3,id:'g-2',remove:true},idx.members)
    assert.equal(report(removed,{scope:'loose'}).total.total,60)
    const chosen=edit(renamed,{rev:3,id:'g-2',name:'乙',keys:[former,named]},idx.members)
    assert.deepEqual(report(chosen).duplicates,[])
    assert.equal(report(chosen,{scope:'g-2'}).total.total,41)
    const moved=edit(chosen,{rev:4,id:'g-1',name:'甲',keys:[key]},idx.members)
    assert.equal(report(moved,{scope:'g-1'}).total.total,41)
    assert.equal(report(moved,{scope:'g-2'}).total.total,0)
  }
})

test('旧存储重开刷新不隐式写回，手选后只存一个成员键，并发旧版本拒绝',async()=>{
  const map=new Map([['folders.v1',structuredClone(split)],['localSince.v1',start]]),handlers={}
  const api={panels:{handle:(k,h)=>handlers[k]=h},storage:{get:k=>map.get(k),set:(k,v)=>map.set(k,v)}}
  const view=async()=>{
    await handlers.view({range:'all',refresh:true})
    await new Promise(ok=>setImmediate(ok))
    return (await handlers.view({range:'all',scope:former})).report
  }
  connect(api,async()=>snap)
  assert.deepEqual((await view()).duplicates,[key])
  assert.deepEqual(map.get('folders.v1'),split)
  const cmd={rev:2,id:'g-1',name:'甲',keys:[former,key]}
  assert.ok((await handlers.save(cmd)).ok)
  assert.ok((await handlers.save(cmd)).error)
  assert.deepEqual(map.get('folders.v1').folders.map(f=>f.keys),[[key],[]])
  connect(api,async()=>structuredClone(snap))
  for(let i=0;i<2;i++){
    const r=await view()
    assert.deepEqual([r.scope,r.total.total,r.global.total,r.duplicates.length],[key,41,60,0])
  }
  for(const invalid of [null,{day:start.day,at:0},{...start,at:start.at+1}]){
    const r=query({...snap,start:invalid},same,{range:'all'})
    assert.equal(r.start,null)
    assert.equal(r.total.n,0)
  }
})
