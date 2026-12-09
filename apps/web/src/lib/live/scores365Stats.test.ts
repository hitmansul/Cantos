// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { collectScores365Stats, MAX_CONCURRENT_SCORES365_STATS } from './scores365Stats';
import { NextRequest } from 'next/server';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });
const match = (id: number, competition = 'Liga') => ({ id, sourceIds: { scores365: id }, competition,
  homeTeam: { id: id * 10 }, awayTeam: { id: id * 10 + 1 } });
const response = (id: number) => new Response(JSON.stringify({ games: [{ id }], statistics: [
  { id: 8, name: 'Escanteios', competitorId: id * 10, value: '0' },
  { id: 8, name: 'Escanteios', competitorId: id * 10 + 1, value: '2' },
] }));

it('requests each event separately and retains real zero corners on both fixtures', async () => {
  const fetcher = vi.fn(async (url: string) => {
    const ids = new URL(url).searchParams.get('games')!;
    expect(ids).not.toContain(',');
    return response(Number(ids));
  });
  vi.stubGlobal('fetch', fetcher);
  const results = await collectScores365Stats([match(1), match(2)], {});
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect([...results.keys()]).toEqual([1, 2]);
  expect(results.get(2)?.statistics.map(s => s.competitorId)).toEqual([20, 21]);
  expect(results.get(2)?.statistics[0].value).toBe('0');
});

it('covers every event, deduplicates IDs and prioritizes followed games and Brasileirão', async () => {
  const fetcher = vi.fn(async (url: string) => response(Number(new URL(url).searchParams.get('games'))));
  vi.stubGlobal('fetch', fetcher);
  const matches = Array.from({ length: 25 }, (_, i) => match(i + 1));
  matches[23].competition = 'Brasileirão - Série A';
  const results = await collectScores365Stats([...matches, match(25)], {}, [25]);
  expect(fetcher).toHaveBeenCalledTimes(25);
  expect(fetcher.mock.calls.slice(0, 2).map(([url]) => Number(new URL(url).searchParams.get('games')))).toEqual([25, 24]);
  expect(results.has(25)).toBe(true);
  expect(results.has(24)).toBe(true);
  expect(results.has(23)).toBe(true);
});

it('isolates errors and absent statistics without manufacturing zero counters', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce(new Response(JSON.stringify({ statistics: [] })))
    .mockResolvedValueOnce(response(3)));
  const results = await collectScores365Stats([match(1), match(2), match(3)], {});
  expect([...results.keys()]).toEqual([3]);
});

it('rejects a response for another fixture even if the same team participates', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(1)));
  const second = { ...match(2), homeTeam: { id: 10 } };
  expect((await collectScores365Stats([second], {})).size).toBe(0);
});

it('does not treat another provider ID as a 365Scores event', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  await collectScores365Stats([{ id: 1, homeTeam: { id: 10 }, awayTeam: { id: 11 } }], {});
  expect(fetcher).not.toHaveBeenCalled();
});

it('delivers corners for both games through the live route and respects a changed priority', async () => {
  vi.resetModules();
  const fetcher = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/web/games/') return new Response(JSON.stringify({ games: [1, 2].map(id => ({
      id, sportId: 1, statusGroup: 3, gameTime: 67, competitionDisplayName: 'Brasileirão - Série A',
      homeCompetitor: { id: id * 10, name: `Casa ${id}` }, awayCompetitor: { id: id * 10 + 1, name: `Fora ${id}` },
    })) }));
    if (url.pathname === '/web/game/stats/') return response(Number(url.searchParams.get('games')));
    return new Response('{}', { status: 503 });
  });
  vi.stubGlobal('fetch', fetcher);
  const { GET } = await import('@/app/api/365scores/live/route');
  const result = await (await GET(new NextRequest('https://test.invalid/api/365scores/live?priority=2'))).json();
  expect(result.matches).toHaveLength(2);
  expect(result.matches.map((m: { corners: unknown }) => m.corners)).toEqual([
    { home: 0, away: 2, total: 2 }, { home: 0, away: 2, total: 2 },
  ]);
  const before = fetcher.mock.calls.length;
  await GET(new NextRequest('https://test.invalid/api/365scores/live?priority=2'));
  expect(fetcher.mock.calls.length).toBe(before);
  await GET(new NextRequest('https://test.invalid/api/365scores/live?priority=1'));
  expect(fetcher.mock.calls.length).toBeGreaterThan(before);
});

it('forwards canonical pending events and followed 365 IDs to statistics selection', async () => {
  const fetcher = vi.fn(async (_input: string | URL) => new Response(JSON.stringify({ matches: [] })));
  vi.stubGlobal('fetch', fetcher);
  const { GET } = await import('@/app/api/live/corners-fast/route');
  await GET(new NextRequest('https://test.invalid/api/live/corners-fast?follow=4632667&required=scores365:123,apiFootball:456'));
  const url = new URL(String(fetcher.mock.calls[0][0]));
  expect(url.searchParams.get('priority')).toBe('123,4632667');
});

it('limits concurrent requests while draining the complete queue', async () => {
  let active = 0, peak = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return response(Number(new URL(url).searchParams.get('games')));
  }));
  const results = await collectScores365Stats(Array.from({length: 40}, (_, i) => match(i + 1)), {});
  expect(peak).toBe(MAX_CONCURRENT_SCORES365_STATS);
  expect(active).toBe(0);
  expect(results.size).toBe(40);
});
it('returns partial coverage at the deadline without starting more requests', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async (url: string) => {
    await new Promise(resolve => setTimeout(resolve, 1000));
    return response(Number(new URL(url).searchParams.get('games')));
  });
  vi.stubGlobal('fetch', fetcher);
  const pending = collectScores365Stats(Array.from({length: 100}, (_, i) => match(i + 1)), {});
  await vi.advanceTimersByTimeAsync(6000);
  const results = await pending;
  expect(fetcher).toHaveBeenCalledTimes(72);
  expect(results.size).toBe(72);
});
it('stops dispatching queued requests after the provider rate limits a worker', async () => {
  const fetcher = vi.fn(async () => new Response('{}', {status: 429}));
  vi.stubGlobal('fetch', fetcher);
  const results = await collectScores365Stats(Array.from({length: 40}, (_, i) => match(i + 1)), {});
  expect(fetcher).toHaveBeenCalledTimes(MAX_CONCURRENT_SCORES365_STATS);
  expect(results.size).toBe(0);
});

it('reuses the bounded detail feed without treating publication times as stoppage durations', async () => {
  vi.resetModules();
  const fetcher = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/web/games/') return new Response(JSON.stringify({ games: Array.from({length:13},(_,i) => {
      const id = i + 20;
      return {id, sportId:1, statusGroup:3, gameTime:45, gameTimeDisplay:"45'", statusText:'Intervalo',
        preciseGameTime:{minutes:45,seconds:0}, homeCompetitor:{id:id*10,name:`Casa ${id}`}, awayCompetitor:{id:id*10+1,name:`Fora ${id}`}};
    }) }));
    if (url.pathname === '/web/game/stats/') return response(Number(url.searchParams.get('games')));
    if (url.pathname === '/web/game/') {
      const gameId = Number(url.searchParams.get('gameId'));
      if (gameId === 21) return new Response('{}', {status:503});
      if (gameId === 22) return new Response(JSON.stringify({game:{playByPlay:{feedURL:'https://test.invalid/match-feed'}}}));
      return new Response(JSON.stringify({game:{events:[{gameTime:26,eventType:{id:1000,name:'Substitution'}}]}}));
    }
    if (url.pathname === '/match-feed') return new Response(JSON.stringify({Messages:[
      {Comment:'Atendimento médico',Period:'1',Timeline:'40′',LastModified:'2026-01-01T20:40:00Z'},
      {Comment:'O jogo recomeça',Period:'1',Timeline:'40′',LastModified:'2026-01-01T20:41:00Z'},
      {Comment:'Revisão do VAR',Period:'2',Timeline:'72′',LastModified:'2026-01-01T21:20:00Z'},
    ]}));
    return new Response('{}', {status:503});
  });
  vi.stubGlobal('fetch', fetcher);
  const { GET } = await import('@/app/api/365scores/live/route');
  const result = await (await GET(new NextRequest('https://test.invalid/api/365scores/live'))).json();
  expect(result.matches[0]).toMatchObject({
    minute:"45'", stoppageCoverage:'detail-received',
    stoppageSignals:{firstHalf:{events:[{timeline:'26′',reason:'Substituição'}]}},
  });
  expect(result.matches[0].periodStoppage).toBeUndefined();
  expect(result.matches[1].stoppageCoverage).toBe('detail-unavailable');
  expect(result.matches[2].periodStoppage).toBeUndefined();
  expect(result.matches[2].stoppageSignals).toEqual({
    firstHalf:{events:[{timeline:'40′',category:'medical',reason:'Atendimento médico'}]},
    secondHalf:{events:[{timeline:'72′',category:'var',reason:'Revisão do VAR'}]},
  });
  expect(result.matches.at(-1).stoppageCoverage).toBe('detail-not-requested');
  expect(fetcher.mock.calls.filter(([url])=>new URL(String(url)).pathname==='/web/game/')).toHaveLength(12);
});

it('fills only the missing half from the existing API-Football live response for the same fixture', async () => {
  vi.resetModules();
  vi.stubEnv('API_FOOTBALL_KEY','unit-test-key');
  const kickoff = '2026-12-07T20:00:00Z';
  const fetcher = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/web/games/') return new Response(JSON.stringify({games:[{
      id:20,sportId:1,statusGroup:3,gameTime:78,startTime:kickoff,
      competitionDisplayName:'Liga (Brasil)',
      homeCompetitor:{id:200,name:'Casa'},awayCompetitor:{id:201,name:'Fora'},
    }]}));
    if (url.pathname === '/web/game/stats/') return response(Number(url.searchParams.get('games')));
    if (url.pathname === '/web/game/') return new Response(JSON.stringify({game:{events:[{gameTime:26,eventType:{id:1000,name:'Substitution'}}]}}));
    if (url.pathname === '/fixtures') return new Response(JSON.stringify({response:[{
      fixture:{id:30,date:kickoff,status:{elapsed:78,short:'2H'}},
      teams:{home:{id:300,name:'Casa'},away:{id:301,name:'Fora'}},
      league:{id:100,name:'Liga',country:'Brasil'},goals:{home:0,away:0},
      events:[{time:{elapsed:26,extra:null},type:'Subst',detail:'Substitution 1'},
        {time:{elapsed:64,extra:null},type:'Var',detail:'Goal cancelled'},
        {time:{elapsed:65,extra:null},type:'Card',detail:'Yellow Card'},
        {time:{elapsed:70,extra:null},type:'Goal',detail:'Missed Penalty'}],
    }]}));
    return new Response('{}',{status:503});
  });
  vi.stubGlobal('fetch',fetcher);
  const {GET} = await import('@/app/api/365scores/live/route');
  const result = await (await GET(new NextRequest('https://test.invalid/api/365scores/live'))).json();
  expect(result.matches).toHaveLength(1);
  const [game] = result.matches;
  expect(game.sourceIds).toEqual({scores365:20,apiFootball:30});
  expect(game.stoppageSignals.firstHalf.events).toHaveLength(1);
  expect(game.stoppageSignals.firstHalf.source).toBeUndefined();
  expect(game.stoppageSignals.secondHalf).toMatchObject({source:'API-Football',events:[{
    timeline:'64′',reason:'Gol anulado (VAR)',category:'var',
  }]});
  expect(game.stoppageSignals.secondHalf.events).toHaveLength(1);
  expect(game.stoppageSignals.secondHalf.events[0]).not.toHaveProperty('durationMs');
  expect(game.periodStoppage).toBeUndefined();
  expect(fetcher.mock.calls.filter(([url])=>new URL(String(url)).pathname==='/fixtures')).toHaveLength(1);
  expect(fetcher.mock.calls.some(([url])=>new URL(String(url)).pathname==='/fixtures/events')).toBe(false);
});

it('prioritizes a late match outside the provider’s first twelve and replays its documented events', async () => {
  vi.resetModules();
  const id = 4804769;
  const game = (id: number, minute: number) => ({
    id, sportId:1, statusGroup:3, gameTime:minute, gameTimeDisplay:`${minute}'`,
    statusText:minute > 45 ? 'Segundo Tempo' : 'Primeiro Tempo',
    homeCompetitor:{id:id*10,name:`Casa ${id}`}, awayCompetitor:{id:id*10+1,name:`Fora ${id}`},
  });
  const games = [...Array.from({length:14}, (_, i) => game(i+20, 16)), game(id,89)];
  const event = (gameTime:number, eventId:number, name:string) => ({gameTime, addedTime:0, eventType:{id:eventId,name}});
  const fetcher = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/web/games/') return Response.json({games});
    if (url.pathname === '/web/game/stats/') return response(Number(url.searchParams.get('games')));
    if (url.pathname === '/web/game/') return Response.json({game:
      Number(url.searchParams.get('gameId')) === id ? {playByPlay:{feedURL:'https://test.invalid/ceramica-feed'},events:[
        event(6,1000,'Substitution'), event(72,3,'Cartão Vermelho'),
        ...[77,77,81,81,87,88,88].map(min => event(min,1000,'Substitution')),
      ]} : {events:[]},
    });
    if (url.pathname === '/ceramica-feed') return Response.json({Messages:[
      {Period:'2', Timeline:'76', LastModified:'2026-12-08T19:44:46Z', Comment:'Delay in match because of an injury (Ceramica Cleopatra).'},
      {Period:'2', Timeline:'76', LastModified:'2026-12-08T19:44:51Z', Comment:'Delay over. They are ready to continue.'},
      {Period:'2', Timeline:'64', LastModified:'2026-12-08T19:31:57Z', Comment:'Delay in match because of an injury (Al Mokawloon).'},
      {Period:'1', Timeline:'25', LastModified:'2026-12-08T18:25:30Z', Comment:'Delay in match for a drinks break.'},
      {Period:'1', Timeline:'25', LastModified:'2026-12-08T19:09:12Z', Comment:'Delay over. They are ready to continue.'},
    ]});
    return new Response('{}',{status:503});
  });
  vi.stubGlobal('fetch',fetcher);
  const {GET} = await import('@/app/api/365scores/live/route');
  const result = await (await GET(new NextRequest('https://test.invalid/api/365scores/live'))).json();
  expect(result.matches.map((m:{id:number}) => m.id)).toEqual(games.map(m => m.id));
  expect(result.matches.at(-1)).toMatchObject({id,stoppageCoverage:'detail-received',
    stoppageSignals:{firstHalf:{events:[{timeline:'6′'},{timeline:'25′',reason:'Pausa para hidratação'}]},
    secondHalf:{events:[
      {timeline:'64′',reason:'Atendimento médico'},
      {timeline:'72′',reason:'Expulsão'},
      {timeline:'76′',reason:'Atendimento médico'},
      ...[77,81,87,88].map(min => ({timeline:`${min}′`,reason:'Substituição'})),
    ]}},
  });
  expect(result.matches.at(-1).periodStoppage).toBeUndefined();
  expect(fetcher.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/web/game/')).toHaveLength(12);
});

it('retrieves a recent whistled final from the same budget but does not list it as live', async () => {
  vi.resetModules();
  const make = (id:number) => ({id,sportId:1,statusGroup:3,gameTime:78,
    competitionId:552,homeCompetitor:{id:id*10,name:'Casa '+id},awayCompetitor:{id:id*10+1,name:'Fora '+id}});
  const completed = {...make(4804769),statusGroup:4,statusId:3};
  const fetcher = vi.fn(async(input:string|URL)=>{
    const url=new URL(String(input));
    if(url.pathname==='/web/games/') return Response.json({games:[completed,...Array.from({length:12},(_,i)=>make(i+90))]});
    if(url.pathname==='/web/game/stats/') return response(Number(url.searchParams.get('games')));
    if(url.pathname==='/web/game/') return Response.json({game:Number(url.searchParams.get('gameId'))===completed.id
      ? {playByPlay:{feedURL:'https://test.invalid/final-clock'}} : {events:[]}});
    if(url.pathname==='/final-clock') return Response.json({Messages:[
      {TypeName:'end 1',Period:'1',Timeline:'45',TimeLineSecondaryText:"+6'"},
      {TypeName:'end 2',Period:'2',Timeline:'90',TimeLineSecondaryText:"+7'"},
    ]});
    return new Response('{}',{status:503});
  });
  vi.stubGlobal('fetch',fetcher);
  const {GET}=await import('@/app/api/365scores/live/route');
  const out=await(await GET(new NextRequest('https://test.invalid/api/365scores/live?stoppageFinal=4804769'))).json();
  expect(out.matches.map((m:{id:number})=>m.id)).not.toContain(completed.id);
  expect(out.finishedAddedTime).toEqual([{id:completed.id,source:'365scores',competitionId:552,minute:90,
    addedTime:{firstHalf:{played:{minutes:6,source:'365Scores'}},secondHalf:{played:{minutes:7,source:'365Scores'}}}}]);
  expect(fetcher.mock.calls.filter(([u])=>new URL(String(u)).pathname==='/web/game/')).toHaveLength(12);
});
