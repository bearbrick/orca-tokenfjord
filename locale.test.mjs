import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8')
const locale=read('locale.js'),view=read('view.js')
const run=code=>vm.runInNewContext(locale+'\n'+code)

test('all static shell strings and worker errors have English translations',()=>{
  const dict=run('english')
  const check=key=>assert.ok(dict[key]&&!/\p{Script=Han}/u.test(dict[key]),key)
  for(const m of read('index.html').matchAll(/>([^<>]+)<|(?:aria-label|title|placeholder)="([^"]+)"/g)){
    const key=(m[1]??m[2]).trim()
    if(key!=='中文'&&/\p{Script=Han}/u.test(key))check(key)
  }
  for(const m of view.matchAll(/tr\("([^"]+)"\)/g))check(m[1])
  for(const file of ['groups.mjs','worker.mjs','pricing.mjs','dsh.mjs']){
    for(const m of read(file).matchAll(/(?:throw Error|warn)\('([^']+)'/g)){
      if(/\p{Script=Han}/u.test(m[1]))check(m[1].trim())
    }
  }
})

test('localization preserves model keys, user names and Gemini query identity',()=>{
  const helpers=view.slice(view.indexOf('function short'),view.indexOf('const defaults'))
  const people=view.slice(view.indexOf('const person='),view.indexOf('const folderName'))
  const res=run(helpers+people+`
    locale='en-US'
    const member={name:'未分组',id:'abc',type:'project'}
    const values=[modelName('模型未知'),modelName('deepseek-v4-pro'),agentName('AGY'),agentName('DeepSeek'),person(member),short(1500000)]
    locale='zh-CN'
    values.push(short(1500000),modelName('模型未知'))
    values
  `)
  assert.deepEqual([...res],['Unknown model','deepseek-v4-pro','Gemini','DeepSeek','Project · 未分组 · abc','1.5M','150万','模型未知'])
})

const draw=run([
  view.slice(view.indexOf('const esc='),view.indexOf('const applyLanguage')),
  view.slice(view.indexOf('function short'),view.indexOf('const person=')),
  view.slice(view.indexOf('const usd='),view.indexOf('function overview')),
  "(report,hide,lang='zh-CN',mode='type')=>{hideEmptyDays=hide;locale=lang;dailyMode=mode;return chart(report)}"
].join('\n;'))
const dates=html=>Array.from(html.matchAll(/data-day="([^"]+)"/g),m=>m[1])
const day=(key,total,extra={})=>({key,total,input:total,cache:0,output:0,reason:0,nano:0,unpriced:0,...extra})

test('time chart sums all active days, keeps the daily scale, and picks the earliest tied peak',()=>{
  const days=[day('2026-03-31',60,{periods:[10,20,30,0]}),day('2026-04-02',40,{periods:[0,10,0,30]})]
  const hours=Array(24).fill(0)
  hours[0]=10;hours[6]=hours[13]=hours[19]=30
  const r={from:'2026-03-30',to:'2026-04-02',days,hours,periods:[10,30,30,30],total:{total:100},global:{}}
  const full=draw(r,false,'en-US','time'),compact=draw(r,true,'en-US','time')
  assert.equal(dates(full).length,4)
  assert.deepEqual(dates(compact),days.map(d=>d.key))
  assert.equal(full.split('class="hourHead"')[1],compact.split('class="hourHead"')[1])
  assert.equal(compact.match(/data-hour=/g).length,24)
  assert.match(compact,/2 active days combined/)
  assert.match(compact,/Peak hour 06:00–07:00 · 30 tokens/)
  assert.match(compact,/06:00–12:00 <strong>30<\/strong> <span class="share"><b>30%<\/b> of total/)
  assert.match(compact,/Apr 2 · 18:00–24:00 · 30 · 75%" style="height:50%"/)
  const html=draw({...r,days:[],total:{total:0}},true,'zh-CN','time')
  assert.doesNotMatch(html,/data-hour=|NaN|Infinity|用量高峰/)
  assert.match(html,/此范围没有已归属的用量/)
})

test('only an empty later hour for today is marked upcoming',()=>{
  const check=run(view.slice(view.indexOf('const date='),view.indexOf('function metric'))+
    view.slice(view.indexOf('const clock='),view.indexOf('function facts'))+
    '(r,h)=>hourInfo(r,h,new Date(2026,2,31,10,15)).future')
  const r={days:[day('2026-03-31',10)],total:{total:10},hours:Array(24).fill(0)}
  assert.equal(check(r,10),false)
  assert.equal(check(r,11),true)
  r.hours[11]=1
  assert.equal(check(r,11),false)
  r.days.push(day('2026-03-30',5))
  r.total.total+=5
  assert.equal(check(r,12),false)
})

test('daily chart compacts a sparse month by total tokens and preserves dates, amounts and bounds',()=>{
  const days=[day('2026-03-24',12,{unpriced:12}),day('2026-03-09',0),
    day('2026-03-03',4,{cache:4}),day('2026-03-14',1,{nano:1})]
  const r={from:'2026-03-01',to:'2026-03-31',days,total:{total:17},global:{unpriced:12}}
  const original=structuredClone(r)
  const full=draw(r,false),compact=draw(r,true)
  assert.equal(dates(full).length,31)
  assert.deepEqual(dates(compact),['2026-03-03','2026-03-14','2026-03-24'])
  assert.deepEqual(Array.from(compact.matchAll(/class="money">([^<]+)/g),m=>m[1]),['$0.00','＜$0.01','未计价'])
  assert.equal(compact.split('<small>').at(-1),full.split('<small>').at(-1))
  assert.equal(draw(r,false),full)
  assert.deepEqual(r,original)
})

test('daily chart keeps a bilingual switch in empty, single-day and cross-month views',()=>{
  const r={from:'2026-01-30',to:'2026-02-02',days:[],total:{total:0},global:{}}
  assert.match(draw(r,false),/aria-checked="false".*隐藏无用量日/)
  assert.match(draw(r,true,'en-US'),/aria-checked="true".*Hide inactive days/)
  r.days.push(day('2026-01-31',0))
  assert.match(draw(r,true),/此范围内没有 Token 用量/)
  assert.deepEqual(dates(draw(r,true)),[])
  assert.equal(dates(draw(r,false)).length,4)
  r.days.push(day('2026-02-02',3))
  r.total.total=3
  assert.deepEqual(dates(draw(r,true)),['2026-02-02'])
  r.days.push(day('2026-01-30',2))
  r.total.total+=2
  assert.deepEqual(dates(draw(r,true,'en-US')),['2026-01-30','2026-02-02'])
})
