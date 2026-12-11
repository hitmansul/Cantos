// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { enrichAddedTimeForecasts } from './addedTimeHistory';
import { premierLeaguePlayedRange, readPremierLeagueCohort } from './addedTimePremierPilot';

const { sql } = vi.hoisted(() => ({ sql: vi.fn() }));
vi.mock('@/app/api/utils/sql', () => ({ liveAuxSql: sql }));
const kickoffAt = '2026-12-12T15:00:00Z';
const availableAt = '2026-12-11T18:46:00Z';
const fixtures = Array.from({length: 40}, (_,i) => ({
  fixtureId: String(i+1), kickoffAt:new Date(Date.UTC(2026,10,i+1,15)).toISOString(),
  firstHalf: 2+i%4, secondHalf: 3+i%6,
}));
const seed = { availableAt, competition:'365scores:7', target:'played', fixtures };
const match = { source:'365scores', competitionId:7, kickoffAt, minute:38, statusText:'1st half' };
afterEach(() => { vi.unstubAllEnvs(); sql.mockReset(); });

it('returns the validated played range for each half and does not use a seed before availability or after expiry',()=>{
  const cohort = readPremierLeagueCohort(JSON.stringify(seed));
  expect(premierLeaguePlayedRange(cohort,Date.parse(kickoffAt),'firstHalf')).toMatchObject({from:2,to:5,target:'played',withinRange:10});
  expect(premierLeaguePlayedRange(cohort,Date.parse(kickoffAt),'secondHalf')).toMatchObject({from:3,to:8,target:'played',withinRange:10});
  expect(premierLeaguePlayedRange(cohort,Date.parse(availableAt),'firstHalf')).toBeUndefined();
  expect(premierLeaguePlayedRange(cohort,Date.parse('2027-03-15T15:00:00Z'),'firstHalf')).toBeUndefined();
});

it('fails closed on malformed, duplicate, announced, impossible or mismatched data',()=>{
  expect(readPremierLeagueCohort('{')).toBeUndefined();
  for (const invalid of [
    {...seed, competition:'365scores:113'}, {...seed,target:'announced'},
    {...seed, fixtures:[...fixtures, fixtures[0]]},
    {...seed, fixtures:[{...fixtures[0], kickoffAt:availableAt}, ...fixtures.slice(1)]},
    {...seed, fixtures:[{...fixtures[0], secondHalf:null}, ...fixtures.slice(1)]},
  ]) expect(readPremierLeagueCohort(JSON.stringify(invalid))).toBeUndefined();
});

it('is opt-in, restricted to the verified league and pre-board windows, and never fabricates observations',async()=>{
  sql.mockResolvedValue([]);
  vi.stubEnv('CANTOS_PREMIER_ADDED_TIME_COHORT','');
  expect(await enrichAddedTimeForecasts([match])).toEqual([match]);
  vi.stubEnv('CANTOS_PREMIER_ADDED_TIME_COHORT',JSON.stringify(seed));
  const second = {...match, minute:87, statusText:'2nd half'};
  const other = {...match, competitionId:113};
  const unmapped = {...match, competitionIdMatchesSource:false};
  const outside = {...match, minute:34};
  const board = {...match, addedTime:{firstHalf:{announced:{minutes:4,source:'Sofascore' as const}}}};
  const results = await enrichAddedTimeForecasts([match,second,other,unmapped,outside,board]);
  expect(results[0]).toMatchObject({addedTimeForecast:{target:'played',half:'firstHalf',from:2,to:5}});
  expect(results[1]).toMatchObject({addedTimeForecast:{target:'played',half:'secondHalf',from:3,to:8}});
  expect(results[0]).not.toHaveProperty('addedTime');
  expect(results.slice(2)).toEqual([other,unmapped,outside,board]);
});

it('prefers existing history and allows the pilot to survive an optional database failure',async()=>{
  vi.stubEnv('CANTOS_PREMIER_ADDED_TIME_COHORT',JSON.stringify(seed));
  sql.mockResolvedValueOnce(fixtures.map((f,i)=>({
    competition_key:'365scores:7', half:'firstHalf', target:'announced', minutes:4+i%4,
    event_key:f.fixtureId, cutoff:'2026-12-12T15:00:00.000Z',
  }))).mockRejectedValueOnce(new Error('optional history timeout'));
  expect((await enrichAddedTimeForecasts([match]))[0]).toHaveProperty('addedTimeForecast.target','announced');
  expect((await enrichAddedTimeForecasts([match]))[0]).toHaveProperty('addedTimeForecast.target','played');
});
