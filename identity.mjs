import path from 'node:path'
import {readDB} from './sql.mjs'

const labels={dsh:'DeepSeek',codex:'Codex',antigravity:'AGY',opencode:'OpenCode',opencode2:'OpenCode',claude:'Claude'}
export const identity=(type,id,host='local')=>JSON.stringify([host,type,id])
// Keep the two namespaces distinct. A backslash in a POSIX name is literal.
// Never collapse ".." across a possible symlink to manufacture an owner.
export function sourcePath(value) {
  if(typeof value!=='string'||value.includes('\0'))return ''
  if(!value.startsWith('/')||process.platform==='win32'&&value.startsWith('//'))return winPath(value)
  if(value.split('/').includes('..'))return ''
  return path.posix.normalize(value).replace(/\/$/,'')
}

export function winPath(value) {
  if(typeof value!=='string'||!value||value.includes('\0')) return ''
  const s=value.replaceAll('/','\\').replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\(?=[a-z]:\\)/i,'')
  if(!/^(?:[a-z]:\\|\\\\[^\\.?][^\\]*\\[^\\]+)/i.test(s)) return ''
  const n=path.win32.normalize(s)
  if(n===path.win32.parse(n).root) return ''
  return n.replace(/\\+$/,'').toLowerCase()
}
function add(map,k,v){
  if(!k||!v) return
  if(!map.has(k)) map.set(k,new Set())
  map.get(k).add(v)
}
const union=(...sets)=>new Set(sets.flatMap(s=>s?[...s]:[]))
const only=set=>set?.size===1?[...set][0]:null
const uuid=id=>typeof id==='string'&&/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
const repoId=id=>uuid(id)?id.toLowerCase():id
const workspaceSeparator=id=>typeof id==='string'?id.indexOf('::'):-1
function workspaceId(id){
  const sep=workspaceSeparator(id)
  return sep>0?repoId(id.slice(0,sep))+id.slice(sep):id
}
function splitWorkspace(ws) {
  const sep=workspaceSeparator(ws)
  if(sep<=0)return {}
  // Orca keeps the suffix in the workspace ID. Strip it only for path evidence.
  const repo=ws.slice(0,sep),dir=ws.slice(sep+2).replace(/::workspace:[0-9a-f-]{36}$/,'')
  const root=sourcePath(dir)
  if(dir.includes('::')&&!root.startsWith('/'))return {} // Literal :: is POSIX-only.
  return root&&/^[a-z0-9_.-]+$/i.test(repo)?{repo:repoId(repo),root}:{}
}

// On Windows project.list may name a repository by UUID, while profile and
// worktree records use a separate configuration ID. Only an explicit local
// pair can connect those namespaces. No display names or directory matches.
function projectIds(projects,setups) {
  const configByRepo=new Map(),reposByConfig=new Map(),configs=new Map(),repositories=new Map(),blocked=new Set()
  for(const s of setups) if(s.hostId==='local'&&uuid(s.repoId)&&s.projectId){
    add(configByRepo,repoId(s.repoId),s.projectId)
    add(reposByConfig,s.projectId,repoId(s.repoId))
  }
  // An opaque configuration ID can itself be a UUID. It is not proof that
  // the repository carrying those same characters belongs to that project.
  const isRepository=p=>p.idSource!=='config'&&uuid(p.id)&&
    (configByRepo.has(repoId(p.id))||!reposByConfig.has(p.id))
  const listedConfigs=new Set(),listedRepos=new Set()
  for(const p of projects) if(p.hostId==='local'){
    if(isRepository(p)) listedRepos.add(repoId(p.id))
    else listedConfigs.add(p.id)
  }
  for(const [repo,values] of configByRepo) if(values.size!==1) blocked.add(repo)
  for(const [config,ids] of reposByConfig){
    if([...ids].some(id=>blocked.has(id))) continue
    if(!listedConfigs.has(config)&&![...ids].some(id=>listedRepos.has(id))) continue
    // Keep an explicitly multi-repository project together under its common ID.
    const repo=only(ids)
    // If the historical repository later becomes current, its bare ID is
    // still ambiguous. Keep its unambiguous historical key for manual picks.
    // A UUID-shaped multi-repo config can also be an unrelated repository.
    // Keep the bare key as a legacy alias, never as the confirmed config key.
    const multi=uuid(config)?{config}:config
    const key=repo&&repo!==config&&reposByConfig.has(repo)?'archive:'+repo:repo||multi
    configs.set(config,key)
    for(const id of ids) repositories.set(id,key)
  }
  const repository=id=>repositories.get(repoId(id))??repoId(id)
  const listed=p=>isRepository(p)?repository(p.id):configs.get(p.id)??p.id
  return {configs,repositories,blocked,isRepository,listed,repository}
}

export function resolveIndex({bots=[],projects=[],workspaces=[],setups=[],sessions=[],workers=[],botChats=[],
    history=[],folders=[],incomplete=false,partial=false}) {
  const members=new Map(),homes=new Map(),botByFolder=new Map(),repos=new Map(),byWorkspace=new Map()
  const native=new Map(),paths=new Map(),trees=new Set(),worker=new Set(workers),chats=new Set(botChats)
  const treePaths=new Set(),otherPaths=new Set(),folderPaths=new Set(),historical=new Set(),unknownRoots=new Set()
  // The fourth field cannot collide with a literal prefix in an opaque ID.
  const keyOf=id=>id?.config?JSON.stringify(['local','project',id.config,'config']):identity('project',id)
  function register(type,{id,name,hostId},history=false){
    if(!id||hostId!=='local') return
    const key=type==='project'?keyOf(id):identity(type,id,hostId)
    id=id.config??id
    members.set(key,{key,type,id,name:name||id,host:hostId,historical:history})
    return key
  }
  for(const b of bots){
    const owner=register('bot',b)
    add(homes,b.chatSessionId,owner)
    if(b.folderWorkspaceId) add(botByFolder,'folder:'+b.folderWorkspaceId,owner)
  }
  const {configs,repositories,blocked,isRepository,listed,repository}=projectIds(projects,setups)
  for(const p of projects.filter(p=>p.hostId==='local').sort((a,b)=>
    Number(isRepository(a))-Number(isRepository(b))||String(a.id).localeCompare(String(b.id)))){
    const key=register('project',{...p,id:listed(p)})
    if(isRepository(p)&&!blocked.has(repoId(p.id))) add(repos,repoId(p.id),key)
  }
  function known(id){return id&&members.has(keyOf(id))?keyOf(id):null}
  function workspaceOwner(w){
    const id=w.projectId,repo=splitWorkspace(w.id).repo
    if(!id) return null
    if(repo&&uuid(id)&&repoId(id)===repo){
      // A worktree prefix identifies its repository even if a configuration
      // elsewhere happens to be named like that repository.
      return blocked.has(repo)?null:known(repository(repo))
    }
    if(configs.has(id)) return known(configs.get(id))
    return known(repositories.get(repoId(id))??id)
  }
  function rootEvidence(root,keys,tree=false) {
    if(!root) return
    if(tree) treePaths.add(root)
    if(!keys.size) unknownRoots.add(root)
    for(const key of keys) add(paths,root,key)
  }
  // Never identify a live project from a name or the prefix of a filesystem path.
  for(const p of setups) if(p.hostId==='local') {
    const repo=repoId(p.repoId)
    const owner=blocked.has(repo)?null:known(configs.get(p.projectId)??p.projectId)
    add(repos,repo,owner)
    const root=sourcePath(p.path)
    if(root) otherPaths.add(root)
    rootEvidence(root,new Set(owner?[owner]:[]))
  }
  for(const p of projects) if(p.hostId==='local'){
    for(const repo of p.sourceRepoIds||[]) add(repos,repoId(repo),known(listed(p)))
    if(p.path) rootEvidence(sourcePath(p.path),new Set([known(listed(p))].filter(Boolean)))
  }
  for(const f of folders) if(!f.connectionId){
    const root=sourcePath(f.folderPath)
    if(!root) continue
    const keys=botByFolder.get('folder:'+f.id)
    if(keys) {folderPaths.add(root);rootEvidence(root,keys)}
    else otherPaths.add(root)
  }
  const local=workspaces.filter(w=>w.hostId==='local'||w.hostId==null&&w.kind==='folder')
    .map(w=>({...w,id:workspaceId(w.id)}))
  for(const w of local) {
    const {repo}=splitWorkspace(w.id)
    if(repo) add(repos,repo,workspaceOwner(w))
  }
  for(const [repo,keys] of repos) if(keys.size>1) blocked.add(repo)
  for(const s of setups) if(s.hostId==='local'&&blocked.has(repoId(s.repoId))) unknownRoots.add(sourcePath(s.path))
  // All local recorded workspaces, including records with an empty providerHandleChain.
  // Historical repositories never inherit another project's membership on path reuse.
  const recorded=new Set(history.map(workspaceId))
  for(const s of sessions) if(s.host==='local'&&s.kind==='git-worktree') recorded.add(workspaceId(s.ws))
  for(const w of local) if(w.kind==='worktree') recorded.add(w.id)
  for(const id of recorded){
    const {repo,root}=splitWorkspace(id)
    if(!root) continue
    trees.add(id)
    if(blocked.has(repo)){unknownRoots.add(root);treePaths.add(root);continue}
    if(!repos.has(repo)&&!partial&&uuid(repo)){
      const key=register('project',{id:'archive:'+repo,hostId:'local',name:'历史仓库 · '+(root.startsWith('/')?path.posix:path.win32).basename(root)},true)
      add(repos,repo,key);historical.add(key)
    }
    const choices=repos.get(repo)||new Set()
    for(const key of choices) add(byWorkspace,id,key)
    rootEvidence(root,choices,true)
  }
  for(const w of local) {
    if(w.kind==='worktree') trees.add(w.id)
    if(blocked.has(splitWorkspace(w.id).repo)){unknownRoots.add(sourcePath(w.path));continue}
    const owner=workspaceOwner(w)
    const choices=union(repos.get(splitWorkspace(w.id).repo),owner?[owner]:[])
    for(const key of choices) add(byWorkspace,w.id,key)
    if(w.kind==='worktree'||choices.size) rootEvidence(sourcePath(w.path),choices,w.kind==='worktree')
  }
  for(const s of sessions){
    if(!s.sid||s.host!=='local'||!s.agent||!s.chat) continue
    const ws=workspaceId(s.ws)
    const wk=worker.has(s.chat),wt=trees.has(ws)||s.kind==='git-worktree'
    const repo=splitWorkspace(ws).repo
    const project=blocked.has(repo)?new Set():union(byWorkspace.get(ws),wt?repos.get(repo):null)
    const home=homes.get(s.chat),botFolder=botByFolder.get(s.ws)
    const marked=chats.has(s.chat)||s.context
    const bot=union(home,marked?botFolder:null)
    let choices=project,why=wk?'派工 Worker 的项目':'会话工作区'
    if(!wk&&(bot.size||marked||botFolder)){
      choices=bot
      why=home?'Bot 主会话 ID':botFolder&&marked?'Bot 会话标记与文件夹 ID':marked?'Bot 文件夹身份已失效':'缺 Bot 会话标记'
      if(incomplete&&!home){choices=new Set();why='派工记录不完整'}
    }
    const owner=only(choices)
    if(choices.size>1||choices===project&&blocked.has(repo)) why='多个身份冲突'
    else if(!owner&&choices===project) why=wk?'Worker 缺项目 ID':'会话工作区缺项目 ID'
    else if(historical.has(owner)) why=wk?'派工 Worker 的历史仓库 ID':'会话历史仓库 ID'
    const k=s.agent+'/'+s.sid
    if(!native.has(k)) native.set(k,new Map())
    const entry={owner,why,wt,chat:s.chat,worker:wk}
    native.get(k).set(JSON.stringify([s.chat,owner,wt]),entry)
  }
  // A native ID seen only on a different host cannot fall back to a local cwd.
  const direct=new Map(),foreign=new Set()
  for(const s of sessions)if(s.sid&&s.agent&&s.host&&s.host!=='local')foreign.add(s.agent+'/'+s.sid)
  for(const [k,m] of native){
    const all=[...m.values()],a=all[0]
    direct.set(k,all.every(t=>a.owner===t.owner&&a.wt===t.wt)?a:
      {owner:null,wt:all.every(t=>t.wt),why:'原生会话映射冲突'})
  }
  function fallback(r,root,excluded){
    if(r.agent==='DeepSeek')return {owner:null,wt:false,why:'缺少本机原生会话映射'}
    if(excluded.has(r.agent+'/'+r.sid))return {owner:null,wt:false,why:'非本机会话'}
    return byPath(r,root)
  }
  function resolve(r){
    return direct.get(r.agent+'/'+r.sid)??fallback(r,sourcePath(r.cwd),foreign)
  }
  function masked(hash){
    const lookup=new Map(),roots=new Map()
    const key=k=>{
      const i=k.indexOf('/')+1
      return k.slice(0,i)+hash(k.slice(i))
    }
    const excluded=new Set([...foreign].map(key))
    for(const [k,v] of direct)lookup.set(key(k),v)
    for(const root of union(paths.keys(),treePaths,folderPaths,unknownRoots,otherPaths))
      if(root)roots.set(hash(root),root)
    return {members:[...members.values()],native:lookup,resolve:r=>
      lookup.get(r.agent+'/'+r.sid)??fallback(r,r.cwd?(roots.get(r.cwd)??'<unknown>'):'',excluded)}
  }
  function byPath(r,root){
    const choices=paths.get(root)
    const wt=treePaths.has(root)&&!folderPaths.has(root)
    const unknown=why=>({owner:null,wt,why})
    if(!root) return unknown('缺少有效本机路径')
    if(partial) return unknown('本机身份索引不完整')
    if(choices?.size>1||unknownRoots.has(root)&&choices?.size) return unknown('路径复用或多个候选')
    const owner=only(choices)
    if(!owner) {
      if(unknownRoots.has(root)||otherPaths.has(root)) return unknown('目录缺少项目 ID')
      if(r.parent) return unknown('子轮无直接项目证据')
      return unknown('目录不在可证实的本机清单')
    }
    if(members.get(owner).type==='bot'){
      if(incomplete||otherPaths.has(root)) return unknown('Bot 目录与其他来源冲突')
      if(r.parent) return unknown('Bot 目录子轮缺独立归属')
      return {owner,wt:false,why:'唯一 Bot 文件夹路径'}
    }
    return {owner,wt,why:historical.has(owner)?'历史仓库唯一根路径':wt?'唯一工作树根路径':'唯一项目根路径'}
  }
  // Aliases are scoped to a single project on a single host. Never alias by path.
  function alias(key,id){
    const member=members.get(key),old=identity('project',id)
    if(!member||members.has(old)) return
    member.aliases??=[]
    if(!member.aliases.includes(old)) member.aliases.push(old)
  }
  for(const [id,target] of configs) if(!blocked.has(target)) alias(keyOf(target),id)
  for(const [repo,choices] of repos) if(uuid(repo)&&!blocked.has(repo)&&only(choices)){
    const key=only(choices)
    const member=members.get(key)
    member.repositoryIds??=[]
    member.repositoryIds.push(repo)
    alias(key,repo)
    if(!historical.has(key)) alias(key,'archive:'+repo)
  }
  for(const m of members.values()){m.aliases?.sort();m.repositoryIds?.sort()}
  return {members:[...members.values()],resolve,native,masked,
    evidence:{worktrees:trees.size,historical:historical.size,botPaths:folderPaths.size,
      conflicts:[...paths.values()].filter(v=>v.size>1).length}}
}

// Only ID/type/display and path projections. No prompts, settings or account fields.
export async function loadData(DatabaseSync,root,host,warn) {
  const data={projects:[],bots:[],sessions:[],workspaces:[],setups:[],folders:[],history:[]}
  function read(file,run) {
    try { readDB(DatabaseSync,path.join(root,file),run) }
    catch {data.partial=true;warn('无法读取 '+path.basename(file))}
  }
  read('profiles/local-default/profile-state.db',db=>{
    const rows=(domain,cols)=>db.prepare('select '+cols.split(' ').map(k=>"json_extract(j.value,'$."+k+"') as "+k).join(',')+
      ' from profile_state_documents,json_each(payload) j where domain=?').all(domain)
    data.bots=rows('bots','hostId id name chatSessionId folderWorkspaceId')
    data.folders=rows('folderWorkspaces','id folderPath connectionId')
    data.setups=rows('projectHostSetups','projectId repoId hostId path kind')
    const projects=rows('projects','id displayName')
    for(const p of projects) if(data.setups.some(s=>s.hostId==='local'&&s.projectId===p.id))
      data.projects.push({hostId:'local',id:p.id,name:p.displayName,idSource:'config'})
    for(const w of db.prepare("select json_extract(part_key,'$[0]') id,json_extract(payload,'$.hostId') hostId,json_extract(payload,'$.projectId') projectId from profile_state_document_parts where domain='worktreeMeta'").all())
      data.workspaces.push({...w,kind:'worktree',path:splitWorkspace(w.id).root})
  })
  read('orchestration.db',db=>{
    data.workers=db.prepare('select distinct assignee_orca_session_id id from dispatch_contexts').all().map(r=>r.id)
    data.botChats=db.prepare('select session_id from bot_conversation_acts_for').all().map(r=>r.session_id)
    if(db.prepare("select 1 from sqlite_master where type='table' and name='worker_dispatches'").get()){
      data.dispatches=db.prepare("select distinct w.worktree_id ws from worker_dispatches w join dispatch_contexts d on d.id=w.dispatch_id where json_extract(d.host_scope,'$.kind')='local' and instr(w.worktree_id,'::')>0").all().map(r=>r.ws)
      data.history.push(...data.dispatches)
    }
  })
  data.incomplete=!data.workers
  read('agent-session-domain.db',db=>{
    data.recorded=db.prepare("select distinct json_extract(record_json,'$.location.workspaceId') ws from agent_session_records where json_extract(record_json,'$.location.executionHostId')='local' and json_extract(record_json,'$.location.workspaceKind')='git-worktree'").all().map(v=>v.ws)
    data.history.push(...data.recorded)
    for(const r of db.prepare("select session_id chat,json_extract(record_json,'$.location.executionHostId') host,"+
      "json_extract(record_json,'$.location.workspaceId') ws,json_extract(record_json,'$.location.workspaceKind') kind,"+
      "json_type(record_json,'$.botContextKeys')='object' context,"+
      "coalesce(json_extract(j.value,'$.handle.agent'),json_extract(j.value,'$.handle.provider')) provider,"+
      "coalesce(json_extract(j.value,'$.handle.nativeId'),json_extract(j.value,'$.handle.threadId')) sid "+
      "from agent_session_records,json_each(record_json,'$.providerHandleChain') j").iterate()){
      if(labels[r.provider]) data.sessions.push({...r,agent:labels[r.provider]})
    }
  })
  if(host) for(const name of ['project','workspace']) {
    try {
      const result=name==='project'?await host.call('project.list'):await host.call('workspace.list')
      if(result.truncated) warn(name+' 清单截断')
      const key=name+'s'
      if(!result.truncated && name==='project') data.projects=[]
      data[key].push(...result[key])
    } catch { warn(name+' 接口不可用，使用本地快照') }
  }
  return data
}

export async function loadIndex(...args){return resolveIndex(await loadData(...args))}
