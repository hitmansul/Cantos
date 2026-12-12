"use client";
import { useEffect, useRef, useState } from 'react';
import { rankMatches, type AgentMatch } from '@/lib/live/agent';
import { matchHalf } from '@/lib/live/addedTime';

type Feed = { matches: AgentMatch[]; lastUpdated?: string; collectionConfirmed?: boolean; persistenceConfirmed?: boolean; databaseStatus?: 'available' | 'quota' | 'unavailable'; error?: string; sourceStatus?: Record<string, string> };
const quotaNotice = 'A cota do banco foi atingida. Previsões com histórico e sinais estão suspensos.';
const minutes = (value: number | null | undefined) => value == null || !Number.isFinite(value)
  ? 'Não informado' : `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} min`;
function displayAddedMinutes(value:number) { return `+${value} min`; }
function forecastText(forecast: NonNullable<AgentMatch['addedTimeForecast']>) {
  return `${displayAddedMinutes(forecast.from)} a ${displayAddedMinutes(forecast.to)}`;
}
function currentStoppageSummary(match:AgentMatch) {
  const half = matchHalf(match.statusText,match.minute);
  if (!half) return '';
  const official = match.addedTime?.[half]?.announced;
  if (official) return ` · ${displayAddedMinutes(official.minutes)} anunciados`;
  const forecast = match.addedTimeForecast;
  return forecast?.half===half ? ` · ${forecastText(forecast)} (faixa histórica de ${forecast.target==='announced' ? 'anúncios' : 'tempo jogado'})` : '';
}
const searchKey = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').trim();
const decisionLabel = { OPORTUNIDADE:'Sinal de escanteio', ACOMPANHAR:'Acompanhar', EVITAR:'Sem sinal', COLETANDO:'Coletando' } as const;
const decisionStyle = {
  OPORTUNIDADE:'bg-[#143d32] text-[#a7f3d0]',
  ACOMPANHAR:'bg-[#15384e] text-[#bae6fd]',
  EVITAR:'bg-[#303a4a] text-[#e2e8f0]',
  COLETANDO:'bg-[#303a4a] text-[#e2e8f0]',
} as const;
function radarAddedTime(match:AgentMatch, current:boolean) {
  const half=matchHalf(match.statusText,match.minute);
  if(!current) return {value:'—',label:'Leitura atrasada'};
  if(!half) return {value:'—',label:'Fora da janela'};
  const reading=match.addedTime?.[half];
  if(reading?.announced) return {value:displayAddedMinutes(reading.announced.minutes),label:'Anunciado'};
  const forecast=match.addedTimeForecast;
  if(forecast?.half===half) return {value:forecastText(forecast),label:forecast.target==='announced'?'Previsão da placa':'Faixa de tempo jogado'};
  return {value:'—',label:'Sem previsão'};
}
export function CornerAgent() {
  const [feed, setFeed] = useState<Feed>({ matches: [] });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('todos');
  const [competition, setCompetition] = useState('');
  const [selected, setSelected] = useState('');
  const [jump, setJump] = useState(0);
  const detail = useRef<HTMLElement>(null);
  const detailStoppage = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!jump) return;
    if (detailStoppage.current) detailStoppage.current.open = true;
    detail.current?.focus({preventScroll:true});
    detail.current?.scrollIntoView?.({block:'start'});
  },[jump]);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let active = true, busy = false;
    let controller: AbortController | undefined;
    async function load() {
      if (busy || document.hidden) return;
      busy = true; controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 50_000);
      try {
        const response = await fetch('/api/live/central?history=0', { cache: 'no-store', signal: controller.signal });
        const data = await response.json();
        if (data.databaseStatus === 'quota' && Array.isArray(data.matches)) {
          if (active) { setFeed(data); setError(quotaNotice); }
          return;
        }
        if (!response.ok || !Array.isArray(data.matches)) throw new Error('Coleta indisponível. Aguardando recuperação das fontes.');
        if (active) { setFeed(data); setError(data.error ? 'Coleta degradada. Sinais suspensos.' : ''); }
      } catch { if (active) setError('Não foi possível atualizar. Sinais suspensos até uma nova coleta.'); }
      finally { clearTimeout(timeout); busy = false; if (active) { setLoading(false); setNow(Date.now()); } }
    }
    refresh.current = () => { void load(); };
    void load();
    const polling = setInterval(() => void load(), 30_000);
    const clock = setInterval(() => setNow(Date.now()), 5_000);
    const visible = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; controller?.abort(); clearInterval(polling); clearInterval(clock); document.removeEventListener('visibilitychange', visible); };
  }, []);
  const age = now - Date.parse(feed.lastUpdated ?? '');
  const healthy = !error && feed.collectionConfirmed === true && feed.persistenceConfirmed === true && age >= 0 && age < 90_000;
  const ranked = rankMatches(feed.matches, healthy, now);
  const competitions = [...new Set(ranked.flatMap(({match})=>match.competition ? [match.competition] : []))]
    .sort((a,b)=>a.localeCompare(b,'pt-BR'));
  const rows = ranked.filter(({ match, agent }) =>
    searchKey(`${match.homeTeam.name} ${match.awayTeam.name} ${match.competition ?? ''}`).includes(searchKey(query)) &&
    (!competition || competition===match.competition) &&
    (filter==='todos' || (filter==='expulsoes' && agent.hasRedCard) ||
      (filter==='oportunidades' && agent.decision==='OPORTUNIDADE') ||
      (filter==='previsoes' && ['Previsão da placa','Faixa de tempo jogado'].includes(radarAddedTime(match,agent.current).label))));
  const stats = ranked.filter(row => row.agent.score !== null).length;
  const alerts = ranked.filter(row => row.agent.hasRedCard).length;
  const forecasts = ranked.filter(({match,agent})=>['Previsão da placa','Faixa de tempo jogado'].includes(radarAddedTime(match,agent.current).label)).length;
  const details = rows.find(({agent})=>agent.key===selected) ?? rows[0];
  return <main className="mx-auto max-w-6xl space-y-4 sm:space-y-6 p-4 sm:p-6">
    <header className="rounded-2xl border bg-card p-4 sm:p-5">
      <p className="text-sm font-semibold text-primary">IA Cantos · Agente de escanteios</p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Radar ao vivo</h1>
      <p className="mt-2 text-sm text-muted-foreground">Veja onde o jogo está esquentando e acompanhe escanteios, expulsões e acréscimos numa só tela.</p>
      <div className="mt-4 flex flex-wrap items-center gap-3 text-sm" role="status">
        <strong>{loading ? 'Conectando…' : healthy ? 'Monitoramento atualizado' : 'Aguardando dados confiáveis'}</strong>
        <span>{feed.matches.length} jogos · {stats} avaliados · {alerts} com expulsão · {forecasts} com previsão</span>
        <button className="rounded-lg border px-3 py-2" onClick={() => refresh.current()}>Atualizar</button>
      </div>
      {feed.lastUpdated && <p className="mt-2 text-xs text-muted-foreground">Última coleta: {new Date(feed.lastUpdated).toLocaleTimeString('pt-BR')}</p>}
      {error && <p className="mt-3 text-sm text-amber-500" role="alert">{error}</p>}
      <p className="mt-3 text-xs text-muted-foreground">A força do sinal não é uma probabilidade. Dados ausentes ou atrasados não são exibidos como zero.</p>
    </header>
    <section aria-label="Filtros" className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-3">
      <input aria-label="Buscar jogo ou campeonato" className="col-span-2 min-w-0 rounded-lg border bg-background p-3 sm:col-span-1" placeholder="Buscar time ou campeonato" value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label="Campeonato" className="min-w-0 rounded-lg border bg-background p-2 text-sm sm:p-3 sm:text-base" value={competition} onChange={e=>setCompetition(e.target.value)}><option value="">Todos os campeonatos</option>{competition&&!competitions.includes(competition)&&<option value={competition}>{competition}</option>}{competitions.map(name=><option key={name} value={name}>{name}</option>)}</select>
      <select aria-label="Filtrar sinais" className="min-w-0 rounded-lg border bg-background p-2 text-sm sm:p-3 sm:text-base" value={filter} onChange={e => setFilter(e.target.value)}><option value="todos">Todos os jogos</option><option value="oportunidades">Sinais de escanteios</option><option value="expulsoes">Com expulsão</option><option value="previsoes">Com previsão</option></select>
    </section>
    {!loading && rows.length === 0 && <p className="rounded-xl border p-6">{healthy ? 'Nenhum jogo disponível para este filtro.' : 'Sem jogos confirmados nesta coleta. Isso não confirma ausência de partidas ao vivo.'}</p>}
    {rows.length>0 && <section aria-label="Lista do radar" className="overflow-hidden rounded-2xl border bg-card">
      <div aria-hidden="true" className="hidden grid-cols-[minmax(0,2fr)_4rem_6rem_10rem_minmax(9rem,1fr)] gap-3 border-b bg-muted/40 px-4 py-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground md:grid">
        <span>Partida</span><span>Minuto</span><span>Escanteios</span><span>Sinal</span><span>Acréscimos</span>
      </div>
      <ul className="divide-y">
        {rows.map(({match,agent})=>{
          const added=radarAddedTime(match,agent.current);
          const active=details?.agent.key===agent.key;
          return <li key={agent.key}>
            <button type="button" aria-label={`Detalhes: ${match.homeTeam.name} × ${match.awayTeam.name}`}
              aria-controls="radar-game-detail" aria-expanded={active} onClick={()=>{setSelected(agent.key);setJump(n=>n+1);}}
              className={`grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-primary md:grid-cols-[minmax(0,2fr)_4rem_6rem_10rem_minmax(9rem,1fr)] ${active?'bg-primary/5':''}`}>
              <span className="min-w-0"><span className="block truncate text-xs text-muted-foreground">{match.competition ?? 'Competição não informada'}</span>
                <span className="block break-words font-semibold">{match.homeTeam.name} <span className="whitespace-nowrap tabular-nums">{match.homeTeam.score}–{match.awayTeam.score}</span> {match.awayTeam.name}</span>
              </span>
              <span className="justify-self-end text-sm font-semibold tabular-nums md:justify-self-start">{String(match.minute)}′{!agent.current&&<span className="sr-only">, leitura atrasada</span>}</span>
              <span className="row-start-2 text-xs tabular-nums md:row-auto md:text-sm"><span className="md:sr-only">Escanteios: </span>{agent.statisticsCurrent ? match.corners?.total ?? '—' : '—'}</span>
              <span className="row-start-2 justify-self-end text-xs md:row-auto md:justify-self-start"><span className={`rounded px-2 py-1 font-medium ${decisionStyle[agent.decision]}`}>{decisionLabel[agent.decision]}{agent.score!==null ? ` · ${agent.score}/100`:''}</span>{agent.hasRedCard&&<span className="mt-1 block w-fit rounded bg-[#631f2d] px-2 py-0.5 font-semibold text-[#ffe4e6]">Expulsão</span>}</span>
              <span className="col-span-2 row-start-3 flex flex-wrap items-baseline gap-x-2 md:col-span-1 md:row-auto md:block"><span className="text-sm font-semibold tabular-nums">{added.value}</span><span className="text-xs text-muted-foreground md:block">{added.label}</span></span>
            </button>
          </li>;
        })}
      </ul>
    </section>}
    <section aria-label="Detalhes da partida selecionada">
      {(details?[details]:[]).map(({ match, agent }) => <article key={agent.key} id="radar-game-detail" ref={detail} tabIndex={-1} className="scroll-mt-20 rounded-2xl border bg-card p-5">
        <p className="text-xs text-muted-foreground">{match.competition ?? 'Competição não informada'} · {String(match.minute)}′</p>
        <h2 className="mt-2 text-lg font-bold">{match.homeTeam.name} × {match.awayTeam.name}</h2>
        <p className="mt-1">{match.homeTeam.score}–{match.awayTeam.score} · Escanteios: {agent.current ? match.corners?.total ?? 'Não informado' : 'Leitura atrasada'}</p>
        {agent.hasRedCard && <div className="mt-3 rounded-lg border border-red-500 p-3 font-semibold text-red-500" role="alert">
          <p>Expulsão informada{agent.redCards && <> · {match.homeTeam.name}: {agent.redCards.home ?? '?'} · {match.awayTeam.name}: {agent.redCards.away ?? '?'}</>}</p>
          {agent.dismissals.length
            ? <ul aria-label="Minuto das expulsões">{agent.dismissals.map(({timeline, team}, i) => <li key={i}>{timeline}{team ? ' · ' + team : ''}</li>)}</ul>
            : <p>Minuto não informado pela fonte</p>}
        </div>}
        <div className="mt-4 rounded-lg border p-3"><strong>{agent.decision === 'OPORTUNIDADE' ? 'Sinal de escanteio' : agent.decision === 'COLETANDO' ? 'Coletando dados' : agent.decision === 'EVITAR' ? 'Sem sinal favorável' : 'Acompanhando'}</strong>
          {agent.score !== null && <span> · Força {agent.score}/100</span>}<p className="mt-2 text-sm text-muted-foreground">{agent.explanation}</p>
        </div>
        <details className="mt-4" ref={detailStoppage}><summary className="cursor-pointer font-semibold">Previsão de acréscimos e paradas{agent.current ? currentStoppageSummary(match) : null}</summary>
          {!agent.current && <p className="mt-2 text-sm text-amber-500">Dados históricos; aguardando atualização.</p>}
          {(['firstHalf', 'secondHalf'] as const).map((half, index) => {
            const period = match.periodStoppage?.[half] ?? match.stoppage?.periods?.[half];
            const signals = match.stoppageSignals?.[half];
            const noDetails = match.stoppageCoverage === 'detail-not-requested' ? 'Detalhe não consultado neste ciclo.'
              : match.stoppageCoverage === 'detail-unavailable' ? 'Detalhe indisponível nesta coleta.'
              : 'Sem registro detalhado das paradas nesta fonte.';
            const reading = match.addedTime?.[half];
            const forecast = agent.current && match.addedTimeForecast?.half===half ? match.addedTimeForecast : undefined;
            // Ignore historic values inferred from publication timestamps or heuristic event counts.
            const aggregate = period?.source === '365scores-actual-play-time' ? period.totalStoppedMinutes : null;
            return <div key={half} className="mt-3 border-t pt-3 text-sm"><strong>{index + 1}º tempo</strong>
              <p>Previsão: {reading?.announced ? 'acréscimo já anunciado' : forecast
                ? `${forecastText(forecast)} (${forecast.target==='announced' ? 'histórico de anúncios' : 'histórico de tempo extra jogado, não oficial'})`
                : feed.databaseStatus === 'quota' ? 'histórico indisponível por cota do banco' : 'dados insuficientes para estimar'}</p>
              {forecast && !reading?.announced && <p className="text-muted-foreground">Na validação histórica, {forecast.withinRange} de {forecast.validated} jogos ficaram nessa faixa.</p>}
              <p>Tempo total sem bola em jogo: {minutes(aggregate)}</p>
              <p>Acréscimo oficial: {reading?.announced ? `${displayAddedMinutes(reading.announced.minutes)} (${reading.announced.source})` : 'sem confirmação'}</p>
              {reading?.played && <p>Acréscimo jogado até o apito: {displayAddedMinutes(reading.played.minutes)} ({reading.played.source})</p>}
              {signals?.events.length ? <>
                <p className="mt-2 text-muted-foreground">Ocorrências registradas{signals.source ? ' (' + signals.source + ')' : ''}:</p>
                <ul aria-label="Eventos registrados" className="mt-2 space-y-2">{signals.events.map((event, i) => <li key={i}>
                  {event.timeline} · {event.reason}{event.team ? ' (' + event.team + ')' : ''} · Duração não confirmada
                </li>)}</ul>
              </> : <p className="mt-2 text-muted-foreground">{noDetails}</p>}
            </div>;
          })}
        </details>
        <p className="mt-3 text-xs text-muted-foreground">Fonte das estatísticas: {match.statsSource ?? 'não disponível'}. Expulsões são contexto, não garantia de escanteio.</p>
      </article>)}
    </section>
  </main>;
}
