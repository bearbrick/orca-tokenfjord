import {execFile} from 'node:child_process'
import {win32,posix} from 'node:path'
import {fileURLToPath} from 'node:url'

const absolute=(p,value)=>typeof value==='string'&&!/[\0\r\n]/.test(value)&&
  (p===win32?/^[A-Z]:[\\/]/i.test(value):/^\/(?!\/)/.test(value))&&
  !value.split(p===win32?/[\\/]/:'/').includes('..')

// Orca 1.4.321–323 may supply only a resources directory or bundled bin.
// Never resolve an unqualified name. On Linux /usr/bin/orca is a screen reader.
function launcher({env=process.env,platform=process.platform,resources=process.resourcesPath,
  command=env.ORCA_CLI_COMMAND,run=execFile}={}){
  const windows=platform==='win32',p=windows?win32:posix
  const profile=env.ORCA_USER_DATA_PATH
  const name={win32:'orca.exe',darwin:'orca',linux:'orca-ide'}[platform]
  if(!name||!absolute(p,profile))return null
  if(command==null){
    const bundle=env.ORCA_APP_RESOURCES_PATH||resources
    const bin=env.ORCA_CLI_BIN_DIR||(absolute(p,bundle)&&p.basename(bundle).toLowerCase()==='resources'&&p.join(bundle,'bin'))
    if(!absolute(p,bin))return null
    command=p.join(bin,name)
  }
  if(!absolute(p,command))return null
  if(windows){
    if(p.basename(command).toLowerCase()!==name)return null
  }else if(platform==='darwin'){
    if(!/\.app\/Contents\/Resources\/bin\/orca$/.test(command))return null
  }else{
    const shim=p.join(profile,'linux-orca-cli-shim')
    if(command!==p.join(shim,'orca')&&command!==p.join(shim,'orca-ide')&&
      !command.endsWith('/resources/bin/orca-ide')&&command!=='/usr/bin/orca-ide')return null
  }

  // Pin the worker profile. The packaged POSIX scripts use /usr/bin/env bash.
  // Do not inherit a shell startup file, CLI handoff, remote selector or pairing code.
  const local=windows?{}:{PATH:'/usr/bin:/bin'}
  const keys=windows?['SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']:
    ['HOME','TMPDIR','XDG_CONFIG_HOME','XDG_RUNTIME_DIR','XDG_CACHE_HOME']
  for(const k of [...keys,'ORCA_USER_DATA_PATH'])if(env[k])local[k]=env[k]
  return (args,timeout,options)=>new Promise(resolve=>{
    run(command,args,{windowsHide:true,shell:false,timeout,maxBuffer:65536,env:local,...options},
      (error,stdout,stderr)=>resolve({error,stdout:stdout||stderr}))
  })
}

export function shareCli(command,run,options){
  const invoke=launcher({...options,command,run})
  return invoke&&(file=>invoke(['artifacts','share',file,'--json'],220000))
}

// Installed workers live under <profile>/plugins/<key>/<content hash>.
// A dev folder with no publisher gets "local", regardless of its repository.
function ownKey(root,profile,p){
  if(!absolute(p,profile)||!absolute(p,root))return null
  const relative=p.relative(p.join(profile,'plugins'),root)
  if(relative==='..'||relative.startsWith('..'+p.sep)||p.isAbsolute(relative)){
    // Never infer a dev identity from another profile's installed tree.
    const parts=p.normalize(root).split(p.sep)
    if(parts.some((part,i)=>part.toLowerCase()==='plugins'&&parts[i+1]?.includes('.')))return null
    return 'local.tokenfjord'
  }
  const [key,hash,...extra]=relative.split(p.sep)
  if(extra.length||!/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/.test(hash))return null
  return ['bearbrick.tokenfjord','local.tokenfjord'].includes(key)?key:null
}

export function usageClient({id,publisher},{
  root=fileURLToPath(new URL('.',import.meta.url)),env=process.env,platform=process.platform,resources,run
}={}){
  if(id!=='tokenfjord'||publisher!==undefined)return null
  const key=ownKey(root,env.ORCA_USER_DATA_PATH,platform==='win32'?win32:posix)
  const invoke=launcher({env,platform,resources,run})
  if(!key||!invoke)return null
  return async signal=>{
    const args=['plugin','open',key,'--panel','usage','--environment','local','--json']
    const {error,stdout}=await invoke(args,15000,{signal})
    if(error)return false
    const {ok,result}=JSON.parse(stdout)
    return ok===true&&result?.kind==='panel'&&result.pluginKey===key&&result.panelId==='usage'
  }
}
