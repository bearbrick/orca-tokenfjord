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
