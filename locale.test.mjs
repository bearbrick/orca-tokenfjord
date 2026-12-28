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
  "(report,hide,lang='zh-CN')=>{hideEmptyDays=hide;locale=lang;return chart(report)}"
].join('\n;'))
const dates=html=>Array.from(html.matchAll(/data-day="([^"]+)"/g),m=>m[1])
const day=(key,total,extra={})=>({key,total,input:total,cache:0,output:0,reason:0,nano:0,unpriced:0,...extra})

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
