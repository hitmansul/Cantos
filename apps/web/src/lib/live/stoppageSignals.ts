/** A structured match event can inform a rough estimate, but is not a measured interruption. */
export type StoppageHalf = 'firstHalf' | 'secondHalf';
export type StoppageSignal = {
  timeline: string;
  reason: string;
  category: 'substitution' | 'goal' | 'var' | 'dismissal' | 'medical';
};
type Event = {
  gameTime?: number;
  addedTime?: number;
  gameTimeDisplay?: string;
  eventType?: { id?: number; name?: string; subTypeName?: string };
};
export type StoppageSignals = Partial<Record<StoppageHalf, { events: StoppageSignal[]; estimatedMinutes: number }>>;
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
  if (/^(atendimento medico|medical stoppage|medical treatment)$/.test(name)) {
    return { category: 'medical', reason: 'Atendimento médico' };
  }
}

export function estimateFromMatchEvents(events: unknown): StoppageSignals {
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
    const key = `${minute}:${added}:${classified?.category}`;
    if (!classified || seen.has(key)) continue;
    seen.add(key);
    rows.push({ minute, added, half: minute <= 45 ? 'firstHalf' : 'secondHalf',
      signal: { ...classified, timeline: `${minute}${added ? `+${added}` : ''}′` } });
  }
  rows.sort((a, b) => a.minute - b.minute || a.added - b.added);
  // Uncalibrated model weights, not observed durations. Count only the largest weight
  // within each recorded minute, so multiple changes/the same incident don't inflate it.
  const weight: Record<StoppageSignal['category'], number> = {
    substitution: 1, goal: 1, dismissal: 1, var: 2, medical: 2,
  };
  for (const half of ['firstHalf', 'secondHalf'] as const) {
    const selected = rows.filter(row => row.half === half);
    if (!selected.length) continue;
    const buckets = new Map<string, number>();
    for (const { signal } of selected) buckets.set(signal.timeline, Math.max(buckets.get(signal.timeline) ?? 0, weight[signal.category]));
    result[half] = { events: selected.map(row => row.signal), estimatedMinutes: Math.ceil([...buckets.values()].reduce((sum, n) => sum+n, 0) / 2) };
  }
  return result;
}
