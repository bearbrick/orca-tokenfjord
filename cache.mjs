// Private, replaceable measurement index. Never write to Orca's JSON storage.
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {deflateRawSync,inflateRawSync} from 'node:zlib'

// Older POSIX entries omitted cwd hashes. Leave the Windows format intact.
const limit=64*1024**2,version=process.platform==='win32'?'TF04/3':'TF04/4',file='usage-v1.bin'
export const hash=s=>createHash('sha256').update(String(s)).digest('base64url').slice(0,27)
const checksum=data=>createHash('sha256').update(data).digest()

export function dataRoot(env,home,platform=process.platform){
  const windows=platform==='win32',p=windows?path.win32:path.posix
  let base=env.ORCA_USER_DATA_PATH
  if(!base){
    let config
    if(windows)config=env.APPDATA||(home&&p.join(home,'AppData/Roaming'))
    else if(platform==='darwin')config=home&&p.join(home,'Library/Application Support')
    else config=p.isAbsolute(env.XDG_CONFIG_HOME||'')?env.XDG_CONFIG_HOME:home&&p.join(home,'.config')
    if(config)base=p.join(config,'orca')
  }
  return base&&!base.includes('\0')&&p.isAbsolute(base)?base:null
}

// A Git install and a folder install can have different workers on the same host.
export function privateDir(env,base=dataRoot(env)){
  if(!base||!path.isAbsolute(base))return null
  let dir=base
  for(const part of ['plugins-data','tokenfjord',hash(import.meta.url)]){
    dir=path.join(dir,part)
    try{
      if(!fs.lstatSync(dir).isDirectory())return null // includes junctions
    }catch(e){if(e.code!=='ENOENT')return null}
  }
  return dir
}

// A single checked envelope, independently compressed per source. Decode one block
// at a time and copy unchanged compressed blocks without re-encoding their events.
export function pack(data){
  const json=JSON.stringify(data)
  if(Buffer.byteLength(json)>limit)return null
  return deflateRawSync(json,{level:2})
}
export function unpack(buf){
  return JSON.parse(inflateRawSync(buf,{maxOutputLength:limit}))
}
export function restoreCache(dir){
  if(!dir)return
  const target=path.join(dir,file)
  const stat=fs.lstatSync(target)
  if(!stat.isFile()||stat.size>limit||stat.size<40)throw Error('size')
  const buf=fs.readFileSync(target)
  if(!checksum(buf.subarray(32)).equals(buf.subarray(0,32)))throw Error('checksum')
  let pos=36+buf.readUInt32LE(32)
  const [tag,at,entries]=JSON.parse(buf.toString('utf8',36,pos))
  if(tag!==version||!Number.isSafeInteger(at)||at>Date.now()||at<1577836800000)throw Error('version')
  const blocks=new Map()
  for(const [id,agent,stamp,n] of entries){
    if(!Number.isSafeInteger(n)||n<=0||blocks.has(id))throw Error('bad block')
    blocks.set(id,{agent,stamp,buf:buf.subarray(pos,pos+n)})
    pos+=n
  }
  if(pos!==buf.length)throw Error('length')
  return {blocks,at}
}
export function commit(dir,blocks,at){
  if(!dir||[...blocks.values()].some(b=>!b.buf))throw Error('private cache unavailable')
  const header=Buffer.from(JSON.stringify([version,at,[...blocks].map(([id,b])=>[id,b.agent,b.stamp,b.buf.length])]))
  const size=Buffer.alloc(4)
  size.writeUInt32LE(header.length)
  const pieces=[size,header,...[...blocks.values()].map(b=>b.buf)]
  if(pieces.reduce((n,b)=>n+b.length,32)>limit)throw Error('cache size')
  const sum=createHash('sha256')
  for(const b of pieces)sum.update(b)
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  if(!fs.lstatSync(dir).isDirectory())throw Error('directory')
  const target=path.join(dir,file),tmp=target+'.next'
  // One worker owns this slot. Unlink a stranded temp entry, never follow it.
  try{fs.unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')throw e}
  const fd=fs.openSync(tmp,'wx',0o600)
  try{
    try{
      for(const b of [sum.digest(),...pieces])fs.writeFileSync(fd,b)
      fs.fsyncSync(fd)
    }finally{fs.closeSync(fd)}
    fs.renameSync(tmp,target)
  }catch(e){try{fs.unlinkSync(tmp)}catch{};throw e}
}
