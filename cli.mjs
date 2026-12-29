import {execFile} from 'node:child_process'
import {win32} from 'node:path'
import {fileURLToPath} from 'node:url'

// Packaged Windows Orca supplies its own launcher to trusted workers.
// Keep argument construction here. No shell, PATH search or automatic retry.
function launcher(command,run=execFile){
  if(!/^[A-Z]:[\\/].*[\\/]orca\.exe$/i.test(command||''))return null
  return (args,timeout,options)=>new Promise(resolve=>{
    run(command,args,{windowsHide:true,shell:false,timeout,maxBuffer:65536,...options},
      (error,stdout,stderr)=>resolve({error,stdout:stdout||stderr}))
  })
}

export function shareCli(command,run){
  const invoke=launcher(command,run)
  return invoke&&(file=>invoke(['artifacts','share',file,'--json'],220000))
}

// Orca loads installed workers from <profile>/plugins/<key>/<content hash>.
// A dev folder with no publisher gets "local", regardless of its repository.
function ownKey(root,profile){
  if(!/^[A-Z]:[\\/]/i.test(profile||'')||!/^[A-Z]:[\\/]/i.test(root))return null
  const relative=win32.relative(win32.join(profile,'plugins'),root)
  if(relative==='..'||relative.startsWith('..\\')||win32.isAbsolute(relative)){
    // Never infer a dev identity from another profile's installed tree.
    return /[\\/]plugins[\\/][^\\/]+\.[^\\/]+[\\/]/i.test(root)?null:'local.tokenfjord'
  }
  const [key,hash,...extra]=relative.split('\\')
  if(extra.length||!/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/.test(hash))return null
  return ['bearbrick.tokenfjord','local.tokenfjord'].includes(key)?key:null
}

export function usageClient({id,publisher},{
  root=fileURLToPath(new URL('.',import.meta.url)),env=process.env,resources=process.resourcesPath,run
}={}){
  if(id!=='tokenfjord'||publisher!==undefined)return null
  const key=ownKey(root,env.ORCA_USER_DATA_PATH)
  // 1.4.321–323 may expose the packaged resources directory but no CLI path.
  const bundle=env.ORCA_APP_RESOURCES_PATH||resources
  const command=env.ORCA_CLI_COMMAND??(bundle&&/[\\/]resources$/i.test(bundle)?win32.join(bundle,'bin','orca.exe'):null)
  const invoke=launcher(command,run)
  if(!key||!invoke)return null
  // Pin the worker's profile. Do not pass on remote selectors or pairing codes.
  const local={}
  for(const k of ['SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','ORCA_USER_DATA_PATH']){
    if(env[k])local[k]=env[k]
  }
  return async signal=>{
    const args=['plugin','open',key,'--panel','usage','--environment','local','--json']
    // Allow for launcher startup around Orca's 10 s renderer deadline.
    const {error,stdout}=await invoke(args,15000,{signal,env:local})
    if(error)return false
    const {ok,result}=JSON.parse(stdout)
    return ok===true&&result?.kind==='panel'&&result.pluginKey===key&&result.panelId==='usage'
  }
}
