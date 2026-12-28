import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdtemp,writeFile,unlink,rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {cardSvg} from './cards.mjs'
import {annual,timeZone} from './annual.mjs'

// Packaged Windows Orca supplies its own launcher to trusted workers. No PATH
// search, shell, API endpoint, credentials, fallback upload or automatic retry.
export function artifactClient(command=process.env.ORCA_CLI_COMMAND,run=execFile){
  if(!/^[A-Z]:[\\/].*[\\/]orca\.exe$/i.test(command||''))return null
  return async svg=>{
    let dir,file,written=false,cleanup=false,result={state:'unknown'}
    try{
      dir=await mkdtemp(join(tmpdir(),'tokenfjord-'))
      file=join(dir,'TokenFjord.html')
      const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
        '<title>TokenFjord · Orca</title><style>body{margin:0;background:#101522}svg{display:block;width:100%;height:auto}</style>'+svg
      await writeFile(file,html,{flag:'wx',mode:0o600})
      written=true
      const {error,stdout}=await new Promise(resolve=>{
        run(command,['artifacts','share',file,'--json'],{windowsHide:true,shell:false,timeout:220000,maxBuffer:65536},
          (error,stdout,stderr)=>resolve({error,stdout:stdout||stderr}))
      })
      const response=JSON.parse(stdout)
      const code=response.error?.code
      if(code==='artifact_sharing_disabled')result={state:'blocked'}
      else if(code==='sharing_unavailable_on_host')result={state:'unsupported'}
      else if(!error&&response.ok===true){
        const url=new URL(response.result.shareUrl)
        if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.search&&!url.hash&&
           /(^|\.)(onorca|orca)\.dev$/.test(url.hostname)&&url.pathname.length>1){
          result={state:'published',url:url.href}
        }
      }
    }catch{
      // No raw CLI diagnostics, paths or account details cross the bridge.
      if(!written)result={state:'unavailable'}
    }finally{
      if(file)try{await unlink(file)}catch(e){if(e.code!=='ENOENT')cleanup=true}
      if(dir)try{await rmdir(dir)}catch{cleanup=true}
    }
    return {...result,cleanup}
  }
}

// Keep small, single-use previews in the worker, never an HTML or file upload
// endpoint. The frame can only select A/B from the exact snapshot it received.
export function registerCards(panels,current,tracking,prices,client){
  const previews=new Map(),jobs=new Map()
  let busy=false
  function remember(map,id,value){
    for(const [key,item] of map)if(item.expires<=Date.now())map.delete(key)
    if(map.size>=16)map.delete(map.keys().next().value)
    map.set(id,value)
  }
  panels.handle('annual',async q=>{
    try{
      const [choice,rates]=await Promise.all([tracking(),prices()])
      const {state,snapshot}=current()
      if(state)return {state}
      const data=annual(snapshot,choice,rates)
      if(!data.card||!client)return data
      const id=randomUUID()
      remember(previews,id,{card:data.card,expires:data.expires,en:q?.en===true,rev:choice.rev,zone:timeZone()})
      return {...data,id}
    }catch{return {state:'failed'}}
  })
  panels.handle('publishCard',async q=>{
    const preview=previews.get(q?.id)
    if(!client||!preview||q.confirm!=='orca-public'||!['A','B'].includes(q.style))return {state:'unavailable'}
    if(busy)return {state:'busy'}
    previews.delete(q.id)
    busy=true
    try{
      const choice=await tracking()
      if(current().state||choice.invalid||choice.rev!==preview.rev||timeZone()!==preview.zone||Date.now()>=preview.expires){
        busy=false
        return {state:'stale'}
      }
      const svg=cardSvg(preview.card,q.style,preview.en)
      // A cloud request can outlive a panel RPC. Check its local result separately.
      const job={expires:Date.now()+600000,result:{state:'publishing'}}
      remember(jobs,q.id,job)
      Promise.resolve(client(svg)).then(result=>{job.result=result},()=>{job.result={state:'unknown'}})
        .finally(()=>{busy=false})
      return job.result
    }catch{busy=false;return {state:'unavailable'}}
  })
  panels.handle('cardResult',q=>jobs.get(q?.id)?.result||{state:'unknown'})
}
