import {readFileSync} from 'node:fs'
import {registerCards,artifactClient} from './share.mjs'
import {usageClient} from './cli.mjs'
import {freshness,timeZone} from './annual.mjs'
import {watchToday} from './status.mjs'
import {settings,validRates,rateId,canFill} from './pricing.mjs'
import {incremental,storedRateId} from './incremental.mjs'
import {firstDay} from './scan.mjs'
import {query,edit,restore,trackingChoice} from './groups.mjs'

const manifest=JSON.parse(readFileSync(new URL('./orca-plugin.json',import.meta.url),'utf8'))
const {version}=manifest

// Orca validates replies before serialization, including progress without a snapshot.
const jsonReply=value=>JSON.parse(JSON.stringify(value))

export function connect(orca,build=incremental,client=artifactClient(),openUsage=usageClient(manifest)) {
  let snapshot, running=false, progress,failed=false, writes=Promise.resolve()
  let queued=false,rebuilding=false,decodeFailed=false,stopped=false
  const read=async()=>restore(await orca.storage.get('folders.v1')).state
  async function prices(){
    const {rev,list}=settings(await orca.storage.get('prices.v1'))
    const index=new Map()
    for(const row of list){
      const id=storedRateId(row.id)
      // Existing masked keys take precedence regardless of storage order.
      if(id===row.id||!index.has(id))index.set(id,{id,rates:row.rates})
    }
    return {rev,list:[...index.values()]}
  }
  const trackingKey='tracking.v1'
  async function tracking(){
    const value=await orca.storage.get(trackingKey)
    if(value==null)return {rev:0,mode:'orca'}
    if(Number.isSafeInteger(value.rev)&&value.rev>=0&&value.rev<Number.MAX_SAFE_INTEGER){
      try{return {rev:value.rev,...trackingChoice(value)}}catch{}
    }
    // Do not broaden the scope or rewrite malformed settings without a user edit.
    return {rev:0,mode:'orca',invalid:true}
  }
  function notify(payload={}){
    if(stopped)return
    try{orca.panels.post?.('usageChanged',payload)}catch{}
  }
  async function publish(s,fresh){
    if(stopped)return
    if(snapshot&&Object.values(s.stats||{}).some(x=>x.failed>0))throw Error('incomplete scan')
    const saved=await orca.storage.get('localSince.v1')
    if(stopped)return
    const check=firstDay(saved?.at)
    if(check&&check.at===saved.at&&check.day===saved.day) s={...s,start:saved}
    else if(fresh&&s.start&&!saved){
      try{await orca.storage.set('localSince.v1',s.start)}
      catch{s={...s,startUnsaved:true}}
    }
    snapshot=s
  }
  let bar,scanZone
  registerCards(orca.panels,()=>({
    snapshot,state:stopped||failed?'failed':running?'loading':!snapshot?'loading':
      scanZone!==timeZone()?'stale':freshness(snapshot,Date.now())
  }),tracking,prices,client)
  const resident={}
  function start(force=false,background=false) {
    if(stopped)return
    if(running){
      // One outstanding confirmation upgrades the next pass, never the pass in flight.
      if(force&&!rebuilding&&!queued){queued=true;notify()}
      return
    }
    const previous=snapshot,wasFailed=failed
    scanZone=timeZone()
    bar?.begin()
    running=true
    rebuilding=force
    decodeFailed=failed=false
    progress={done:0,total:0,agent:'会话索引'}
    if(snapshot&&!background)notify()
    build({host:orca.host,force,background,resident:bar?resident:undefined,
      progress:p=>{
        if(stopped)throw Error('worker stopped')
        progress=p
      },
      warm:snapshot?undefined:async s=>{await publish(s,false);notify()}
    }).then(s=>publish(s,true))
      .catch(e=>{failed=true;decodeFailed=e?.code==='BAD_USAGE'})
      .finally(()=>{
        running=rebuilding=false
        if(stopped)return
        bar?.finish(snapshot,failed)
        if(queued){queued=false;start(true)}
        else if(!background||wasFailed!==failed||snapshot?.rows!==previous?.rows||snapshot?.start?.day!==previous?.start?.day)notify()
      })
  }
  orca.panels.handle('view',async(q={})=>{
    if(q.open)bar?.locale(q.hostLocale)
    if(q.open||q.refresh||q.rebuild||!snapshot&&!failed) start(q.rebuild===true)
    const current=snapshot,status={version,running,progress,failed,decodeFailed,queued,rebuilding,volatile:current?.volatile,growing:current?.growing,limited:current?.limited,dshLimited:current?.dshLimited}
    if(!snapshot) return jsonReply(status)
    try {
      const report=query(current,await read(),q,Date.now(),await prices(),await tracking())
      // Keep the per-agent audit in the ledger. Long histories only need the
      // verified chart fields on the wire, regardless of the display mode.
      delete report.audit
      report.days=report.days.map(({key,total,input,output,cache,reason,nano,unpriced,periods})=>
        ({key,total,input,output,cache,reason,nano,unpriced,periods}))
      return jsonReply({...status,report,startUnsaved:current.startUnsaved,at:current.at,issues:current.issues,stats:current.stats})
    } catch(e) {return jsonReply({...status,error:e?.message||'操作失败，请重试'})}
  })
  orca.panels.handle('tracking',cmd=>{
    const run=async()=>{
      try{
        const current=await tracking()
        if(cmd?.rev!==current.rev||!!cmd.invalid!==!!current.invalid)
          return {error:'统计起点已在其他窗口变更，请重新打开'}
        let choice
        try{choice=trackingChoice(cmd)}catch(e){return {error:e.message}}
        await orca.storage.set(trackingKey,{rev:current.rev+1,...choice})
        bar?.draw()
        notify({tracking:true})
        return {ok:true}
      }catch{return {error:'无法保存统计起点，请重试'}}
    }
    writes=writes.then(run,run)
    return writes
  })
  orca.panels.handle('rate',cmd=>{
    const run=async()=>{
      try{
        const stored=await orca.storage.get('prices.v1')
        const {rev}=settings(stored),id=storedRateId(cmd.id)
        if(cmd.rev!==rev)throw Error('费率已变更，请刷新')
        // Remove all aliases only for this entry. Do not migrate other settings.
        const next=(stored?.list??[]).filter(x=>storedRateId(x.id)!==id)
        if(!cmd.clear){
          if(!snapshot.rows.some(r=>r.owner&&rateId(r)===id&&canFill(r))||!validRates(cmd.rates))
            throw Error('请选择缺价模型，填写有效单价（最多三位小数）')
          next.push({id,rates:cmd.rates})
        }
        await orca.storage.set('prices.v1',{rev:rev+1,list:next})
        notify()
        return {ok:true}
      }catch(e){return {error:e.message}}
    }
    writes=writes.then(run,run)
    return writes
  })
  orca.panels.handle('save',cmd=>{
    const run=async()=>{
      try {
        const state=edit(await read(),cmd,snapshot.members)
        await orca.storage.set('folders.v1',state)
        notify()
        return {ok:true,id:cmd.remove?'all':cmd.id||state.folders.at(-1).id}
      } catch(e) {return {error:e.message}}
    }
    writes=writes.then(run,run)
    return writes
  })
  // The status button and palette share this command. No panel RPC or filter changes.
  let opening
  const command=orca.commands?.register('openUsage',async(_args,{signal}={})=>{
    if(stopped||opening||signal?.aborted)return
    opening=new AbortController()
    const cancel=signal?AbortSignal.any([signal,opening.signal]):opening.signal
    let opened=false
    try{
      opened=await openUsage?.(cancel)
    }catch{
      // Never send CLI output, profile paths or spawn errors back to the host.
    }finally{opening=undefined}
    if(cancel.aborted)return
    bar?.navigation(!opened)
    if(!opened)throw Error('Open TokenFjord from the right sidebar.')
  })
  if(orca.host?.call&&orca.host.has?.('statusBar.update')!==false){
    bar=watchToday(orca,()=>start(false,true),tracking)
    start(false,true)
  }
  return ()=>{
    if(stopped)return
    stopped=true
    queued=false
    opening?.abort()
    command?.dispose()
    bar?.stop()
  }
}

let stop
export default function activate(orca){stop=connect(orca)}
export function deactivate(){stop?.();stop=undefined}
