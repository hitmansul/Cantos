/** A match event establishes a reason and match minute, not duration or added time. */
export type StoppageHalf = 'firstHalf' | 'secondHalf';
export type StoppageSignal = {
  timeline: string;
  reason: string;
  category: 'substitution' | 'goal' | 'var' | 'dismissal' | 'medical' | 'hydration' | 'interruption';
  team?: string;
};
type Event = {
  gameTime?: number;
  competitorId?: number;
  addedTime?: number;
  gameTimeDisplay?: string;
  eventType?: { id?: number; name?: string; subTypeName?: string };
};
export type StoppageSignals = Partial<Record<StoppageHalf, { events: StoppageSignal[]; source?: 'API-Football' }>>;
const normalize = (s: unknown) => typeof s === 'string' ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim() : '';

function classify(event: Event): Omit<StoppageSignal, 'timeline'> | undefined {
  const name = normalize(event.eventType?.name ?? '');
  const subtype = normalize(event.eventType?.subTypeName ?? '');
  if (/^(var|var check|var review|revisao do var|checagem do var)$/.test(name) || subtype === 'var') {
    return { category: 'var', reason: /gol anulado|disallowed goal/.test(name) ? 'Gol anulado (VAR)' : 'Revisão do VAR' };
  }
  if (event.eventType?.id === 1000 || /^(substitution|substituicao|sustitucion)$/.test(name)) {
    return { category: 'substitution', reason: 'Substituição' };
  }
  if (/^(gol|goal|own goal|gol contra)$/.test(name)) return { category: 'goal', reason: 'Gol' };
  if (/^(cartao vermelho|red card|tarjeta roja|second yellow card|segundo cartao amarelo)$/.test(name)) {
    return { category: 'dismissal', reason: 'Expulsão' };
  }
  if (name === 'match interruption') return { category: 'interruption', reason: 'Jogo interrompido' };
  if (name === 'drinks break') return { category: 'hydration', reason: 'Pausa para hidratação' };
  if (/^(atendimento medico|medical stoppage|medical treatment)$/.test(name)) {
    return { category: 'medical', reason: 'Atendimento médico' };
  }
}

export function collectMatchEvents(events: unknown, teams: ReadonlyMap<number,string> = new Map()): StoppageSignals {
  const result: StoppageSignals = {};
  if (!Array.isArray(events)) return result;
  const seen = new Set<string>();
  const rows: Array<{ minute: number; added: number; half: StoppageHalf; signal: StoppageSignal }> = [];
  for (const event of events as Event[]) {
    if (!event || typeof event !== 'object') continue;
    const minute = event.gameTime;
    const added = event.addedTime ?? 0;
    // In the provider a first-half event at 45+2 is gameTime=45, addedTime=2.
    // Do not guess period or minute from free text, and do not fold extra time into the second half.
    if (typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0 || minute > 90 ||
        !Number.isInteger(added) || added < 0 || added > 30 || (added > 0 && minute !== 45 && minute !== 90)) continue;
    const classified = classify(event);
    const team = classified?.category === 'dismissal' && typeof event.competitorId === 'number' ? teams.get(event.competitorId) : undefined;
    const key = `${minute}:${added}:${classified?.category}:${team ?? ''}`;
    if (!classified || seen.has(key)) continue;
    seen.add(key);
    rows.push({ minute, added, half: minute <= 45 ? 'firstHalf' : 'secondHalf',
      signal: { ...classified, ...(team ? {team} : {}), timeline: `${minute}${added ? `+${added}` : ''}′` } });
  }
  rows.sort((a, b) => a.minute - b.minute || a.added - b.added);
  for (const half of ['firstHalf', 'secondHalf'] as const) {
    const selected = rows.filter(row => row.half === half);
    if (selected.length) result[half] = { events: selected.map(row => row.signal) };
  }
  return result;
}


/**
 * The 365Scores narrative reports delays using these English phrases even with pt-BR
 * requested. Its LastModified can be revised or out of order: use the event minute and
 * reason only; do not turn the time between messages into an observed duration.
 */
export function collectScores365Events(events: unknown, messages: unknown, teams: ReadonlyMap<number,string>): StoppageSignals {
  const rows: unknown[] = Array.isArray(events) ? [...events] : [];
  if (Array.isArray(messages)) for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const comment = normalize(message.Comment);
    const name = /^delay in match because of an injury(?:[ .]|$)/.test(comment) ? 'Medical stoppage'
      : /^delay in match for a drinks break(?:[ .]|$)/.test(comment) ? 'Drinks break'
      : /\b(?:atendimento medico|receiving treatment|down injured|medical staff|attention to the injured|writhing in pain)\b/.test(comment) ? 'Medical treatment'
      : /\b(?:var check|var review|revisao do var)\b/.test(comment) ? 'VAR'
      : /\b(?:play has been interrupted|play has been suspended|match is stopped|jogo foi interrompido)\b/.test(comment) ? 'Match interruption' : null;
    const extra = /^\+(\d{1,2})['′]?$/.exec(String(message.TimeLineSecondaryText ?? '').trim())?.[1];
    const clock = String(message.Timeline ?? '').trim().replace(/['′]$/, '');
    const timeline = /^(\d{1,2})(?:\+(\d{1,2}))?$/.exec(extra && /^\d{1,2}$/.test(clock) ? clock+'+'+extra : clock);
    if (!name || !timeline) continue;
    const minute = Number(timeline[1]);
    if (message.Period !== (minute <= 45 ? '1' : '2')) continue;
    rows.push({gameTime:minute,addedTime:Number(timeline[2] ?? 0),eventType:{name}});
  }
  return collectMatchEvents(rows, teams);
}

/** Reuse events embedded in the existing live fixtures response; no per-match requests. */
export function collectApiFootballEvents(events: unknown, teams: ReadonlyMap<number,string> = new Map()): StoppageSignals {
  if (!Array.isArray(events)) return {};
  const normalized = events.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const { type, detail, time, team } = entry as {type?: unknown; detail?: unknown; time?: {elapsed?: unknown; extra?: unknown}; team?: {id?: unknown}};
    const kind = normalize(type), description = normalize(detail);
    const name = kind === 'subst' ? 'Substitution'
      : kind === 'var' ? (/^(goal cancelled|goal disallowed)$/.test(description) ? 'Gol anulado' : 'VAR')
      : kind === 'goal' && /^(normal goal|own goal|penalty)$/.test(description) ? 'Goal'
      : kind === 'card' && /^(red card|second yellow card)$/.test(description) ? description : null;
    if (!name) return [];
    return [{competitorId:team?.id, gameTime: time?.elapsed, addedTime: time?.extra, eventType:{name, subTypeName: kind === 'var' ? 'VAR' : undefined}}];
  });
  const collected = collectMatchEvents(normalized, teams);
  for (const half of ['firstHalf', 'secondHalf'] as const) {
    const value = collected[half];
    if (value) value.source = 'API-Football';
  }
  return collected;
}

/** Fill a missing half without mixing providers or counting the same event twice. */
export function fillMissingStoppageHalves(primary?: StoppageSignals, fallback?: StoppageSignals): StoppageSignals | undefined {
  if (!primary) return fallback;
  if (!fallback) return primary;
  const result = {...primary};
  for (const half of ['firstHalf', 'secondHalf'] as const) {
    if (!result[half] && fallback[half]) result[half] = fallback[half];
  }
  return result;
}
