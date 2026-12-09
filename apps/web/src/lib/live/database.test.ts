// @vitest-environment node
import { beforeAll,afterAll,it,expect,vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
const context=vi.hoisted(()=>({db:null as unknown as import('@electric-sql/pglite').PGlite}));
vi.mock('@/app/api/utils/sql',()=>{
 const statement=(strings:TemplateStringsArray,params:unknown[])=>({text:strings.reduce((out,s,i)=>out+(i?'$'+i:'')+s,''),params});
 const sql=Object.assign(async(strings:TemplateStringsArray,...params:unknown[])=>{const q=statement(strings,params);return(await context.db.query(q.text,q.params)).rows;},
 {transaction:async(build:Function)=>context.db.transaction(async tx=>{const queries=build((s:TemplateStringsArray,...p:unknown[])=>statement(s,p));const results=[];for(const q of queries)results.push((await tx.query(q.text,q.params)).rows);return results;})});
 return{default:sql,liveSql:sql,liveAuxSql:sql,isQuotaError:()=>false};
});
import { ensureLiveSchema } from './schema';
import { recordAssessments,resolveRecommendations } from './recommendations';
import { assess,type Sample } from './intelligence';
import { cleanupLiveData } from './maintenance';
import { GET as performance } from '@/app/api/live/recommendations/performance/route';
import { GET as history } from '@/app/api/live/recommendations/history/route';
import { GET as health } from '@/app/api/live/health/route';
import { GET as central } from '@/app/api/live/central/route';
import { NextRequest } from 'next/server';
beforeAll(async()=>{context.db=new PGlite();await ensureLiveSchema();},30000);
afterAll(async()=>{vi.unstubAllGlobals();await context.db.close();});
it('persists once, resolves PostgreSQL evidence, and reports measurable outcomes',async()=>{
 const now=Date.now(),base=now-13*60000,at=(m:number)=>new Date(base+m*60000).toISOString();
 const pair=(n:number)=>({home:n,away:0,total:n});
 const h:Sample[]=Array.from({length:6},(_,i)=>({capturedAt:at(i-5),minute:60+i,minuteNumber:60+i,corners:pair(i+4),shots:pair(10+i*2),dangerousAttacks:pair(i*2),quality:'verified',statsSource:'365scores'}));
 const a=assess('42',h,at(0),base);expect(a.ready).toBe(true);
 const match={eventKey:'42',homeTeam:{name:'A'},awayTeam:{name:'B'},competition:'Liga',engineHistory:h,assessment:a};
 expect(await recordAssessments([match])).toBe(1);expect(await recordAssessments([match])).toBe(0);
 for(let i=1;i<=10;i++){const s={...h[5],capturedAt:at(i),corners:pair(i>=6?10:9)};await context.db.query('INSERT INTO live_engine_snapshots(event_key,captured_at,snapshot_data) VALUES($1,$2,$3)',['42',at(i),s]);}
 await resolveRecommendations(now);await resolveRecommendations(now);
 const {rows}=await context.db.query<any>('SELECT * FROM live_recommendations_v2');expect(rows[0].assessment).toEqual(a);expect(rows[0].corners_before).toBe(9);expect(rows[0].outcome_5m).toBe('miss');expect(rows[0].outcome_10m).toBe('hit');
 const metrics=await(await performance()).json();expect(metrics.rows.find((r:any)=>r.dimension==='all').actual_percent).toBe(100);
 const results=await(await history()).json();expect(results.rows).toHaveLength(1);expect(results.rows[0].outcome_5m).toBe('miss');expect(results.rows[0].outcome_10m).toBe('hit');expect(results.rows[0].reason_10m).toBe('increase-observed-inside-window');expect(results.rows[0]).not.toHaveProperty('input_data');
 await cleanupLiveData();
},30000);
it('reports idle only after a successful empty collection',async()=>{
 await context.db.query("UPDATE live_engine_control SET last_success_at=NOW()-INTERVAL '60 seconds',last_attempt_at=NOW()-INTERVAL '60 seconds'");
 (globalThis as any).__cornerGptLiveEngine.hydratedAt=0;
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({matches:[]}))));
 const data=await(await central(new NextRequest('https://test.invalid/api/live/central'))).json();
 expect(data.collectionConfirmed).toBe(true);expect(data.matches).toEqual([]);
 expect((await(await health()).json()).status).toBe('idle');
 await context.db.query("UPDATE live_engine_control SET last_success_at=NOW()-INTERVAL '5 minutes'");
 expect((await(await health()).json()).status).toBe('degraded-collector');
},30000);
it('executes atomic central persistence and suppresses identical snapshots',async()=>{
 await context.db.query("UPDATE live_engine_control SET last_attempt_at=NOW()-INTERVAL '60 seconds'");
 (globalThis as any).__cornerGptLiveEngine.hydratedAt=0;
 const match={id:43,sourceIds:{scores365:43},source:'365scores',minute:70,homeTeam:{name:'A',score:0},awayTeam:{name:'B',score:0},observedAt:new Date().toISOString(),statsObservedAt:new Date().toISOString(),statsSource:'365scores',corners:{home:10,away:0,total:10}};
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({matches:[match]}))));
 const req=new NextRequest('https://test.invalid/api/live/central?history=compact');
 const result=await(await central(req)).json();expect(result.persistenceConfirmed,result.error).toBe(true);expect(result.matches[0].eventKey).toBe('43');
 const before=(await context.db.query<any>('SELECT COUNT(*)::int AS n FROM live_engine_snapshots')).rows[0].n;
 await context.db.query("UPDATE live_engine_control SET last_success_at=NOW()-INTERVAL '60 seconds',last_attempt_at=NOW()-INTERVAL '60 seconds'");
 const state=(globalThis as any).__cornerGptLiveEngine;state.hydratedAt=0;
 await central(req);
 const after=(await context.db.query<any>('SELECT COUNT(*)::int AS n FROM live_engine_snapshots')).rows[0].n;expect(after).toBe(before);
 const healthy=await(await health()).json();expect(healthy.databaseReachable).toBe(true);expect(healthy.activeMatches).toBe(1);
},30000);
it('keeps a fresh unchanged observation only while a signal needs evidence',async()=>{
 const state=(globalThis as any).__cornerGptLiveEngine;
 const t=Date.now(), at=(offset:number)=>new Date(t+offset).toISOString();
 const id=77, eventKey=String(id);
 const pair=(n:number)=>({home:n,away:0,total:n});
 const h:Sample[]=Array.from({length:6},(_,i)=>({capturedAt:at((i-6)*60000),minute:65+i,minuteNumber:65+i,corners:pair(i+4),shots:pair(10+i*2),dangerousAttacks:pair(i*2),quality:'verified',statsSource:'365scores'}));
 const a=assess(eventKey,h,at(-60000),t-60000);
 expect(a.decision).toBe('OPORTUNIDADE');
 const payload={id,sourceIds:{scores365:id},source:'365scores',minute:70,homeTeam:{name:'A',score:0},awayTeam:{name:'B',score:0},observedAt:at(0),statsObservedAt:at(-60000),statsSource:'365scores',corners:pair(9)};
 const req=new NextRequest('https://test.invalid/api/live/central');
 const collect=async()=>{
  await context.db.query("UPDATE live_engine_control SET last_success_at=NOW()-INTERVAL '60 seconds',last_attempt_at=NOW()-INTERVAL '60 seconds'");
  state.hydratedAt=0;
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({matches:[payload]}))));
  const result=await(await central(req)).json();
  expect(result.persistenceConfirmed,result.error).toBe(true);
 };
 const count=async()=>Number((await context.db.query<{n:number}>('SELECT COUNT(*)::int AS n FROM live_engine_snapshots WHERE event_key=$1',[eventKey])).rows[0].n);
 const age=()=>context.db.query("UPDATE live_engine_snapshots SET captured_at=NOW()-INTERVAL '50 seconds' WHERE id=(SELECT id FROM live_engine_snapshots WHERE event_key=$1 ORDER BY captured_at DESC LIMIT 1)",[eventKey]);
 await collect(); expect(await count()).toBe(1);
 await age();
 expect(await recordAssessments([{eventKey,homeTeam:payload.homeTeam,awayTeam:payload.awayTeam,engineHistory:h,assessment:a}])).toBe(1);
 await collect(); expect(await count()).toBe(1); // same provider read, never manufacture a new observation
 payload.statsObservedAt=at(0);
 await collect(); expect(await count()).toBe(2); // fresh provider read, no score/stat changes
},30000);
it.each([
 {id:51,stats:[{key:'3:total de chutes',label:'Total de chutes',home:'6',away:'4'},{key:'dangerous-attacks',label:'Ataques perigosos',home:'15',away:'12'},{key:'11:ataque',label:'Ataque',home:'83',away:'77'}],shots:10,attacks:160,dangerous:27},
 {id:52,stats:[{key:'shots-on-target',label:'Finalizações certas',home:'2',away:'1'},{key:'dangerous-attacks',label:'Ataques perigosos',home:'15',away:'12'}],shots:null,attacks:null,dangerous:27},
 {id:53,stats:[{key:'shots',label:'Finalizações',home:'0',away:'0'},{key:'total-attacks',label:'Total attacks',home:'0',away:'0'}],shots:0,attacks:0,dangerous:null},
])('persists distinct statistics without treating missing values as zero ($id)',async({id,stats,shots,attacks,dangerous})=>{
 await context.db.query("UPDATE live_engine_control SET last_success_at=NOW()-INTERVAL '60 seconds',last_attempt_at=NOW()-INTERVAL '60 seconds'");
 (globalThis as any).__cornerGptLiveEngine.hydratedAt=0;
 const now=new Date().toISOString();
 const match={id,sourceIds:{scores365:id},source:'365scores',minute:70,homeTeam:{name:'Casa',score:0},awayTeam:{name:'Fora',score:0},observedAt:now,statsObservedAt:now,statsSource:'365scores',corners:{home:2,away:1,total:3},liveStats:stats};
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({matches:[match]}))));
 const result=await(await central(new NextRequest('https://test.invalid/api/live/central?history=compact'))).json();
 expect(result.persistenceConfirmed,result.error).toBe(true);
 const rows=(await context.db.query<any>('SELECT snapshot_data FROM live_engine_snapshots WHERE event_key=$1 ORDER BY captured_at DESC LIMIT 1',[String(id)])).rows;
 expect(rows[0].snapshot_data.shots.total).toBe(shots);
 expect(rows[0].snapshot_data.attacks.total).toBe(attacks);
 expect(rows[0].snapshot_data.dangerousAttacks.total).toBe(dangerous);
 expect(result.matches[0].engineHistory.at(-1)).toEqual(rows[0].snapshot_data);
 expect(result.matches[0].assessment.modelVersion).toBe('live-heuristic-v4');
},30000);

it('coalesces repeated callers across instances without relabeling stale data',async()=>{
 const state=(globalThis as any).__cornerGptLiveEngine;
 await context.db.query("UPDATE live_engine_control SET last_success_at=NOW()-INTERVAL '30 seconds',last_attempt_at=NOW()-INTERVAL '40 seconds'");
 state.hydratedAt=0;
 const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 const req=new NextRequest('https://test.invalid/api/live/central');
 const recent=await(await central(req)).json();
 expect(fetcher).not.toHaveBeenCalled();expect(recent.collectionConfirmed).toBe(true);
 // A recently failed attempt must not cause every browser to retry acquisition.
 await context.db.query("UPDATE live_engine_control SET last_success_at=NOW()-INTERVAL '5 minutes',last_attempt_at=NOW(),last_error='Source unavailable'");
 state.hydratedAt=0;
 const stale=await(await central(req)).json();
 expect(fetcher).not.toHaveBeenCalled();expect(stale.collectionConfirmed).toBe(false);
 expect(stale.matches.every((m:any)=>m.assessment.ready===false)).toBe(true);
},30000);

it('persists distinct announced and played values and builds a range only from prior same-competition games', async()=>{
 const { enrichAddedTimeForecasts, saveAddedTimeObservations }=await import('./addedTimeHistory');
 const now=Date.now();
 const rows=Array.from({length:30},(_,i)=>({key:'added-'+i,source:'365scores',competitionId:907,
   minute:45, addedTime:{firstHalf:{played:{minutes:2+i%4,source:'365Scores' as const}}}}));
 for(const [i,m] of rows.entries()) await saveAddedTimeObservations([m],v=>v.key,new Date(now-(i+1)*86400000).toISOString());
 const live={source:'365scores',competitionId:907,minute:42,statusText:'Primeiro Tempo',kickoffAt:new Date(now-42*60000).toISOString()};
 const result=await enrichAddedTimeForecasts([live,{...live,competitionId:908},{...live,minute:45}]);
 expect(result[0]).toHaveProperty('addedTimeForecast.to',5);
 expect(result[0]).toHaveProperty('addedTimeForecast.target','played');
 expect(result[1]).not.toHaveProperty('addedTimeForecast');expect(result[2]).not.toHaveProperty('addedTimeForecast');
 const label={...live,key:'added-0',addedTime:{firstHalf:{announced:{minutes:8,source:'Sofascore' as const}}}};
 await saveAddedTimeObservations([label],v=>v.key,new Date(now).toISOString());
 await saveAddedTimeObservations([label],v=>v.key,new Date(now+1000).toISOString());
 const {rows:stored}=await context.db.query("SELECT target,minutes FROM live_added_time_observations WHERE event_key='added-0' ORDER BY target");
 expect(stored).toEqual([{target:'announced',minutes:8},{target:'played',minutes:2}]);
},30000);

it('reports added-time coverage from persisted active data without fetching a provider', async()=>{
  const now=new Date().toISOString();
  await context.db.query("UPDATE live_engine_control SET last_success_at=$1,last_error=NULL",[now]);
  await context.db.query("INSERT INTO live_engine_matches(event_key,match_data,updated_at) VALUES($1,$2,$3)",
    ['added-health',{addedTime:{firstHalf:{announced:{minutes:8}}},stoppageSignals:{firstHalf:{source:'API-Football',events:[{category:'dismissal'}]}}},now]);
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  const {addedTimeCoverage}=await(await health()).json();
  expect(addedTimeCoverage).toEqual({withAnnouncements:1,withPlayed:0,withForecast:0,withEvents:1,withApiFootballEvents:1});
  expect(fetcher).not.toHaveBeenCalled();
});
