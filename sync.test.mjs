import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {connect} from './worker.mjs'
import {usageClient} from './cli.mjs'
import {firstDay} from './scan.mjs'

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8')
const manifest=JSON.parse(read('orca-plugin.json'))
const code=read('locale.js')+'\n;'+read('view.js')
const flush=()=>new Promise(resolve=>setImmediate(resolve))
const owner='["local","bot","demo"]',model='gemini-4-neon-b'

// Run the two real frame scripts independently. Stub layout, dialogs and host transport.
function frame(host,wide){
  const nodes=new Map()
  function node(id){
    if(!nodes.has(id))nodes.set(id,{
      value:'',dataset:{},style:{},classList:{toggle(){}},
      get selectedIndex(){
        return id==='scope'&&this.value.startsWith('g-')&&!this.innerHTML.includes(this.value)?-1:0
      },
      events:{},addEventListener(k,f){this.events[k]=f},append(){},focus(){},removeAttribute(){},contains(){return false},
      showModal(){this.open=true},close(){this.open=false},checkValidity(){return true},
      setAttribute(k,v){this[k]=v},querySelector:node,querySelectorAll(){return []}
    })
    return nodes.get(id)
  }
  const document={getElementById:node,createElement:node,body:node('body'),documentElement:{},
    querySelector:node,querySelectorAll:()=>[],addEventListener(){},createTreeWalker:()=>({nextNode:()=>false})}
  const orca={...host,locale:'zh-CN',document:wide?{session:async()=>{}}:undefined}
  return vm.runInNewContext(code+`
    ;({$,update,openFolder,save,saveRate,
      rate(){ $('sheetBody').onclick({target:{closest:()=>({dataset:{rate:'0'}})}}) },
      get filters(){return JSON.stringify(q)},
      get values(){return [last.total.unpriced,last.total.nano,last.state.folders.length]},
      get prefs(){return [locale,hideEmptyDays]},
      get mode(){return dailyMode},
      get revisions(){return [draft?.rev,pendingRate?.rev]}})
  `,{document,window:{orca,addEventListener(){}},NodeFilter:{},ResizeObserver:class{observe(){}},
    clearTimeout(){},setTimeout(){}})
}

async function pair(t,key='bearbrick.tokenfjord'){
  const at=Date.now(),start=firstDay(at)
  const rows=[{at,day:start.day,owner,model,agent:'AGY',input:100,cache:90,output:10,reason:6,total:110,sid:'s'}]
  const members=[{key:owner,type:'bot',id:'demo',name:'Demo',host:'local'}]
  const state=new Map([['localSince.v1',start],['language.v1','zh']])
  const changes=[],listeners=[],calls=[],posts=[],scans=[],commands={},handlers={},opens=[]
  const storage={get:async k=>state.get(k),onDidChange:f=>changes.push(f),async set(k,v){
    if(storage.fail)throw Error('write failed')
    state.set(k,v)
    for(const f of changes)f({key:k})
  }}
  const panels={handle:(k,f)=>handlers[k]=f,post:(k,v)=>{
    posts.push([k,v])
    for(const f of listeners)f(v)
  }}
  const plugin={on:(k,f)=>{assert.equal(k,'usageChanged');listeners.push(f)},request:(k,v)=>{
    if(k==='view')calls.push(v)
    return handlers[k](v)
  }}
  const env={ORCA_CLI_COMMAND:'D:/mock/orca.exe',ORCA_USER_DATA_PATH:'D:/mock'}
  const open=usageClient(manifest,{platform:'win32',env,root:'D:/mock/plugins/'+key+'/'+'a'.repeat(64),run:(_,args,options,cb)=>{
    opens.push(args)
    cb(null,JSON.stringify({ok:true,result:{kind:'panel',panelId:'usage',pluginKey:key}}))
  }})
  t.after(connect({storage,panels,commands:{register:(id,f)=>{commands[id]=f}}},
    async opts=>{scans.push(opts);return {at,start,rows,members,issues:[],stats:{}}},null,open))
  const mount=wide=>frame({storage,plugin},wide)
  const side=mount(false),wide=mount(true)
  await flush()
  assert.deepEqual([...side.values],[110,0,0])
  assert.deepEqual([...wide.values],[110,0,0])
  assert.equal(manifest.contributes.panels[0].whenHidden,'keep')
  calls.length=posts.length=scans.length=0
  async function click(){
    const reads=calls.length
    await commands[manifest.contributes.statusBarItems[0].command]()
    await flush()
    assert.deepEqual(opens.pop(),['plugin','open',key,'--panel','usage','--environment','local','--json'])
    assert.equal(calls.length,reads)
  }
  return {side,wide,storage,posts,calls,scans,click,mount}
}

function editRate(page){
  page.rate()
  page.$('fields').querySelectorAll=()=>[3,.15,15,0].map(valueAsNumber=>({valueAsNumber}))
}

test('time is the default, chart preferences sync without view requests, and pins are local',async t=>{
  const {side,wide,calls,scans,storage,mount}=await pair(t)
  const tap=dataset=>wide.$('daily').onclick({target:{closest:()=>({dataset})}})
  assert.equal(side.mode,'time')
  assert.equal(wide.mode,'time')
  await tap({period:'0'})
  assert.equal(wide.$('daily').dataset.highlight,0)
  assert.equal(side.$('daily').dataset.highlight,undefined)
  await tap({hour:'12',period:'2'})
  assert.match(wide.$('facts').innerHTML,/12:00–13:00/)
  const target={dataset:{hour:'7'},closest(){return this}}
  wide.$('daily').events.focusin({target,type:'focusin'})
  assert.match(wide.$('facts').innerHTML,/07:00–08:00/)
  wide.$('daily').events.focusout({target,type:'focusout'})
  assert.match(wide.$('facts').innerHTML,/12:00–13:00/)
  assert.equal(typeof wide.$('daily').events.pointerover,'function')
  assert.equal(typeof wide.$('daily').events.pointerout,'function')
  await tap({mode:'type'})
  await flush()
  assert.equal(await storage.get('dailyMode.v1'),'type')
  assert.equal(side.mode,'type')
  assert.equal(wide.mode,'type')
  assert.deepEqual([calls.length,scans.length],[0,0])
  const fresh=mount(true)
  await flush()
  assert.equal(fresh.mode,'type')
  await storage.set('dailyMode.v1','invalid')
  await flush()
  assert.equal(side.mode,'time')
})
function editFolder(page){
  page.openFolder()
  page.$('name').value='Demo group'
  page.$('choices').querySelectorAll=s=>s==='input:checked'?[{value:owner}]:[]
}

for(const key of ['bearbrick.tokenfjord','local.tokenfjord']){
  test(key+' retained sidebar and editor see committed prices and folders without scanning',async t=>{
    const {side,wide,posts,calls,scans,click}=await pair(t,key)
    side.update({range:'30',agent:'AGY',model,scope:owner})
    await flush()
    const filters=side.filters
    editRate(side)
    side.$('fields').innerHTML='rate draft'
    editRate(wide)
    await wide.saveRate(false)
    await flush()
    const priced=[...side.values]
    editFolder(wide)
    await wide.save(false)
    await click()
    assert.deepEqual([...side.values],[0,193500,1])
    assert.deepEqual(priced,[0,193500,0])
    assert.equal(posts.length,2)
    assert.match(side.$('content').innerHTML,/0\.0001935/)
    assert.match(side.$('scope').innerHTML,/Demo group/)
    assert.equal(side.filters,filters)
    assert.equal(side.$('fields').innerHTML,'rate draft')
    assert.ok(side.$('rateDialog').open)
    assert.equal(side.revisions[1],0)
    await side.saveRate(true)
    assert.match(side.$('rateError').textContent,/费率已变更/)
    side.$('rateDialog').close()
    editFolder(wide)
    wide.$('name').value='Unfinished'
    editRate(side)
    await side.saveRate(true)
    await flush()
    assert.deepEqual([...wide.values],[110,0,1])
    assert.equal(posts.length,3)
    side.openFolder(JSON.parse(wide.filters).scope)
    await side.save(true)
    await flush()
    assert.deepEqual([...wide.values],[110,0,0])
    assert.equal(wide.$('name').value,'Unfinished')
    assert.ok(wide.$('editor').open)
    assert.equal(wide.revisions[0],1)
    await wide.save(false)
    assert.match(wide.$('feedback').textContent,/分组已在其他窗口变更/)
    assert.deepEqual(posts,Array.from({length:4},()=>['usageChanged',{}]))
    assert.ok(calls.every(q=>!q.open&&!q.refresh&&!q.rebuild))
    assert.equal(scans.length,0)
    await click()
    assert.equal(posts.length,4)
  })
}

test('failed writes leave drafts open and send no refresh to either view',async t=>{
  const {side,wide,posts,scans,storage,calls,click}=await pair(t)
  storage.fail=true
  editRate(wide)
  await wide.saveRate(false)
  editFolder(side)
  await side.save(false)
  await click()
  assert.ok(wide.$('rateDialog').open&&side.$('editor').open)
  assert.ok(wide.$('rateError').textContent&&side.$('feedback').textContent)
  assert.deepEqual([posts.length,calls.length,scans.length],[0,0,0])
})

test('a pending write must settle before a single notification is sent',async t=>{
  const {side,wide,storage,posts,scans}=await pair(t)
  const commit=storage.set.bind(storage)
  let release
  storage.set=(key,value)=>new Promise(resolve=>{release=()=>resolve(commit(key,value))})
  editRate(wide)
  editFolder(side)
  const writes=[wide.saveRate(false),side.save(false)]
  await flush()
  assert.equal(posts.length,0)
  release()
  await flush()
  assert.equal(posts.length,1)
  assert.deepEqual([...side.values],[0,193500,0])
  release()
  await Promise.all(writes)
  await flush()
  assert.equal(posts.length,2)
  assert.deepEqual([...wide.values],[0,193500,1])
  assert.equal(scans.length,0)
})

test('retained sidebar matches a new mount after wide language and chart changes',async t=>{
  const {side,wide,posts,scans,click,mount}=await pair(t)
  side.update({range:'30'})
  await flush()
  const filters=side.filters
  editFolder(side)
  wide.$('language').value='en'
  await wide.$('language').onchange()
  await wide.$('hideEmptyDays').onclick()
  await click()
  assert.equal(side.filters,filters)
  assert.equal(side.$('name').value,'Demo group')
  assert.deepEqual([posts.length,scans.length],[0,0])
  const retained=[...side.prefs]
  const html=side.$('content').innerHTML
  const fresh=mount(false)
  await flush()
  assert.deepEqual([...fresh.prefs],['en-US',true])
  assert.deepEqual(retained,[...fresh.prefs])
  assert.match(html,/aria-checked="true".*Hide inactive days/)
})

test('stale preference reads cannot undo a later change or write it back',async t=>{
  const {side,storage,posts,scans,calls}=await pair(t)
  const get=storage.get
  let late
  storage.get=k=>k==='language.v1'&&!late?new Promise(resolve=>{late=resolve}):get(k)
  await storage.set('language.v1','en')
  await storage.set('language.v1','zh')
  await flush()
  assert.ok(late)
  late('en')
  await flush()
  assert.deepEqual([...side.prefs],['zh-CN',false])
  assert.equal(await get('language.v1'),'zh')
  assert.deepEqual([posts.length,scans.length,calls.length],[0,0,0])
})
