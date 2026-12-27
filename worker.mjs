import {settings,validRates,rateId,canFill} from './pricing.mjs'
import {incremental,storedRateId} from './incremental.mjs'
import {firstDay} from './scan.mjs'
import {query,edit,restore,trackingChoice} from './groups.mjs'

// Orca validates replies before serialization, including progress without a snapshot.
const jsonReply=value=>JSON.parse(JSON.stringify(value))

export function connect(orca,build=incremental) {
  let snapshot, running=false, progress,failed=false, writes=Promise.resolve()
  let queued=false,rebuilding=false,decodeFailed=false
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
    try{orca.panels.post?.('usageChanged',payload)}catch{}
  }
  async function publish(s,fresh){
    const saved=await orca.storage.get('localSince.v1')
    const check=firstDay(saved?.at)
    if(check&&check.at===saved.at&&check.day===saved.day) s={...s,start:saved}
    else if(fresh&&s.start&&!saved){
      try{await orca.storage.set('localSince.v1',s.start)}
      catch{s={...s,startUnsaved:true}}
    }
    snapshot=s
  }
  function start(force=false) {
    if(running){
      // One outstanding confirmation upgrades the next pass, never the pass in flight.
      if(force&&!rebuilding&&!queued){queued=true;notify()}
      return
    }
    running=true
    rebuilding=force
    decodeFailed=failed=false
    progress={done:0,total:0,agent:'会话索引'}
    if(snapshot)notify()
    build({host:orca.host,progress:p=>{progress=p},force,
      warm:snapshot?undefined:async s=>{await publish(s,false);notify()}
    }).then(s=>publish(s,true))
      .catch(e=>{failed=true;decodeFailed=e?.code==='BAD_USAGE'})
      .finally(()=>{
        running=rebuilding=false
        if(queued){queued=false;start(true)}
        else notify()
      })
  }
  orca.panels.handle('view',async(q={})=>{
    if(q.open||q.refresh||q.rebuild||!snapshot&&!failed) start(q.rebuild===true)
    const current=snapshot,status={running,progress,failed,decodeFailed,queued,rebuilding,volatile:current?.volatile,growing:current?.growing,limited:current?.limited,dshLimited:current?.dshLimited}
    if(!snapshot) return jsonReply(status)
    try {
      const report=query(current,await read(),q,Date.now(),await prices(),await tracking())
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
        return {ok:true,id:cmd.remove?'all':cmd.id||state.folders.at(-1).id}
      } catch(e) {return {error:e.message}}
    }
    writes=writes.then(run,run)
    return writes
  })
}
export default function activate(orca){connect(orca)}
