import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {annual} from './annual.mjs'
import {localDay,firstDay} from './scan.mjs'
import {cardSvg} from './cards.mjs'
import {artifactClient,registerCards} from './share.mjs'
import {connect} from './worker.mjs'

const all={mode:'all',rev:1},rates={list:[]}
const when=(m,d,h=12)=>+new Date(2024,m-1,d,h)
const at=when(12,31,23)
const members=[
  {key:'owner',type:'project',host:'local',aliases:['old'],name:'PRIVATE'},
  {key:'gone',type:'bot',host:'local',missing:true},
  {key:'away',type:'project',host:'remote'},
  {key:'bot',type:'bot',host:'local'}
]
const row=(at,total=1,extra={})=>({at,day:localDay(at),owner:'owner',key:'PRIVATE-KEY',agent:'Codex',
  model:'gpt-5.3-codex-spark',sid:'PRIVATE-ID',provider:'PRIVATE',total,input:total,output:0,cache:0,...extra})
const tally=(rows,tracking=all,extra={})=>annual({at,rows,members,...extra},tracking,rates,at)

test('annual uses the complete attributed ledger, local year, leap days and agent/session identity',()=>{
  const rows=[row(when(1,0),500),row(when(1,1),7,{owner:'old'}),row(when(2,28),3),
    row(when(2,29),4,{owner:'bot',agent:'Claude',model:'claude-opus-4-6'}),
    row(when(3,1),6,{model:'PRIVATE'}),row(at,1,{sid:'second'}),row(at+1,888),
    ...[null,'gone','away','missing'].map(owner=>row(at,900,{owner})),row(NaN,777),row(at,0,{sid:'zero'})]
  const result=tally(rows),c=result.card
  assert.equal(c.total,21)
  assert.equal(c.sessions,3)
  assert.equal(c.activity.length,366)
  assert.deepEqual([c.first,c.last,c.active,c.longest],['02.28','03.01',5,3])
  assert.equal(c.trend.length,12)
  assert.deepEqual(c.trend.slice(0,3),[['01',7],['02',7],['03',6]])
  assert.equal(c.hours[12],20);assert.equal(c.hours[23],1)
  assert.equal(result.unpriced,true)
  assert.equal(c.models.at(-1)[1],6)
  assert.equal(tally(rows,{mode:'orca'},{start:firstDay(when(2,29))}).card.total,11)
  assert.equal(tally(rows,{mode:'custom',day:'2024-12-31'}).card.trend.length,1)
  for(const lang of [true,false])for(const style of ['A','B']){
    const svg=cardSvg(c,style,lang)
    assert.match(svg,/data:image\/png;base64,/)
    assert.match(svg,/>Orca</)
    assert.match(svg,/2024.01.01 — 12.31  23:00/)
    assert.doesNotMatch(svg+JSON.stringify(result),/PRIVATE|owner|nano|cost|provider|<script|NaN|Infinity|undefined/)
    assert(Buffer.byteLength(svg)<150000)
  }
})

test('card headline and peak round decimal ties up and carry into the next unit',()=>{
  const cases=[
    [false,100_000_500_000,'1000 亿','1000.01 亿'],
    [false,999_999_500_000,'9999.99 亿','1 万亿'],
    [true,100_005_000_000,'100 B','100.01 B'],
    [true,999_995_000_000,'999.99 B','1 T']
  ]
  for(const [en,tie,below,rounded] of cases)for(const delta of [-1,0,1]){
    const expected=delta<0?below:rounded
    const {card}=tally([row(at,tie+delta)])
    for(const style of ['A','B']){
      const svg=cardSvg(card,style,en)
      const labels=Array.from(svg.matchAll(/<text [^>]*>([^<]*)<\/text>/g),m=>m[1])
      const pos=style==='A'?4:5
      assert.equal(labels.slice(pos,pos+2).join(' '),expected)
      if(style==='A'){
        assert(labels.some(t=>t.endsWith((en?'Peak  ':'峰值 ')+expected)))
        if(en)assert(labels.includes('My 2024 in AI'))
      }
    }
  }
})

test('model rankings cover public models only, even when private usage dominates',()=>{
  const hidden=row(at,99,{model:'PRIVATE-model'})
  const mixed=tally([hidden,row(at)]).card,privateOnly=tally([hidden]).card
  assert.deepEqual(mixed.models,[['GPT-5.3 Codex Spark',1],['',99]])
  for(const en of [true,false])for(const style of ['A','B']){
    const ranked=cardSvg(mixed,style,en),other=cardSvg(privateOnly,style,en)
    const title=en?'Top public model':style==='A'?'公开模型榜首':'用量最高的公开模型'
    assert(ranked.includes(title)&&ranked.includes('GPT-5.3 Codex Spark'))
    assert(!other.includes(title)&&!other.includes('GPT-5.3 Codex Spark'))
    assert.doesNotMatch(ranked+other,/PRIVATE|主力/)
    if(style==='B'){
      assert(ranked.includes('>1.00%<')&&ranked.includes('>99.00%<'))
      assert(other.includes(en?'Model mix':'模型分布')&&other.includes('>100%<'))
    }
  }
})

test('one-day peaks and private labels, missing, future and expired data',()=>{
  const rows=[row(at,2,{model:'gpt-5.3-codex-spark-private'}),row(at,3,{model:'<script>'})]
  const c=tally(rows,{mode:'custom',day:localDay(at)}).card
  assert.deepEqual(c.models,[['',5]])
  assert.equal(c.monthly,false)
  assert.match(cardSvg(c,'B',true),/23:00–24:00/)
  assert.match(cardSvg(c,'A',false),/峰值 5/)
  assert.doesNotMatch(cardSvg(c,'A',false),/NaN|private|主力/)
  assert.equal(tally([]).state,'empty')
  assert.equal(tally(rows,{mode:'orca'}).state,'start')
  assert.equal(tally(rows,{mode:'all',invalid:true}).state,'start')
  assert.equal(tally(rows,{mode:'custom',day:'2025-01-01'}).state,'empty')
  assert.equal(tally(rows,all,{at:at-600000}).state,'stale')
  assert.equal(tally(rows,all,{at:at+1}).state,'stale')
  assert.equal(tally(rows,all,{stats:{a:{failed:1}}}).state,'failed')
  assert.equal(tally([row(at,Number.MAX_SAFE_INTEGER),row(at)]).state,'failed')
  const midnight=when(1,1,0)
  assert.equal(annual({at:midnight-1},all,rates,midnight).state,'stale')
})

test('share handlers never scan or publish on open, and reject missing or repeated consent',async()=>{
  let builds=0,uploads=0,svg
  const handlers={},now=Date.now()
  const stop=connect({panels:{handle:(name,f)=>handlers[name]=f},storage:{get:async k=>k==='tracking.v1'?all:null}},
    async()=>{builds++;return {rows:[row(now,17)],members,at:now,issues:[],stats:{}}},
    async body=>{uploads++;svg=body;return {state:'blocked'}})
  assert.equal((await handlers.annual()).state,'loading')
  assert.equal(builds,0)
  await handlers.view({open:true})
  await new Promise(resolve=>setImmediate(resolve))
  const {card,id}=await handlers.annual({en:true,range:'7',scope:'none'})
  assert.equal(builds,1);assert.equal(uploads,0)
  const args={id,style:'B',html:'PRIVATE',path:'PRIVATE'}
  assert.equal((await handlers.publishCard(args)).state,'unavailable')
  assert.equal(uploads,0)
  args.confirm='orca-public'
  assert.equal((await handlers.publishCard({...args,style:'C'})).state,'unavailable')
  assert.equal((await handlers.publishCard(args)).state,'publishing')
  assert.equal((await handlers.cardResult({id})).state,'blocked')
  assert.equal((await handlers.publishCard(args)).state,'unavailable')
  assert.equal(uploads,1)
  assert.equal(svg,cardSvg(card,'B',true))
  assert.equal(builds,1)
  stop()
})

test('publication requires an unchanged start setting and the packaged CLI',async()=>{
  const handlers={},at=Date.now()
  let rev=1
  registerCards({handle:(k,f)=>handlers[k]=f},()=>({snapshot:{at,members,rows:[row(at)]}}),
    async()=>({...all,rev}),async()=>rates,()=>assert.fail('must not publish'))
  const {id}=await handlers.annual({})
  rev++
  assert.equal((await handlers.publishCard({id,style:'A',confirm:'orca-public'})).state,'stale')
  for(const cmd of ['','orca','orca.exe','D:\\demo\\other.exe'])assert.equal(artifactClient(cmd),null)
})

test('Orca adapter only uses a private temp file, accepts a first-party response and sanitizes failures (mock)',async()=>{
  const command='D:\\mock-only\\orca.exe'
  const svg=cardSvg(tally([row(at)]).card,'B',true)
  for(const [reply,state] of [
    [{ok:true,result:{shareUrl:'https://share.onorca.dev/mock-only'}},'published'],
    [{ok:true,result:{shareUrl:'http://localhost/mock-only'}},'unknown'],
    [{ok:true,result:{shareUrl:'https://other.invalid/test'}},'unknown'],
    [{ok:false,error:{code:'artifact_sharing_disabled'}},'blocked'],
    [{ok:false,error:{code:'sharing_unavailable_on_host'}},'unsupported'],
    [null,'unknown']
  ]){
    let file,body,invoked=0,call
    const client=artifactClient(command,(cmd,args,options,callback)=>{
      invoked++
      file=args[2];body=readFileSync(file,'utf8')
      call={cmd,args,options}
      callback(reply?.ok?null:Error('PRIVATE failure'),reply?JSON.stringify(reply):'invalid','PRIVATE')
    },{platform:'win32',env:{ORCA_USER_DATA_PATH:'D:/mock-only'}})
    const result=await client(svg)
    assert.equal(call.cmd,command)
    assert.deepEqual(call.args,['artifacts','share',file,'--json'])
    assert.equal(call.options.shell,false)
    assert.equal(invoked,1)
    assert.equal(existsSync(file),false)
    assert.equal(result.cleanup,false)
    assert.equal(result.state,state)
    assert.equal(body.slice(body.indexOf('<svg')),svg)
    assert.doesNotMatch(body+JSON.stringify(result),/PRIVATE|<script|userprofile/i)
  }
})
