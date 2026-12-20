import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import assert from 'node:assert/strict';
const src = readFileSync(new URL('../src/app/api/live/central/route.ts', import.meta.url),'utf8');
const code = src.slice(src.indexOf('function mergeHistories'),src.indexOf('function historyForMatch'))+
 src.slice(src.indexOf('let pendingRead:'),src.indexOf('function snapshot('));
const state={hydratedAt:0};
const now=Date.now(), time=n=>new Date(now+n*1000).toISOString();
const snap=n=>({capturedAt:time(n)});
const fixture=(event_key,...seconds)=>({event_key,match_data:{},history:seconds.map(snap)});
const calls=[];
let result;
async function sql(strings,...params) {
  calls.push(params);
  if(result instanceof Error) throw result;
  return [result];
}
const hydrate = new Function('state','sql','ensureSchema','dedupeLiveMatches',
 'const HISTORY_LIMIT=120,HYDRATE_MAX_AGE_MS=25000;'+stripTypeScriptTypes(code)+';return hydrate')(state,sql,async()=>{},x=>x);
result={last_success_at:time(-60),cutoff:time(-780),matches:[fixture('a',-750,-60),fixture('b',-60)]};
await Promise.all(Array.from({length:20},()=>hydrate()));
assert.equal(calls.length,1);
assert.equal(calls[0][0],null);
assert.equal(state.history.a.length,2);
result={...result,cutoff:time(-720),matches:null};
await hydrate(true);
assert.equal(calls[1][0],time(-60));
assert.deepEqual(state.history.a,[snap(-60)]);
result={...result,last_success_at:time(-5),matches:[fixture('a',-5),fixture('c',-400,-5)]};
await hydrate(true);
assert.deepEqual(JSON.parse(calls.at(-1)[2]),['a','b']);
assert.deepEqual(state.history.a,[snap(-60),snap(-5)]);
assert.equal(state.history.b,undefined);
assert.equal(state.history.c.length,2);
result=new Error('offline');
await assert.rejects(hydrate(true),/offline/);
result={last_success_at:time(-2),cutoff:time(-720),matches:[fixture('b',-400,-2)]};
await hydrate(true);
assert.equal(calls.at(-1)[0],null);
assert.deepEqual(state.history.b,[snap(-400),snap(-2)]);
result={...result,matches:[]};
state.hydratedAt=0;
const before=calls.length;
await Promise.all([hydrate(),hydrate(true)]);
assert.equal(calls.length,before+2);
assert.equal(state.matches.length,0);
console.log('OK: concurrency, reuse, expiry, delta, membership, recovery, forced read, empty list');
