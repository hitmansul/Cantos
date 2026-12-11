import { historicalRange, type Half, type Label } from './addedTime';

export const PREMIER_LEAGUE_KEY = '365scores:7';
const DAY = 86_400_000;
type PlayedFixture = {
  fixtureId: string;
  kickoff: number;
  available: number;
  firstHalf: number;
  secondHalf: number;
};
type Cohort = { fixtures: PlayedFixture[]; available: number };
const isoTime = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)
    ? Date.parse(value) : NaN;
const validMinute = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 30;

/** No bundled match data. A reviewed, licensed one-off cohort is supplied server-side. */
export function readPremierLeagueCohort(raw: string | undefined): Cohort | undefined {
  if (!raw || raw.length > 32_000) return;
  try {
    const { availableAt, competition, target, fixtures } = JSON.parse(raw);
    const available = isoTime(availableAt);
    if (competition !== PREMIER_LEAGUE_KEY || target !== 'played' || !Number.isFinite(available) ||
        !Array.isArray(fixtures) || fixtures.length < 30 || fixtures.length > 120) return;
    const verified: PlayedFixture[] = [];
    const ids = new Set<string>();
    for (const value of fixtures) {
      if (!value || typeof value !== 'object') return;
      const { fixtureId, kickoffAt, firstHalf, secondHalf } = value;
      const kickoff = isoTime(kickoffAt);
      if (typeof fixtureId !== 'string' || !/^[1-9]\d{0,14}$/.test(fixtureId) || ids.has(fixtureId) ||
          !Number.isFinite(kickoff) || kickoff + 90 * 60_000 > available ||
          !validMinute(firstHalf) || !validMinute(secondHalf)) return;
      ids.add(fixtureId);
      verified.push({ fixtureId, kickoff, available, firstHalf, secondHalf });
    }
    verified.sort((a,b) => b.kickoff-a.kickoff || Number(a.fixtureId)-Number(b.fixtureId));
    return { fixtures: verified, available };
  } catch { return undefined; }
}

export function premierLeaguePlayedRange(cohort: Cohort | undefined, kickoff: number, half: Half) {
  if (!cohort || !Number.isFinite(kickoff) || cohort.available >= kickoff) return;
  const labels = cohort.fixtures.filter(r=>r.kickoff > kickoff-90*DAY).map((r): Label=>({
    event_key:'scores365:'+r.fixtureId, competition_key:PREMIER_LEAGUE_KEY, half, target:'played',
    minutes:r[half], observed_at:new Date(r.available).toISOString(),
  }));
  return historicalRange(labels,half);
}
