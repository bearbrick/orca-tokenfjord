// AGY metadata only. Field map cross-checked against Etherll's MIT decoder (NOTICE).
export function fields(bytes) {
  const out = new Map()
  if (!bytes) return out
  let i = 0
  function integer() {
    let n = 0
    for (let shift = 0; i < bytes.length && shift < 70; shift += 7) {
      const b = bytes[i++]
      n += (b & 127) * 2 ** shift
      if (b < 128) return n
    }
    throw Error('bad varint')
  }
  while (i < bytes.length) {
    const tag = integer(), key = Math.floor(tag / 8), wire = tag % 8
    if (!key) throw Error('bad field')
    if (!wire) out.set(key, integer())
    else {
      const size = wire === 2 ? integer() : wire === 1 ? 8 : wire === 5 ? 4 : -1
      if (size < 0 || size > bytes.length - i) throw Error('bad length')
      out.set(key, bytes.subarray(i, i += size))
    }
  }
  return out
}
export const str = b => b instanceof Uint8Array ? Buffer.from(b).toString() : ''
export function time(b) {
  const t = fields(b)
  return t.get(1) * 1000 + Math.floor((t.get(2) || 0) / 1e6)
}
