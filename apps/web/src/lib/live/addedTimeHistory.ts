import { liveAuxSql as sql } from '@/app/api/utils/sql';
import { halves, historicalRange, matchHalf, type AddedTime, type AddedTimeForecast, type Half, type Label } from './addedTime';

import { PREMIER_LEAGUE_KEY, premierLeaguePlayedRange, readPremierLeagueCohort } from './addedTimePremierPilot';

type Match = {
  source?: string; competitionId?: number; kickoffAt?: string; minute: number|string;
  statusText?: string; competitionIdMatchesSource?: boolean; addedTime?: AddedTime; displayAddedTime?: AddedTime;
  addedTimeForecast?: AddedTimeForecast;
};
const competitionKey = (match: Match) => {
  const {source, competitionId} = match;
  return match.competitionIdMatchesSource !== false && source && ['365scores','api-football','sofascore'].includes(source) && Number.isSafeInteger(competitionId) && competitionId! > 0
    ? source+':'+competitionId : undefined;
};
function forecastHalf(match: Match): Half|undefined {
  const half = matchHalf(match.statusText,match.minute);
  const minute = Number(String(match.minute).match(/^(\d{1,2})['′]?$/)?.[1]);
  if (half === 'firstHalf' && minute >= 35 && minute < 45) return half;
  if (half === 'secondHalf' && minute >= 80 && minute < 90) return half;
}

/** No provider call; restrict database work to competitions/halves that need a forecast. */
export async function enrichAddedTimeForecasts<T extends Match>(matches: T[]): Promise<T[]> {
  const requests = matches.flatMap(match=>{
    const competition = competitionKey(match), half = forecastHalf(match);
    const kickoff = Date.parse(match.kickoffAt ?? '');
    return competition && half && Number.isFinite(kickoff) && !match.addedTime?.[half]?.announced
      ? [{ competition, half, cutoff:new Date(kickoff).toISOString() }] : [];
  });
  const unique = [...new Map(requests.map(r=>[`${r.competition}:${r.half}:${r.cutoff}`,r])).values()].slice(0,30);
  if (!unique.length) return matches;
  const pilot = requests.some(r=>r.competition===PREMIER_LEAGUE_KEY)
    ? readPremierLeagueCohort(process.env.CANTOS_PREMIER_ADDED_TIME_COHORT) : undefined;
  let labels: (Label & {cutoff:string})[];
  try {
    labels = await sql`SELECT r.competition_key, r.half, r.target, r.event_key, r.minutes, r.observed_at, k.cutoff AS cutoff
      FROM jsonb_to_recordset(${JSON.stringify(unique)}::jsonb) AS k(competition text, half text, cutoff text)
      CROSS JOIN (VALUES ('announced'), ('played')) AS targets(target)
      CROSS JOIN LATERAL (
        SELECT o.* FROM live_added_time_observations o WHERE o.competition_key=k.competition AND o.half=k.half AND o.target=targets.target
        AND o.observed_at < k.cutoff::timestamptz AND o.observed_at > k.cutoff::timestamptz-INTERVAL '90 days'
        ORDER BY o.observed_at DESC, o.event_key LIMIT 30
      ) r ORDER BY r.observed_at DESC, r.event_key` as (Label & {cutoff:string})[];
  } catch (error) {
    if (!pilot) throw error;
    labels = []; // Licensed cohort remains usable even if the optional history read failed.
  }
  const groups = new Map<string, Label[]>();
  for (const row of labels) {
    const key = `${row.competition_key}:${row.half}:${row.cutoff}`;
    const group = groups.get(key) ?? []; group.push(row); groups.set(key,group);
  }
  return matches.map(match=>{
    const half = forecastHalf(match), competition=competitionKey(match), kickoff=Date.parse(match.kickoffAt ?? '');
    if (!half || !competition || !Number.isFinite(kickoff) || match.addedTime?.[half]?.announced) return match;
    const forecast=historicalRange(groups.get(`${competition}:${half}:${new Date(kickoff).toISOString()}`) ?? [], half)
      ?? (competition===PREMIER_LEAGUE_KEY && !match.displayAddedTime?.[half]?.announced && !match.addedTime?.[half]?.played
        ? premierLeaguePlayedRange(pilot,kickoff,half) : undefined);
    return forecast ? {...match,addedTimeForecast:forecast} : match;
  });
}

/** Store one answer per match, half and target, separately from the rolling live snapshots. */
export async function saveAddedTimeObservations<T extends Match>(matches:T[], getKey:(match:T)=>string, observedAt:string) {
  const rows=matches.flatMap(match=>{
    const key=getKey(match), competition=competitionKey(match);
    if (!key || !competition) return [];
    return halves.flatMap(half=>(['announced','played'] as const).flatMap(target=>{
      const o=match.addedTime?.[half]?.[target];
      return o ? [{event_key:key,competition_key:competition,half,target,minutes:o.minutes,source:o.source}] : [];
    }));
  });
  if (!rows.length) return;
  const distinct = [...new Map(rows.map(row=>[`${row.event_key}:${row.half}:${row.target}`,row])).values()];
  await sql`INSERT INTO live_added_time_observations(event_key,competition_key,half,target,minutes,source,observed_at)
    SELECT event_key,competition_key,half,target,minutes,source,${observedAt}::timestamptz
    FROM jsonb_to_recordset(${JSON.stringify(distinct)}::jsonb) AS x(event_key text, competition_key text,half text,target text,minutes integer,source text)
    ON CONFLICT (event_key,half,target) DO UPDATE SET minutes=EXCLUDED.minutes,source=EXCLUDED.source,observed_at=EXCLUDED.observed_at
    WHERE live_added_time_observations.observed_at<EXCLUDED.observed_at
    AND live_added_time_observations.minutes<>EXCLUDED.minutes`;
}
