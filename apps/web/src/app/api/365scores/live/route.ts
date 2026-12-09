/**
 * Live matches endpoint — uses Sofascore as primary source (most reliable),
 * with API-Football as secondary source for corner statistics.
 *
 * Sofascore's /sport/football/events/live returns ALL live football matches globally.
 */
import { NextRequest, NextResponse } from 'next/server';
import { collectScores365Stats, type Scores365Statistic } from '@/lib/live/scores365Stats';
import { sameFixture } from '@/lib/live/identity';
import { collectScores365Events, collectApiFootballEvents, fillMissingStoppageHalves, type StoppageSignals } from '@/lib/live/stoppageSignals';
import { matchHalf, reconcileAddedTime, scores365AddedTime, sofaAddedTime, type AddedTime, type FinishedAddedTime } from '@/lib/live/addedTime';
import { apiFootballGet } from '../../utils/apiFootball';

interface LiveMatch {
  observedAt?: string;
  statsObservedAt?: string;
  kickoffAt?: string;
  id: number;
  minute: number | string;
  statusText: string;
  homeTeam: { id: number; name: string; score: number };
  awayTeam: { id: number; name: string; score: number };
  competition?: string;
  competitionId: number;
  corners?: { home: number; away: number; total: number };
  liveStats?: LiveStatRow[];
  statsSource?: '365scores' | 'sofascore' | 'api-football';
  source?: string;
  sourceIds?: {
    scores365?: number;
    sofascore?: number;
    apiFootball?: number;
  };
  stoppage?: StoppageInfo;
  periodStoppage?: PeriodStoppageInfo;
  stoppageSignals?: StoppageSignals;
  addedTime?: AddedTime;
  competitionIdMatchesSource?: boolean;
  stoppageCoverage?: 'detail-received' | 'detail-unavailable' | 'detail-not-requested';
}

interface StoppageIncident {
  startAt: string;
  endAt?: string;
  durationMs?: number;
  reason: string;
  period?: PeriodKey;
  rawPeriod?: string;
  timeline?: string;
}

interface StoppageInfo {
  totalStoppedMs: number;
  totalStoppedMinutes: number;
  predictedAddedMs: number | null;
  predictedAddedMinutes: number | null;
  source:
    | '365scores-actual-play-time'
    | '365scores-sportradar'
    | '365scores-announced-added-time'
    | 'sofascore-announced-added-time'
    | 'api-football-announced-added-time';
  kind?: 'calculated-stoppage' | 'announced-added-time';
  incidents: StoppageIncident[];
  periods?: PeriodStoppageInfo;
}

type PeriodKey = 'firstHalf' | 'secondHalf';

interface PeriodStoppageSummary {
  totalStoppedMs: number | null;
  totalStoppedMinutes: number | null;
  predictedAddedMs: number | null;
  predictedAddedMinutes: number | null;
  actualAddedMinutes: number | null;
  source?: StoppageInfo['source'];
  kind?: StoppageInfo['kind'];
  incidents: StoppageIncident[];
}

interface PeriodStoppageInfo {
  firstHalf: PeriodStoppageSummary;
  secondHalf: PeriodStoppageSummary;
}

interface Scores365Game {
  startTime?: string;
  id: number;
  sportId?: number;
  statusGroup?: number;
  statusId?: number;
  statusText?: string;
  gameTime?: number;
  competitionId?: number;
  competitionDisplayName?: string;
  competition?: { name?: string };
  homeCompetitor?: { id?: number; name?: string; score?: number; sportId?: number; countryId?: number };
  awayCompetitor?: { id?: number; name?: string; score?: number; sportId?: number; countryId?: number };
  actualPlayTime?: Scores365ActualPlayTime;
  gameTimeDisplay?: string;
  preciseGameTime?: string | { minutes?: number; seconds?: number };
}

interface Scores365ActualPlayTime {
  title?: string;
  actualTime?: { name?: string; progress?: number };
  totalTime?: { name?: string; progress?: number };
}

interface LiveStatRow {
  key: string;
  label: string;
  home: string;
  away: string;
  order: number;
  categoryOrder: number;
  category?: string;
  isMajor?: boolean;
}

interface PlayByPlayMessage {
  Comment?: string;
  Period?: string;
  Timeline?: string;
}

interface ApiFootballLiveFixture {
  events?: unknown;
  fixture: {
    date?: string;
    id: number;
    status: { elapsed?: number; extra?: number; short?: string; long?: string };
  };
  league: { id: number; name: string; country: string };
  teams: {
    home: { id: number; name: string };
    away: { id: number; name: string };
  };
  goals: { home: number | null; away: number | null };
}

interface ApiFootballTeamStatistics {
  team: { id: number; name?: string };
  statistics: Array<{ type: string; value: number | string | null }>;
}

const SCORES365_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

const SCORES365_COUNTRIES: Record<number, string> = {
  18: 'EUA',
  24: 'Suecia',
  25: 'Finlandia',
  51: 'Equador',
  70: 'Etiopia',
  73: 'Camaroes',
  86: 'Coreia do Sul',
  113: 'Bolivia',
  121: 'Uzbequistao',
  146: 'Panama',
  252: 'Aruba',
};

const MAX_STOPPAGE_ENRICHMENT = 12;
const MAX_API_FOOTBALL_STATS_ENRICHMENT = 8;
const LIVE_CACHE_TTL_MS = 20_000;
const STOPPAGE_MIN_DURATION_MS = 15_000;
const STOPPAGE_FETCH_TIMEOUT_MS = 4_500;

let liveResponseCache:
  | {
      expiresAt: number;
      priorityKey: string;
      body: {
        matches: LiveMatch[];
        count: number;
        lastUpdated: string;
        sources: { scores365: number; sofascore: number; apiFootball: number };
        sourceStatus: Record<string,string>;
        finishedAddedTime: FinishedAddedTime[];
      };
    }
  | undefined;

function normalizeText(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function formatScores365Competition(game: Scores365Game) {
  const baseName = game.competitionDisplayName ?? game.competition?.name ?? 'Competicao';
  const homeCountry = game.homeCompetitor?.countryId
    ? SCORES365_COUNTRIES[game.homeCompetitor.countryId]
    : undefined;
  const awayCountry = game.awayCompetitor?.countryId
    ? SCORES365_COUNTRIES[game.awayCompetitor.countryId]
    : undefined;
  const sharedCountry = homeCountry && homeCountry === awayCountry ? homeCountry : undefined;

  if (!sharedCountry) return baseName;
  if (normalizeText(baseName).includes(normalizeText(sharedCountry))) return baseName;
  if (baseName.includes('(')) return baseName;

  return `${baseName} (${sharedCountry})`;
}

function matchKey(match: Pick<LiveMatch, 'homeTeam' | 'awayTeam'>) {
  const clean = (value: string) =>
    normalizeText(value)
      .replace(/\b(fc|cf|sc|ac|ec|club|clube|futebol|sport|sporting|real|atletico)\b/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  return `${clean(match.homeTeam.name)}-${clean(match.awayTeam.name)}`;
}

function mergeMatch(base: LiveMatch, incoming: LiveMatch): LiveMatch {
  const stats = base.corners || base.liveStats?.length ? base : incoming;
  return {
    ...base,
    competition: base.competition ?? incoming.competition,
    competitionId: base.competitionId || incoming.competitionId,
    competitionIdMatchesSource: Boolean(base.competitionId && base.competitionIdMatchesSource !== false),
    corners: stats.corners,
    liveStats: stats.liveStats,
    statsSource: stats.statsSource,
    statsObservedAt: stats.statsObservedAt,
    stoppage: base.stoppage ?? incoming.stoppage,
    periodStoppage: mergePeriodStoppage(base.periodStoppage, incoming.periodStoppage),
    stoppageSignals: fillMissingStoppageHalves(base.stoppageSignals, incoming.stoppageSignals),
    addedTime: reconcileAddedTime(base.addedTime, incoming.addedTime),
    stoppageCoverage: base.stoppageCoverage ?? incoming.stoppageCoverage,
    sourceIds: {
      ...base.sourceIds,
      ...incoming.sourceIds,
    },
  };
}

function toRoundedMinutes(ms: number) {
  return Math.round((ms / 60_000) * 10) / 10;
}

function emptyPeriodSummary(): PeriodStoppageSummary {
  return {
    totalStoppedMs: null,
    totalStoppedMinutes: null,
    predictedAddedMs: null,
    predictedAddedMinutes: null,
    actualAddedMinutes: null,
    incidents: [],
  };
}

function emptyPeriodStoppage(): PeriodStoppageInfo {
  return {
    firstHalf: emptyPeriodSummary(),
    secondHalf: emptyPeriodSummary(),
  };
}

function inferPeriodFromMinute(minute?: number | string | null, statusText?: string): PeriodKey | null {
  const combined = normalizeText(`${minute ?? ''} ${statusText ?? ''}`);
  if (/\b(2h|2nd|second|segundo)\b/.test(combined)) return 'secondHalf';
  if (/\b(1h|1st|first|primeiro|ht|intervalo)\b/.test(combined)) return 'firstHalf';

  const numeric =
    typeof minute === 'number'
      ? minute
      : typeof minute === 'string'
        ? Number(minute.match(/\d{1,3}/)?.[0])
        : NaN;

  if (!Number.isFinite(numeric)) return null;
  return numeric > 45 ? 'secondHalf' : 'firstHalf';
}

function periodFromRawPeriod(period?: string, timeline?: string): PeriodKey | null {
  const rawPeriod = normalizeText(period ?? '');
  const rawTimeline = normalizeText(timeline ?? '');

  if (
    rawPeriod === '2' ||
    /\b(2h|2nd|second|segundo|2ndhalf|secondhalf|2nd_half)\b/.test(rawPeriod) ||
    /\b(2h|2nd|second|segundo|2ndhalf|secondhalf|2nd_half)\b/.test(rawTimeline)
  ) {
    return 'secondHalf';
  }
  if (
    rawPeriod === '1' ||
    /\b(1h|1st|first|primeiro|1sthalf|firsthalf|1st_half|ht|intervalo)\b/.test(rawPeriod) ||
    /\b(1h|1st|first|primeiro|1sthalf|firsthalf|1st_half|ht|intervalo)\b/.test(rawTimeline)
  ) {
    return 'firstHalf';
  }

  const timelineMinute = timeline?.match(/(\d{1,3})(?:\s*\+\s*\d{1,2})?/);
  if (!timelineMinute) return null;
  const baseMinute = Number(timelineMinute[1]);
  if (!Number.isFinite(baseMinute)) return null;
  return baseMinute > 45 ? 'secondHalf' : 'firstHalf';
}

function clonePeriodStoppage(periods: PeriodStoppageInfo): PeriodStoppageInfo {
  return {
    firstHalf: { ...periods.firstHalf, incidents: [...periods.firstHalf.incidents] },
    secondHalf: { ...periods.secondHalf, incidents: [...periods.secondHalf.incidents] },
  };
}

function periodStoppageHasData(summary: PeriodStoppageSummary) {
  return (
    (summary.totalStoppedMs ?? 0) > 0 ||
    (summary.predictedAddedMinutes ?? 0) > 0 ||
    (summary.actualAddedMinutes ?? 0) > 0 ||
    summary.incidents.length > 0
  );
}

function mergePeriodStoppage(
  base?: PeriodStoppageInfo,
  incoming?: PeriodStoppageInfo
): PeriodStoppageInfo | undefined {
  if (!base) return incoming ? clonePeriodStoppage(incoming) : undefined;
  if (!incoming) return clonePeriodStoppage(base);

  const merged = clonePeriodStoppage(base);
  (['firstHalf', 'secondHalf'] as const).forEach((period) => {
    const baseSummary = merged[period];
    const incomingSummary = incoming[period];
    if (!periodStoppageHasData(baseSummary) && periodStoppageHasData(incomingSummary)) {
      merged[period] = { ...incomingSummary, incidents: [...incomingSummary.incidents] };
      return;
    }

    if (baseSummary.actualAddedMinutes === null && incomingSummary.actualAddedMinutes !== null) {
      baseSummary.actualAddedMinutes = incomingSummary.actualAddedMinutes;
    }
    if (baseSummary.totalStoppedMs === null && incomingSummary.totalStoppedMs !== null) {
      baseSummary.totalStoppedMs = incomingSummary.totalStoppedMs;
      baseSummary.totalStoppedMinutes = incomingSummary.totalStoppedMinutes;
      baseSummary.predictedAddedMs = incomingSummary.predictedAddedMs;
      baseSummary.predictedAddedMinutes = incomingSummary.predictedAddedMinutes;
    }
    if (incomingSummary.source && !baseSummary.source) baseSummary.source = incomingSummary.source;
    if (incomingSummary.kind && !baseSummary.kind) baseSummary.kind = incomingSummary.kind;
    if (incomingSummary.incidents.length > baseSummary.incidents.length) {
      baseSummary.incidents = [...incomingSummary.incidents];
    }
  });

  return merged;
}

function stoppageInfoFromPeriods(
  periods: PeriodStoppageInfo,
  source: StoppageInfo['source'],
  kind: StoppageInfo['kind']
): StoppageInfo | undefined {
  const summaries = [periods.firstHalf, periods.secondHalf];
  if (!summaries.some(periodStoppageHasData)) return undefined;

  const totalStoppedMs = summaries.reduce((sum, summary) => sum + (summary.totalStoppedMs ?? 0), 0);
  const predictedAddedMs = summaries.reduce((sum, summary) => sum + (summary.predictedAddedMs ?? 0), 0);
  const incidents = summaries.flatMap((summary) => summary.incidents);
  const hasPredictedAdded = predictedAddedMs > 0;

  return {
    totalStoppedMs,
    totalStoppedMinutes: totalStoppedMs > 0 ? toRoundedMinutes(totalStoppedMs) : 0,
    predictedAddedMs: hasPredictedAdded ? predictedAddedMs : null,
    predictedAddedMinutes: hasPredictedAdded ? toRoundedMinutes(predictedAddedMs) : null,
    source,
    kind,
    incidents,
    periods,
  };
}

function parseClockMs(value?: string) {
  if (!value) return null;
  const match = value.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;

  const first = Number(match[1]);
  const second = Number(match[2]);
  const third = match[3] ? Number(match[3]) : null;
  if (!Number.isFinite(first) || !Number.isFinite(second) || (third !== null && !Number.isFinite(third))) {
    return null;
  }

  const hours = third === null ? 0 : first;
  const minutes = third === null ? first : second;
  const seconds = third === null ? second : third;
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

function calculateStoppageFromActualPlayTime(
  actualPlayTime?: Scores365ActualPlayTime,
  period: PeriodKey | null = null
): StoppageInfo | undefined {
  const ballInPlayMs = parseClockMs(actualPlayTime?.actualTime?.name ?? actualPlayTime?.title);
  const totalElapsedMs = parseClockMs(actualPlayTime?.totalTime?.name);
  if (ballInPlayMs === null || totalElapsedMs === null) return undefined;

  const totalStoppedMs = totalElapsedMs - ballInPlayMs;
  if (totalStoppedMs < STOPPAGE_MIN_DURATION_MS) return undefined;

  const targetPeriod = period ?? (totalElapsedMs > 45 * 60_000 ? 'secondHalf' : 'firstHalf');
  // This provider clock can be cumulative after halftime; don't assign it to the second half.
  if (targetPeriod === 'secondHalf') {
    return undefined;
  }

  const periods = emptyPeriodStoppage();
  periods[targetPeriod] = {
    totalStoppedMs,
    totalStoppedMinutes: toRoundedMinutes(totalStoppedMs),
    predictedAddedMs: null,
    predictedAddedMinutes: null,
    actualAddedMinutes: null,
    source: '365scores-actual-play-time',
    kind: 'calculated-stoppage',
    incidents: [],
  };

  return stoppageInfoFromPeriods(periods, '365scores-actual-play-time', 'calculated-stoppage');
}

function parseAddedTimeMinutes(_value?: string | number | null): number | null {
  // Provider clock text is elapsed stoppage time, not a verified referee announcement.
  return null;
}

function calculateAnnouncedAddedTime(
  addedMinutes: number | null,
  source: StoppageInfo['source'],
  _reason: string,
  timeline?: string,
  period: PeriodKey | null = null
): StoppageInfo | undefined {
  if (!addedMinutes || addedMinutes <= 0) return undefined;
  const targetPeriod = period ?? periodFromRawPeriod(undefined, timeline);
  if (!targetPeriod) return undefined;

  const periods = emptyPeriodStoppage();
  periods[targetPeriod] = {
    totalStoppedMs: null,
    totalStoppedMinutes: null,
    predictedAddedMs: null,
    predictedAddedMinutes: null,
    actualAddedMinutes: addedMinutes,
    source,
    kind: 'announced-added-time',
    incidents: [],
  };

  return stoppageInfoFromPeriods(periods, source, 'announced-added-time');
}

function statDisplayValue(value: Scores365Statistic['value']) {
  if (value === undefined || value === null || value === '') return '-';
  return String(value);
}

function parseStatNumber(value: string) {
  const numeric = Number(value.replace('%', '').replace(',', '.').trim());
  return Number.isFinite(numeric) ? numeric : null;
}

function statKey(stat: Scores365Statistic) {
  return `${stat.id ?? 'stat'}:${normalizeText(stat.name ?? '')}`;
}

function extractRowsForMatch(stats: Scores365Statistic[], match: LiveMatch): LiveStatRow[] {
  const rows = new Map<string, LiveStatRow>();
  const homeId = match.homeTeam.id;
  const awayId = match.awayTeam.id;

  for (const stat of stats) {
    if (stat.competitorId !== homeId && stat.competitorId !== awayId) continue;

    const key = statKey(stat);
    const current =
      rows.get(key) ??
      ({
        key,
        label: stat.name ?? 'Estatistica',
        home: '-',
        away: '-',
        order: stat.order ?? 999,
        categoryOrder: stat.categoryOrder ?? 999,
        category: stat.categoryName,
        isMajor: stat.isMajor,
      } satisfies LiveStatRow);

    if (stat.competitorId === homeId) current.home = statDisplayValue(stat.value);
    if (stat.competitorId === awayId) current.away = statDisplayValue(stat.value);
    current.isMajor = current.isMajor || stat.isMajor;
    rows.set(key, current);
  }

  return [...rows.values()].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    if (a.categoryOrder !== b.categoryOrder) return a.categoryOrder - b.categoryOrder;
    return a.label.localeCompare(b.label, 'pt-BR');
  });
}

function extractCornersFromRows(rows: LiveStatRow[]) {
  const cornerRow = rows.find((row) => {
    const label = normalizeText(row.label);
    return label.includes('escanteio') || label.includes('corner');
  });

  if (!cornerRow) return undefined;

  const home = parseStatNumber(cornerRow.home);
  const away = parseStatNumber(cornerRow.away);
  if (home === null || away === null) return undefined;

  return { home, away, total: home + away };
}

function apiFootballStatValue(value: number | string | null) {
  if (value === undefined || value === null || value === '') return '-';
  return String(value);
}

function extractApiFootballRows(
  stats: ApiFootballTeamStatistics[],
  homeTeamId: number,
  awayTeamId: number
): LiveStatRow[] {
  const rows = new Map<string, LiveStatRow>();

  for (const teamStats of stats) {
    const side = teamStats.team.id === homeTeamId ? 'home' : teamStats.team.id === awayTeamId ? 'away' : null;
    if (!side) continue;

    teamStats.statistics.forEach((stat, index) => {
      const key = normalizeText(stat.type);
      const current =
        rows.get(key) ??
        ({
          key,
          label: stat.type,
          home: '-',
          away: '-',
          order: index,
          categoryOrder: 0,
          category: 'API-Football',
          isMajor: ['corner kicks', 'shots on goal', 'ball possession', 'yellow cards', 'red cards'].includes(key),
        } satisfies LiveStatRow);

      current[side] = apiFootballStatValue(stat.value);
      rows.set(key, current);
    });
  }

  return [...rows.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label, 'pt-BR'));
}

async function fetchApiFootballStats(match: LiveMatch): Promise<Pick<LiveMatch, 'corners' | 'liveStats' | 'statsSource'> | null> {
  const response = await apiFootballGet<ApiFootballTeamStatistics[]>('/fixtures/statistics', {
    params: { fixture: match.sourceIds?.apiFootball ?? match.id },
    cache: 'no-store',
    timeoutMs: 4_000,
  });

  const stats = response?.response ?? [];
  if (stats.length === 0) return null;

  const liveStats = extractApiFootballRows(stats, match.homeTeam.id, match.awayTeam.id);
  if (liveStats.length === 0) return null;

  return {
    corners: extractCornersFromRows(liveStats) ?? match.corners,
    liveStats,
    statsSource: 'api-football',
  };
}

async function enrichWithApiFootballStats(matches: LiveMatch[]): Promise<LiveMatch[]> {
  const enrichedMatches = [...matches];
  const candidates = enrichedMatches
    .map((match, index) => ({ match, index }))
    .filter(({ match }) => Boolean(match.sourceIds?.apiFootball))
    .slice(0, MAX_API_FOOTBALL_STATS_ENRICHMENT);

  await Promise.all(
    candidates.map(async ({ match, index }) => {
      const stats = await fetchApiFootballStats(match);
      if (!stats) return;
      enrichedMatches[index] = {
        ...match,
        corners: stats.corners,
        liveStats: stats.liveStats,
        statsSource: stats.statsSource,
        statsObservedAt: new Date().toISOString(),
      };
    })
  );

  return enrichedMatches;
}

async function enrichWith365Stats(matches: LiveMatch[], priorityIds: number[]): Promise<LiveMatch[]> {
  const collected = await collectScores365Stats(matches, {
    ...SCORES365_HEADERS,
    Referer: 'https://www.365scores.com/pt-br',
    Origin: 'https://www.365scores.com',
  }, priorityIds);
  return matches.map(match => {
    const result = collected.get(match.sourceIds?.scores365 ?? match.id);
    if (!result) return match;
    const liveStats = extractRowsForMatch(result.statistics, match);
    if (!liveStats.length) return match;
    return { ...match, corners: extractCornersFromRows(liveStats), liveStats,
      statsSource: '365scores', statsObservedAt: result.observedAt };
  });
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs = STOPPAGE_FETCH_TIMEOUT_MS
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchStoppageInfo(match: LiveMatch, currentPeriod: PeriodKey | null): Promise<{
  stoppage?: StoppageInfo;
  signals?: StoppageSignals;
  addedTime?: AddedTime;
} | undefined> {
  const gameId = match.id;
  try {
    const detailRes = await fetchWithTimeout(
      `https://webws.365scores.com/web/game/?appTypeId=5&langId=31&gameId=${gameId}`,
      { headers: SCORES365_HEADERS, cache: 'no-store' }
    );

    if (!detailRes.ok) return undefined;

    const detail = (await detailRes.json()) as {
      game?: {
        actualPlayTime?: Scores365ActualPlayTime;
        playByPlay?: { feedURL?: string };
        events?: unknown;
      };
    };
    if (!detail.game) return undefined;

    const aggregate = calculateStoppageFromActualPlayTime(detail.game.actualPlayTime, currentPeriod);
    let messages: PlayByPlayMessage[] = [];
    const feedURL = detail.game.playByPlay?.feedURL;
    if (feedURL) {
      try {
        const playByPlayRes = await fetchWithTimeout(feedURL, { headers: SCORES365_HEADERS, cache: 'no-store' });
        if (playByPlayRes.ok) {
          const playByPlay = (await playByPlayRes.json()) as { Messages?: PlayByPlayMessage[] };
          if (Array.isArray(playByPlay.Messages)) messages = playByPlay.Messages;
        }
      } catch (err) {
        console.warn('[live/365scores/stoppage-feed] error:', gameId, err);
      }
    }

    const teams = new Map([[match.homeTeam.id, match.homeTeam.name], [match.awayTeam.id, match.awayTeam.name]]);
    return { stoppage: aggregate, signals: collectScores365Events(detail.game.events, messages, teams), addedTime: scores365AddedTime(messages) };
  } catch (err) {
    console.warn('[live/365scores/stoppage] error:', gameId, err);
    return undefined;
  }
}

function stoppageDetailPriority(match: LiveMatch): number {
  const baseMinute = typeof match.minute === 'number' ? match.minute
    : Number(match.minute.match(/^\s*(\d{1,3})(?!\d)/)?.[1] ?? NaN);
  if (!Number.isFinite(baseMinute) || baseMinute < 0 || baseMinute > 100) return 0;
  const period = inferPeriodFromMinute(match.minute, match.statusText);
  if (/\b(intervalo|half.?time|ht)\b/.test(normalizeText(match.statusText))) return 85;
  if (!period) return 0;
  const regulationEnd = period === 'firstHalf' ? 45 : 90;
  const distance = Math.max(0, regulationEnd - baseMinute);
  // Consult the games with the most useful prediction window first, before the whistle.
  // Prioritize known dismissals within that window, but keep the same call budget.
  const red = match.liveStats?.find(row => [row.key, row.label].some(value =>
    /^(red cards?|cartao vermelho|cartoes vermelhos)$/.test(normalizeText(value ?? ''))));
  const dismissal = Number(red?.home) > 0 || Number(red?.away) > 0;
  if (distance <= 10) return 100 - distance + (dismissal ? 15 : 0);
  return dismissal ? 20 : 0;
}

async function enrichWithStoppage(matches: LiveMatch[], priorityIds: number[], cap=MAX_STOPPAGE_ENRICHMENT): Promise<LiveMatch[]> {
  const priority = new Set(priorityIds);
  const selected = new Set([...matches].sort((a, b) =>
    Number(priority.has(b.id)) - Number(priority.has(a.id)) ||
    stoppageDetailPriority(b) - stoppageDetailPriority(a)
  ).slice(0, cap).map(match => match.id));
  return Promise.all(matches.map(async (match) => {
    if (!selected.has(match.id)) {
      return { ...match, stoppageCoverage: 'detail-not-requested' };
    }
    const currentPeriod = inferPeriodFromMinute(match.minute, match.statusText);
    const detail = await fetchStoppageInfo(match, currentPeriod);
    return {
      ...match,
      stoppage: detail?.stoppage ?? match.stoppage,
      periodStoppage: mergePeriodStoppage(detail?.stoppage?.periods, match.periodStoppage),
      stoppageSignals: detail?.signals,
      addedTime: detail?.addedTime,
      stoppageCoverage: detail ? 'detail-received' : 'detail-unavailable',
    };
  }));
}

async function fetchFrom365Scores(priorityIds: number[], finalIds:number[]): Promise<{matches:LiveMatch[];finishedAddedTime:FinishedAddedTime[]}> {
  try {
    const res = await fetch('https://webws.365scores.com/web/games/?appTypeId=5&langId=31&statuses=2', {
      headers: SCORES365_HEADERS,
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) throw new Error(`365Scores ${res.status}`);

    const data = (await res.json()) as {
      games?: Scores365Game[];
    };

    if(!Array.isArray(data.games))throw new Error('Resposta 365Scores inválida');
    const liveMatches = (data.games ?? [])
      .filter((game) => {
        const isFootball = game.sportId === 1 || game.homeCompetitor?.sportId === 1;
        return isFootball && game.statusGroup === 3 && game.homeCompetitor && game.awayCompetitor;
      })
      .map((game) => {
        const displayMinute = game.gameTimeDisplay ??
          (typeof game.preciseGameTime === 'string' ? game.preciseGameTime : undefined);
        const currentPeriod = inferPeriodFromMinute(game.gameTime ?? displayMinute, game.statusText);
        const addedTimeMinutes = parseAddedTimeMinutes(displayMinute);
        const calculatedStoppage = calculateStoppageFromActualPlayTime(game.actualPlayTime, currentPeriod);
        const announcedAddedTime = calculateAnnouncedAddedTime(
          addedTimeMinutes,
          '365scores-announced-added-time',
          'Acréscimo sinalizado no relógio da 365Scores.',
          displayMinute,
          currentPeriod
        );
        const stoppage = calculatedStoppage ?? announcedAddedTime;

        return {
          id: game.id,
          observedAt: new Date().toISOString(),
          kickoffAt:game.startTime,
          minute:
            displayMinute
              ? displayMinute
              : typeof game.gameTime === 'number' && game.gameTime >= 0
                ? game.gameTime
                : game.statusText || 'AO VIVO',
          statusText: game.statusText || 'Ao vivo',
          homeTeam: {
            id: game.homeCompetitor?.id ?? 0,
            name: game.homeCompetitor?.name ?? 'Mandante',
            score: Math.max(0, game.homeCompetitor?.score ?? 0),
          },
          awayTeam: {
            id: game.awayCompetitor?.id ?? 0,
            name: game.awayCompetitor?.name ?? 'Visitante',
            score: Math.max(0, game.awayCompetitor?.score ?? 0),
          },
          competition: formatScores365Competition(game),
          competitionId: game.competitionId ?? 0,
          source: '365scores',
          sourceIds: { scores365: game.id },
          stoppage,
          periodStoppage: stoppage?.periods,
        };
      });

    const requestedFinal = new Set(finalIds);
    // Follow the final whistle for at most two previously tracked matches, within the same detail budget.
    const completed = data.games.filter(g=>requestedFinal.has(g.id) && g.statusGroup===4 && g.statusId===3
      && g.sportId===1 && g.competitionId && g.homeCompetitor && g.awayCompetitor).slice(0,2);
    const [matches, finals] = await Promise.all([
      enrichWith365Stats(liveMatches, priorityIds).then(withStats=>enrichWithStoppage(withStats, priorityIds, MAX_STOPPAGE_ENRICHMENT-completed.length)),
      Promise.all(completed.map(async g=>{
        const detail = await fetchStoppageInfo({id:g.id,minute:90,statusText:'Fim',competitionId:g.competitionId!,
          homeTeam:{id:g.homeCompetitor!.id ?? 0,name:g.homeCompetitor!.name ?? 'Mandante',score:0},
          awayTeam:{id:g.awayCompetitor!.id ?? 0,name:g.awayCompetitor!.name ?? 'Visitante',score:0}}, 'secondHalf');
        if (!detail?.addedTime?.secondHalf?.played && !detail?.addedTime?.secondHalf?.announced) return undefined;
        return {id:g.id,source:'365scores',competitionId:g.competitionId!,minute:90,addedTime:detail.addedTime} satisfies FinishedAddedTime;
      })),
    ]);
    return {matches,finishedAddedTime:finals.filter((value):value is FinishedAddedTime=>!!value)};
  } catch (err) {
    throw err;
  }
}

// ── Sofascore live (primary) ──────────────────────────────────────────────────

async function fetchFromSofascore(): Promise<LiveMatch[]> {
  try {
    const res = await fetch('https://api.sofascore.com/api/v1/sport/football/events/live', {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
        Referer: 'https://www.sofascore.com/',
        Origin: 'https://www.sofascore.com',
        'Cache-Control': 'no-cache',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      throw new Error(`Sofascore ${res.status}`);
    }

    const data = (await res.json()) as {
      events?: Array<{
        id: number;
        startTimestamp: number;
        tournament?: {
          name: string;
          uniqueTournament?: { id?: number; name: string };
        };
        homeTeam: { id: number; name: string };
        awayTeam: { id: number; name: string };
        homeScore?: { current?: number; display?: number };
        awayScore?: { current?: number; display?: number };
        status?: { description?: string; type?: string; period?: string };
        time?: { currentPeriodStartTimestamp?: number; played?: number; extra?: number };
      }>;
    };

    if(!Array.isArray(data.events))throw new Error('Resposta Sofascore inválida');
    const events = data.events;
    console.log('[live/sofascore] events:', events.length);

    return events.map((ev) => {
      const periodStatus = `${ev.status?.period ?? ''} ${ev.status?.description ?? ''}`.trim();
      const currentHalf = matchHalf(periodStatus, undefined);
      let minute: number | string = ev.status?.description ?? 'AO VIVO';
      if (/\b(ht|half.?time|intervalo)\b/i.test(periodStatus)) minute = 45;
      else if (ev.time?.currentPeriodStartTimestamp && currentHalf) {
        const elapsed = Math.max(0, Math.floor((Date.now() / 1000 - ev.time.currentPeriodStartTimestamp) / 60));
        minute = currentHalf === 'firstHalf' ? Math.min(45, elapsed) : Math.min(90, 45 + elapsed);
      }
      const addedTime = sofaAddedTime(ev.time, periodStatus, minute);

      return {
        id: ev.id,
        observedAt: new Date().toISOString(),
        kickoffAt:new Date(ev.startTimestamp*1000).toISOString(),
        minute,
        statusText: ev.status?.description ?? 'Ao vivo',
        homeTeam: {
          id: ev.homeTeam.id,
          name: ev.homeTeam.name,
          score: ev.homeScore?.current ?? ev.homeScore?.display ?? 0,
        },
        awayTeam: {
          id: ev.awayTeam.id,
          name: ev.awayTeam.name,
          score: ev.awayScore?.current ?? ev.awayScore?.display ?? 0,
        },
        competition: ev.tournament?.uniqueTournament?.name ?? ev.tournament?.name ?? 'Competição',
        competitionId: ev.tournament?.uniqueTournament?.id ?? 0,
        source: 'sofascore',
        sourceIds: { sofascore: ev.id },
        addedTime,
      };
    });
  } catch (err) {
    throw err;
  }
}

// ── API-Football live (for corner stats) ──────────────────────────────────────

async function fetchFromApiFootball(): Promise<LiveMatch[]> {
  try {
    const data = await apiFootballGet<ApiFootballLiveFixture[]>('/fixtures', {
      params: { live: 'all' },
      cache: 'no-store',
      timeoutMs: 8_000,
    });

    if(!Array.isArray(data?.response))throw new Error('API-Football indisponível ou resposta inválida');
    const matches = (data.response ?? []).map((item) => {
      const currentPeriod = periodFromRawPeriod(
        item.fixture.status.short ?? item.fixture.status.long,
        item.fixture.status.elapsed !== null && item.fixture.status.elapsed !== undefined
          ? `${item.fixture.status.elapsed}${item.fixture.status.extra ? `+${item.fixture.status.extra}` : ''}`
          : item.fixture.status.short ?? item.fixture.status.long
      );
      const announcedAddedTime = calculateAnnouncedAddedTime(
        null,
        'api-football-announced-added-time',
        'Acréscimo sinalizado pela API-Football.',
        item.fixture.status.short ?? item.fixture.status.long,
        currentPeriod
      );

      return {
        id: item.fixture.id,
        observedAt: new Date().toISOString(),
        kickoffAt:item.fixture.date,
        minute:
          item.fixture.status.extra && item.fixture.status.elapsed
            ? `${item.fixture.status.elapsed}+${item.fixture.status.extra}'`
            : item.fixture.status.elapsed ?? item.fixture.status.short ?? 'AO VIVO',
        statusText: item.fixture.status.long ?? 'Em andamento',
        homeTeam: {
          id: item.teams.home.id,
          name: item.teams.home.name,
          score: item.goals.home ?? 0,
        },
        awayTeam: {
          id: item.teams.away.id,
          name: item.teams.away.name,
          score: item.goals.away ?? 0,
        },
        competition: `${item.league.name} (${item.league.country})`,
        competitionId: item.league.id,
        source: 'api-football',
        sourceIds: { apiFootball: item.fixture.id },
        stoppageSignals: collectApiFootballEvents(item.events, new Map([[item.teams.home.id, item.teams.home.name], [item.teams.away.id, item.teams.away.name]])),
        stoppage: announcedAddedTime,
        periodStoppage: announcedAddedTime?.periods,
      };
    });

    return enrichWithApiFootballStats(matches);
  } catch (err) {
    throw err;
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

export async function GET(request: NextRequest) {
  const priorityIds = [...new Set((request.nextUrl.searchParams.get('priority') ?? '').split(',')
    .map(Number).filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 300);
  const finalIds = [...new Set((request.nextUrl.searchParams.get('stoppageFinal') ?? '').split(',')
    .map(Number).filter(id => Number.isSafeInteger(id) && id > 0))].slice(0,2);
  const priorityKey = priorityIds.join(',') + '|' + finalIds.join(',');
  try {
    if (liveResponseCache && liveResponseCache.expiresAt > Date.now() && liveResponseCache.priorityKey === priorityKey) {
      return NextResponse.json({
        ...liveResponseCache.body,
        cached: true,
      });
    }

    const [scores365Result, sofascoreResult, apiFootballResult] = await Promise.allSettled([
      fetchFrom365Scores(priorityIds, finalIds),
      fetchFromSofascore(),
      fetchFromApiFootball(),
    ]);

    const results=[scores365Result,sofascoreResult,apiFootballResult];
    if(results.every(r=>r.status==='rejected'))return NextResponse.json({matches:[],error:'Todas as fontes ao vivo estão indisponíveis',sourceStatus:{scores365:'unavailable',sofascore:'unavailable',apiFootball:'unavailable'}},{status:503});
    const scores365Matches = scores365Result.status === 'fulfilled' ? scores365Result.value.matches : [];
    const sfMatches = sofascoreResult.status === 'fulfilled' ? sofascoreResult.value : [];
    const afMatches = apiFootballResult.status === 'fulfilled' ? apiFootballResult.value : [];

    const allMatches: LiveMatch[] = [];


    const addOrMerge = (match: LiveMatch) => {
      const existingIndex=allMatches.findIndex(current=>sameFixture(current,match));
      if (existingIndex < 0) {
        allMatches.push(match);
      } else {
        allMatches[existingIndex] = mergeMatch(allMatches[existingIndex], match);
      }
    };

    for (const match of scores365Matches) addOrMerge(match);
    for (const match of sfMatches) addOrMerge(match);
    for (const match of afMatches) addOrMerge(match);

    const body = {
      sourceStatus:{scores365:scores365Result.status==='fulfilled'?'available':'unavailable',sofascore:sofascoreResult.status==='fulfilled'?'available':'unavailable',apiFootball:apiFootballResult.status==='fulfilled'?'available':'unavailable'},
      matches: allMatches,
      finishedAddedTime:scores365Result.status==='fulfilled' ? scores365Result.value.finishedAddedTime : [],
      count: allMatches.length,
      lastUpdated: new Date().toISOString(),
      sources: {
        scores365: scores365Matches.length,
        sofascore: sfMatches.length,
        apiFootball: afMatches.length,
      },
    };

    liveResponseCache = {
      expiresAt: Date.now() + LIVE_CACHE_TTL_MS,
      priorityKey,
      body,
    };

    return NextResponse.json(body);
  } catch (error) {
    console.error('[live] error:', error);
    return NextResponse.json(
      { matches: [], error: 'Failed to fetch live matches' },
      { status: 500 }
    );
  }
}
