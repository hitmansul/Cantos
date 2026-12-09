/** Announced minimum, elapsed time beyond regulation and prediction are different observations. */
export const halves = ['firstHalf', 'secondHalf'] as const;
export type Half = typeof halves[number];
type Source = 'Sofascore' | '365Scores';
export type Reading = { minutes: number; source: Source };
export type AddedTime = Partial<Record<Half, { announced?: Reading; played?: Reading }>>;
export type FinishedAddedTime = {
  id:number; source:'365scores'; competitionId:number; minute:number; addedTime:AddedTime;
};
export type ForecastTarget = 'announced' | 'played';
export type AddedTimeForecast = {
  half: Half;
  target: ForecastTarget;
  from: number;
  to: number;
  training: number;
  validated: number;
  withinRange: number;
};
export type Label = {
  event_key: string; competition_key: string; half: Half; target: ForecastTarget;
  minutes: number; observed_at: string;
};
const isMinutes = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 30;
const normalized = (v: unknown) => typeof v === 'string' ? v.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim() : '';

export function matchHalf(status: unknown, clock: unknown): Half | undefined {
  const value = normalized(status);
  if (/\b(extra time|prorrogacao|penalt|penalties|shootout|overtime|suspended|suspenso|cancel|abandon|finished|encerrado)\b/.test(value)) return;
  if (/\b(segundo|2nd|2h|second)\b/.test(value)) return 'secondHalf';
  if (/\b(primeiro|1st|1h|first|intervalo|half.?time|ht)\b/.test(value)) return 'firstHalf';
  const minute = String(clock).match(/^(\d{1,2})(?:\+\d{1,2})?['′]?$/);
  if (minute) return Number(minute[1]) > 45 ? 'secondHalf' : 'firstHalf';
}

export function sofaAddedTime(time: unknown, status: unknown, clock: unknown): AddedTime {
  const result: AddedTime = {};
  if (!time || typeof time !== 'object') return result;
  const {injuryTime1, injuryTime2} = time as {injuryTime1?: unknown; injuryTime2?: unknown};
  const half = matchHalf(status, clock);
  const base = Number(String(clock).match(/^(\d{1,3})(?!\d)/)?.[1]);
  const endedFirst = half === 'secondHalf' || /\b(intervalo|half.?time|ht)\b/.test(normalized(status));
  if ((endedFirst || (half === 'firstHalf' && base >= 45)) && isMinutes(injuryTime1) && injuryTime1 > 0) {
    result.firstHalf = {announced:{minutes:injuryTime1,source:'Sofascore'}};
  }
  if (half === 'secondHalf' && base >= 90 && isMinutes(injuryTime2) && injuryTime2 > 0) {
    result.secondHalf = {announced:{minutes:injuryTime2,source:'Sofascore'}};
  }
  return result;
}

export function scores365AddedTime(messages: unknown): AddedTime {
  const result: AddedTime = {};
  const collect = new Map<string, Set<number>>();
  if (!Array.isArray(messages)) return result;
  const add = (half: Half, target: ForecastTarget, minutes: unknown) => {
    if (!isMinutes(minutes)) return;
    const key = half + ':' + target;
    const values = collect.get(key) ?? new Set();
    values.add(minutes); collect.set(key, values);
  };
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const half = m.Period === '1' ? 'firstHalf' : m.Period === '2' ? 'secondHalf' : undefined;
    if (!half || String(m.Timeline) !== (half === 'firstHalf' ? '45' : '90')) continue;
    const text = normalized(m.Comment);
    const announced = /\b(?:the fourth official|the referee) (?:has )?announced (?:a minimum of )?(\d{1,2}) minutes? of (?:added time|stoppage time|injury time)\b/.exec(text)
      ?? /\b(?:o arbitro|o quarto arbitro) (?:anunciou|indicou) (?:no minimo )?(\d{1,2}) minutos? de acrescimo/.exec(text);
    if (announced) add(half,'announced', Number(announced[1]));
    if (normalized(m.TypeName) === (half === 'firstHalf' ? 'end 1' : 'end 2')) {
      const played = /^\+(\d{1,2})['′]?$/.exec(String(m.TimeLineSecondaryText ?? '').trim());
      if (played) add(half,'played',Number(played[1]));
    }
  }
  for (const half of halves) for (const target of ['announced','played'] as const) {
    const values = collect.get(half+':'+target);
    if (values?.size === 1) result[half] = {...result[half], [target]: {minutes:[...values][0],source:'365Scores'}};
  }
  return result;
}

/** Within one collector cycle, inconsistent sources must not create a confirmed number. */
export function reconcileAddedTime(a?: AddedTime, b?: AddedTime): AddedTime {
  const out: AddedTime = {};
  for (const half of halves) for (const metric of ['announced','played'] as const) {
    const x = a?.[half]?.[metric], y = b?.[half]?.[metric];
    if (x && y && x.minutes !== y.minutes) continue;
    const value = x ?? y;
    if (value) out[half] = {...out[half],[metric]:value};
  }
  return out;
}

/** Match-history baseline, with a separate recent validation set. It never adds event weights. */
export function historicalRange(labels: Label[], half: Half): AddedTimeForecast | undefined {
  const fitSize = 20, checkSize = 10;
  const keys = new Set<string>();
  for (const target of ['announced','played'] as const) {
    keys.clear();
    const rows = labels.filter(row => {
      if (row.half !== half || row.target !== target || !isMinutes(row.minutes) || keys.has(row.event_key)) return false;
      keys.add(row.event_key);
      return true;
    }).slice(0,fitSize+checkSize); // Input in newest-first order.
    if (rows.length < fitSize+checkSize) continue;
    const checked = rows.slice(0,checkSize), fit = rows.slice(checkSize).map(r=>r.minutes).sort((a,b)=>a-b);
    const from = fit[Math.floor((fit.length-1)*.1)], to = fit[Math.ceil((fit.length-1)*.9)];
    const withinRange = checked.filter(r=>r.minutes>=from && r.minutes<=to).length;
    if (withinRange >= 8 && from < to && to-from <= 8) return {half,target,from,to,training:fit.length,validated:checked.length,withinRange};
  }
}
