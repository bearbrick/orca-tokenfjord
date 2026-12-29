import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {dataRoot,hash,privateDir,restoreCache,unpack} from './cache.mjs'
import {identity,resolveIndex,sourcePath} from './identity.mjs'
import {discover,firstDay,scan} from './scan.mjs'
import {incremental} from './incremental.mjs'
import {query} from './groups.mjs'
import {quote} from './pricing.mjs'
import {usageClient} from './cli.mjs'
import {artifactClient,registerCards} from './share.mjs'

const manifest=JSON.parse(fs.readFileSync(new URL('./orca-plugin.json',import.meta.url)))
const mac='/Applications/Orca 测试.app/Contents/Resources/bin/orca'
const platforms=[
  ['win32','C:\\Users\\测 试','C:\\Users\\测 试\\AppData\\Roaming\\orca','D:\\Orca & Co\\resources\\bin\\orca.exe'],
  ['darwin','/Users/测 试','/Users/测 试/Library/Application Support/orca',mac],
  ['linux','/home/测 试','/home/测 试/.config/orca','/home/测 试/.config/orca/linux-orca-cli-shim/orca']
]
const owner=identity('project','p'),hostId='local',agent='Codex'
const project=(id,path)=>({id,path,hostId,name:'同名'})
const line=data=>JSON.stringify(data)+'\n'
const at=Date.now(),timestamp=new Date(at).toISOString()

test('POSIX project, Bot and archived roots retain case, separators and exact boundaries',()=>{
  const root='/Users/中文 Space/Repo',other=root.toLowerCase(),bot=root+'\\foo'
  const uuid='12345678-1111-2222-3333-444444444444'
  const data={projects:[project('p',root),project('q',other),{...project('r',root),hostId:'ssh:server'}],
    bots:[{hostId,id:'b',folderWorkspaceId:'folder'}],folders:[{id:'folder',folderPath:bot}],
    history:[uuid+'::/旧/一\\二::workspace:'+uuid],sessions:[{sid:'remote',host:'ssh:server',agent,chat:'x'}]}
  const idx=resolveIndex(data),masked=idx.masked(hash)
  for(const [cwd,expected,sid='free'] of [
    [root+'/./',owner],[root.replace('/Repo','//Repo'),owner],[other,identity('project','q')],
    [bot,identity('bot','b')],['/旧/一\\二',identity('project','archive:'+uuid)],
    [root+'/foo',null],[root+'2',null],[root+' ',null],[root+'/child/..',null],
    [root,null,'remote'],['/',null],['./Repo',null],[root+'\0',null]
  ]){
    assert.equal(idx.resolve({agent,cwd,sid}).owner,expected)
    assert.equal(masked.resolve({agent,cwd:hash(sourcePath(cwd)),sid:hash(sid)}).owner,expected)
  }
  assert.equal(idx.members.find(m=>m.historical).name,'历史仓库 · 一\\二')
  assert.equal(idx.resolve({agent:'DeepSeek',cwd:root}).owner,null)
  assert.equal(idx.resolve({agent,cwd:bot,parent:'x'}).owner,null)
  for(const value of [{projects:[project('p',root),project('q',root)]},
    {folders:[{id:'folder',folderPath:root}]},{partial:true},{history:[uuid+'::'+root]}]){
    assert.equal(resolveIndex({...data,...value}).resolve({agent,cwd:root}).owner,null)
  }
  assert.equal(sourcePath('\\\\SERVER\\Share\\Repo\\'),'\\\\server\\share\\repo')
  assert.equal(sourcePath('D:/Test/Folder'),'d:\\test\\folder')
  assert.equal(dataRoot({XDG_CONFIG_HOME:'/另 一处'},'/home/test','linux'),'/另 一处/orca')
  assert.equal(dataRoot({XDG_CONFIG_HOME:'tmp'},'/home/test','linux'),'/home/test/.config/orca')
  assert.equal(dataRoot({APPDATA:'D:\\custom'},'C:\\user','win32'),'D:\\custom\\orca')
})

test('reject screen reader, unrelated or ambiguous launchers, other installs and traversal',()=>{
  const profile='/home/p/.config/orca',root=profile+'/plugins/bearbrick.tokenfjord/'+'a'.repeat(64)
  for(const platform of ['linux','darwin'])for(const command of [
    'orca','orca-ide','/usr/bin/orca','/tmp/orca','/tmp/plugins/orca-ide','/tmp/orca.exe',
    '/other/linux-orca-cli-shim/orca',profile+'/../linux-orca-cli-shim/orca',
    '/tmp/../Orca.app/Contents/Resources/bin/orca','/usr/bin/orca-ide --help',platform==='linux'?mac:'/usr/bin/orca-ide'
  ]){
    const env={ORCA_CLI_COMMAND:command,ORCA_USER_DATA_PATH:profile,ORCA_APP_RESOURCES_PATH:'/opt/Orca/resources'}
    assert.equal(usageClient(manifest,{root,platform,env}),null)
    assert.equal(artifactClient(command,undefined,{platform,env}),null)
  }
  const env={ORCA_USER_DATA_PATH:profile,ORCA_CLI_COMMAND:profile+'/linux-orca-cli-shim/orca'}
  for(const r of [root+'/more',root.slice(0,-1),root.replace('bearbrick','x'),root.replace('/p/','/P/'),
    root.replace('/p/','/p2/'),root.replace('/plugins/','/../plugins/')]){
    assert.equal(usageClient(manifest,{root:r,platform:'linux',env}),null)
  }
  for(const [platform,resources] of [['darwin','/Applications/Orca.app/Contents/Resources'],['linux','/opt/Orca/resources']]){
    const options={platform,resources,env:{ORCA_USER_DATA_PATH:profile}}
    assert.equal(typeof usageClient(manifest,{root,...options}),'function')
    assert.equal(typeof artifactClient(undefined,undefined,options),'function')
    assert.equal(usageClient(manifest,{...options,root,resources:null}),null)
    assert.equal(artifactClient(undefined,undefined,{...options,resources:null}),null)
  }
})

for(const [platform,home,profile,command] of platforms){
  test(platform+' profile, owning panel, isolated launcher and explicit share consent (mock)',async()=>{
    assert.equal(dataRoot({},home,platform),profile)
    assert.equal(dataRoot({ORCA_USER_DATA_PATH:profile+' 2'},home,platform),profile+' 2')
    assert.equal(dataRoot({ORCA_USER_DATA_PATH:'relative'},home,platform),null)
    const env={ORCA_USER_DATA_PATH:profile,ORCA_CLI_COMMAND:command,HOME:home,
      ORCA_ENVIRONMENT:'remote',ORCA_PAIRING_CODE:'private',BASH_ENV:'bad',PATH:'bad'}
    const calls=[]
    const run=(cmd,args,options,cb)=>{
      calls.push({cmd,args,options})
      const result=args[0]==='plugin'?{kind:'panel',pluginKey:args[2],panelId:'usage'}:{shareUrl:'https://share.onorca.dev/mock'}
      cb(null,JSON.stringify({ok:true,result}))
    }
    for(const key of ['bearbrick.tokenfjord','local.tokenfjord']){
      const root=profile+'/plugins/'+key+'/'+'b'.repeat(64)
      const open=usageClient(manifest,{platform,env,root,run})
      assert.equal(await open(),true)
      assert.deepEqual(calls.at(-1).args,['plugin','open',key,'--panel','usage','--environment','local','--json'])
    }
    const handlers={},snapshot={at:Date.now(),start:firstDay(at),members:[{key:owner,type:'project',host:'local'}],
      rows:[{agent,owner,at,day:firstDay(at).day,total:12,input:11,output:1,cache:0,model:'demo',sid:'x'}]}
    const bind=client=>registerCards({handle:(k,f)=>handlers[k]=f},()=>({snapshot}),async()=>({rev:1,mode:'orca'}),
      async()=>({list:[]}),client)
    bind(null)
    const offline=await handlers.annual({})
    assert.ok(offline.card&&!offline.id)
    const share=artifactClient(undefined,run,{platform,env})
    let job
    bind(svg=>job=share(svg))
    const {id}=await handlers.annual({})
    assert.equal((await handlers.publishCard({id,style:'A'})).state,'unavailable')
    assert.equal(calls.length,2)
    const request={id,style:'B',confirm:'orca-public'}
    assert.equal((await handlers.publishCard(request)).state,'publishing')
    await job
    assert.equal(handlers.cardResult({id}).state,'published')
    assert.equal((await handlers.publishCard(request)).state,'unavailable')
    assert.equal(calls.length,3)
    const file=calls[2].args[2]
    assert.deepEqual(calls[2].args,['artifacts','share',file,'--json'])
    assert.equal(fs.existsSync(file),false)
    const missing=artifactClient(undefined,(_cmd,_args,_opts,cb)=>cb(Object.assign(Error('path'),{code:'ENOENT'})),{platform,env})
    assert.deepEqual(await missing('<svg/>'),{state:'unavailable',cleanup:false})
    for(const call of calls){
      assert.equal(call.cmd,command)
      assert.equal(call.options.shell,false)
      assert.equal(call.options.env.ORCA_USER_DATA_PATH,profile)
      assert.doesNotMatch(JSON.stringify(call.options.env),/private|remote|bad/)
    }
  })
}

// The filesystem and databases are real and private to this test. Project paths
// in the profile and logs are synthetic, including on a different host OS.
function profileFixture(t,cwd,oldWorkspace){
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'fjord-测试 #'))
  t.after(()=>tmp.remove())
  const home=tmp.path,root=path.join(home,'Orca profile')
  const file=relative=>{
    const name=path.join(home,relative)
    fs.mkdirSync(path.dirname(name),{recursive:true})
    return name
  }
  function database(name,fill){
    const db=new DatabaseSync(file(name))
    try{fill(db)}finally{db.close()}
  }
  const ws='repo::'+cwd
  const uuid='98765432-1234-4321-aaaa-012345678910'
  fs.writeFileSync(file('Orca profile/orca-stats.json'),line({aggregates:{firstEventAt:at-86400000}}))
  database('Orca profile/profiles/local-default/profile-state.db',db=>{
    db.exec('create table profile_state_documents(domain,payload); create table profile_state_document_parts(domain,part_key,payload)')
    const rows=db.prepare('insert into profile_state_documents values(?,?)')
    rows.run('projects',line([{id:'p',displayName:'演示'}]))
    rows.run('projectHostSetups',line([{projectId:'p',repoId:'repo',path:cwd,hostId}]))
    rows.run('bots',line([{id:'bot',hostId,chatSessionId:'bot-chat'}]))
    db.prepare('insert into profile_state_document_parts values(?,?,?)').run('worktreeMeta',line([ws]),line({hostId,projectId:'p'}))
  })
  database('Orca profile/orchestration.db',db=>{
    db.exec('create table dispatch_contexts(assignee_orca_session_id); create table bot_conversation_acts_for(session_id)')
  })
  database('Orca profile/agent-session-domain.db',db=>{
    db.exec('create table agent_session_records(session_id,record_json)')
    const row=db.prepare('insert into agent_session_records values(?,?)')
    for(const [chat,agent,nativeId,executionHostId] of [
      ['bot-chat','antigravity',uuid,'local'],['main','dsh','deep','local'],['elsewhere','claude','foreign','ssh:other']
    ])row.run(chat,line({location:{workspaceId:ws,workspaceKind:'git-worktree',executionHostId},
      providerHandleChain:[{handle:{agent,nativeId}}]}))
    if(oldWorkspace)row.run('past',line({
      location:{workspaceId:oldWorkspace,workspaceKind:'git-worktree',executionHostId:'local'},
      providerHandleChain:[{handle:{agent:'claude',nativeId:'mapped'}}]}))
  })
  return {home,root,file,database,uuid}
}

const pastRepo='abcde123-1234-4321-aaaa-012345678910',archive=identity('project','archive:'+pastRepo)
const suffix='::workspace:98765432-1234-4321-aaaa-012345678910'
test('worktree keys keep literal separators and strip only the final Orca workspace suffix from the root',()=>{
  for(const cwd of ['/tmp/a::b','/tmp/a::b::c::','/tmp/a'+suffix+'/sub','/tmp/a::workspace:bad',
    '/tmp/a'+suffix+'x','/tmp/a'+suffix.toUpperCase(),'/tmp/a'+suffix.replace('aaaa','AAAA'),
    '/tmp/plain','D:/Plain','\\\\server\\Share\\Plain']){
    for(const tail of ['',suffix]){
      const ws=pastRepo+'::'+cwd+tail
      const idx=resolveIndex({history:[ws,pastRepo.toUpperCase()+'::'+cwd+tail]})
      assert.equal(idx.evidence.worktrees,1,ws)
      assert.equal(idx.resolve({cwd}).owner,archive,ws)
      assert.equal(idx.resolve({cwd:'/tmp/a'}).owner,null,ws)
      assert.equal(idx.resolve({cwd:cwd+suffix}).owner,null,ws)
      assert.equal(idx.masked(hash).resolve({cwd:hash(sourcePath(cwd))}).owner,archive,ws)
    }
  }
  const id=pastRepo+'::/tmp/a::b'
  const idx=resolveIndex({history:[id,id+suffix,id+suffix+suffix,id.replace('::b','::B')]})
  assert.equal(idx.evidence.worktrees,4)
  assert.equal(idx.evidence.historical,1)
  assert.equal(idx.resolve({cwd:'/tmp/a::b'+suffix}).owner,archive)
  assert.equal(idx.resolve({cwd:'/tmp/a::b/child'}).owner,null)
  for(const invalid of ['relative::b','/tmp/a::b/../c','D:/Plain::bad','\\\\server\\Share\\Plain::bad']){
    assert.equal(resolveIndex({history:[pastRepo+'::'+invalid]}).evidence.worktrees,0)
  }
})

for(const platform of ['linux','darwin'])for(const tail of ['',suffix]){
  test(platform+' reused /tmp/a::b'+tail+' separates path-only and native Claude usage',async t=>{
    const cwd='/tmp/a::b',{home,root,file}=profileFixture(t,cwd,pastRepo+'::'+cwd+tail)
    const log=file('.claude/projects/demo/day.jsonl')
    const event=(id,total)=>line({type:'assistant',timestamp,sessionId:id,cwd,
      message:{id,model:'claude-sonnet-5-5',usage:{input_tokens:total-1,output_tokens:1}}})
    const metrics={},options={home,root,env:{},metrics}
    const original=Object.getOwnPropertyDescriptor(process,'platform')
    t.after(()=>Object.defineProperty(process,'platform',original))
    Object.defineProperty(process,'platform',{value:platform})
    fs.writeFileSync(log,event('path-only',13))
    const initial=await incremental(options)
    fs.appendFileSync(log,event('mapped',7))
    const cold=await scan(options)
    const usage=s=>s.rows.map(r=>[r.total,r.owner,r.wt]).sort((a,b)=>b[0]-a[0])
    assert.deepEqual(usage(cold),[[13,null,true],[7,archive,true]])
    assert.equal(cold.rows.find(r=>r.total===13).why,'路径复用或多个候选')
    assert.deepEqual(usage(initial),[])
    const check=s=>{
      assert.equal(s.stats.Claude.sessions,2)
      assert.deepEqual(usage(s),[[7,archive,true]])
    }
    check(await incremental(options))
    assert.equal(metrics.appended,1)
    check(await incremental({...options,warm:check}))
    assert.equal(metrics.hits,1)
    check(await incremental({...options,force:true}))
    assert.equal(metrics.hits,0)
    assert.equal(metrics.logs,1)
  })
}

function fixture(t,cwd){
  const {home,root,file,database,uuid}=profileFixture(t,cwd)
  const log=file('Orca profile/codex-accounts/一/home/archived_sessions/day.jsonl')
  const event=(input,output)=>line({type:'event_msg',timestamp,payload:{type:'token_count',
    info:{total_token_usage:{input_tokens:input,output_tokens:output,total_tokens:input+output},
      last_token_usage:{input_tokens:10,output_tokens:1,total_tokens:11}}}})
  fs.writeFileSync(log,line({type:'session_meta',payload:{id:'only-by-path',cwd}})+
    line({type:'turn_context',payload:{model:'gpt-6.3-astra',turn_id:'turn'}})+event(10,1))
  const claude=(id,dir)=>line({type:'assistant',timestamp,sessionId:id,cwd:dir,
    message:{id,model:'claude-sonnet-5-5',usage:{input_tokens:6,output_tokens:1}}})
  fs.writeFileSync(file('.claude/projects/a/day.jsonl'),claude('local',cwd)+claude('foreign',cwd)+claude('unknown',cwd+'/child'))
  database('Orca profile/managed-data-accounts/opencode/二/data/opencode/opencode.db',db=>{
    db.exec('create table session(id,directory,time_created);create table message(id,session_id,time_created,data)')
    db.prepare('insert into session values(?,?,?)').run('s',cwd,at)
    db.prepare('insert into message values(?,?,?,?)').run('m','s',at,line({
      role:'assistant',modelID:'demo',providerID:'demo',tokens:{input:37,output:1},cost:.01}))
  })
  database('Orca profile/agy-sessions/三/conversations/'+uuid+'.db',db=>{
    const vi=n=>n<128?[n]:[128+n%128,...vi(Math.floor(n/128))]
    const pb=o=>Buffer.from(Object.entries(o).flatMap(([k,v])=>{
      if(typeof v==='number')return [...vi(8*k),...vi(v)]
      const b=Buffer.from(v)
      return [...vi(8*k+2),...vi(b.length),...b]
    }))
    db.exec('create table steps(idx,metadata);create table gen_metadata(idx,data)')
    const row=pb({2:10,3:5,5:30,9:2,10:3,11:'sample'})
    db.prepare('insert into steps values(1,?)').run(pb({1:pb({1:Math.trunc(at/1000)}),9:row}))
    db.prepare('insert into gen_metadata values(1,?)').run(pb({1:pb({4:row,19:'gemini-4-neon'})}))
  })
  for(const id of ['deep','unmapped']){
    fs.writeFileSync(file('.dsh/sessions/四/'+id+'/session.v4.jsonl'),
      line({type:'session',version:4,isSeeded:false,id,cwd})+
      line({type:'assistant/message',seq:0,time:at,data:{turn:0,step:0,
        message:{source:{kind:'model',provider:'deepseek-account',model:'deepseek-flash'}},
        usage:{inputTokens:100,outputTokens:20,cacheReadTokens:40,cacheWriteTokens:0,reasoningTokens:12,totalTokens:160}}}))
  }
  return {options:{home,env:{ORCA_USER_DATA_PATH:root}},append:()=>fs.appendFileSync(log,event(20,2))}
}

for(const [platform,base] of platforms)test(platform+' synthetic ledger through profile, all five readers, cache and rebuild',async t=>{
  const {options,append}=fixture(t,base+'/Private 目录')
  const state={rev:1,folders:[{id:'g-one',name:'组',keys:[owner]}]}
  const check=(s,n)=>{
    assert.deepEqual(s.start,firstDay(at-86400000))
    assert.ok(!s.volatile)
    const rows=s.rows.filter(r=>r.owner)
    assert.deepEqual(rows.filter(r=>r.agent==='AGY').map(r=>r.owner),[identity('bot','bot')])
    assert.deepEqual([...new Set(rows.map(r=>r.agent))].sort(),['AGY','Claude','Codex','DeepSeek','OpenCode'])
    const q=query(s,state,{scope:'g-one',range:'all'})
    assert.equal(q.global.total,261+n)
    assert.equal(q.total.total,216+n)
    assert.equal(quote(rows.find(r=>r.agent==='OpenCode')).nano,10000000)
    assert.equal(quote(rows.find(r=>r.agent==='AGY')).nano,109500)
    return rows.map(r=>[r.agent,r.owner,r.wt,r.day,r.total,quote(r).nano]).sort()
  }
  const before=check(await scan(options),0)
  assert.deepEqual(check(await incremental(options),0),before)
  append()
  let warm
  const metrics={},after=check(await scan(options),11)
  assert.deepEqual(check(await incremental({...options,metrics,warm:s=>{warm=s}}),11),after)
  assert.deepEqual(check(warm,0),before)
  assert.equal(metrics.appended,1)
  assert.deepEqual(check(await incremental({...options,metrics}),11),after)
  assert.equal(metrics.hits,6)
  assert.deepEqual(check(await incremental({...options,force:true}),11),after)
  for(const {buf} of restoreCache(privateDir(options.env)).blocks.values())
    assert.doesNotMatch(JSON.stringify(unpack(buf)),/Private 目录|only-by-path|foreign|bot-chat/)
})

test('discover defaults, XDG data and custom homes without relying on the working directory',t=>{
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'fjord-资料 '))
  t.after(()=>tmp.remove())
  const home=tmp.path,root=path.join(home,'profile'),config=path.join(home,'custom')
  for(const relative of ['.codex/sessions/a.jsonl','custom/archived_sessions/b.jsonl.zst',
    '.claude/projects/a.jsonl','custom/projects/b.jsonl',
    '.gemini/antigravity-cli/conversations/12345678-0000-0000-0000-111111111111.db',
    '.local/share/opencode/opencode.db','custom/opencode/opencode-v2.db',
    '.dsh/sessions/p/s/session.v4.jsonl','custom/sessions/.segments/sessions.sqlite']){
    const file=path.join(home,relative)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,'')
  }
  const find=env=>discover(home,root,env,assert.fail).map(f=>path.basename(f.file)).sort()
  const defaults=find({})
  assert.equal(defaults.length,5)
  assert.deepEqual(find({XDG_DATA_HOME:'relative',DSH_HOME:'relative',CODEX_HOME:'relative',CLAUDE_CONFIG_DIR:'relative'}),defaults)
  const custom=find({XDG_DATA_HOME:config,DSH_HOME:config,CODEX_HOME:config,CLAUDE_CONFIG_DIR:config})
  assert.equal(custom.length,7)
  for(const file of ['b.jsonl.zst','b.jsonl','opencode-v2.db','sessions.sqlite'])assert.ok(custom.includes(file))
  assert.ok(!custom.includes('opencode.db')&&!custom.includes('session.v4.jsonl'))
})
