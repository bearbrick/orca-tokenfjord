import {hash} from './cache.mjs'
// Keep exact rate IDs for recognised slug shapes. Check credential markers at
// every separator, including nested routing prefixes and compound identifiers.
// Anything else is distinct for deduplication, but never a plaintext cache label.
const sensitive=/(?:^|[^a-z0-9])(?:sk(?:[^a-z0-9]|$)|gh[pousr][_-]|github[_-]pat|glpat|xox[baprs]|eyJ|AIza|AKIA|ASIA[A-Z0-9]{12}|bearer|authorization|api[_.:-]?key|secret|password|credential|(?:access[_.:-]?)?token(?:[^a-z0-9]|$))/i
const modelSlug=/^[a-z0-9_][\w.[\]-]*(?:\/[a-z0-9_][\w.[\]-]*)?(?::[\w.-]+)?(?:@\d{8})?$/i
export function label(x,provider=false){
  if(typeof x!=='string'||!x)return provider?'':'模型未知'
  const valid=provider?/^[\w.-]{1,100}$/.test(x):x.length<=160&&modelSlug.test(x)
  if(valid&&!sensitive.test(x)&&!x.includes('..')&&!/^[a-z]:/i.test(x))return x
  return '#'+hash(x)
}
export const labels={model:x=>label(x),provider:x=>label(x,true)}
