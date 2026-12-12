// @vitest-environment jsdom
import React from 'react';
import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { CornerAgent } from '@/components/CornerAgent';
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('shows the known minute and team in the red-card alert and retains the filter', async () => {
 const time = new Date().toISOString();
 vi.stubGlobal('fetch', vi.fn(async () => Response.json({lastUpdated:time, collectionConfirmed:true,persistenceConfirmed:true,matches:[
   {id:4906292,minute:"45+2",homeTeam:{name:'Universitario',score:0},awayTeam:{name:'Alianza Lima',score:0},observedAt:time,statsObservedAt:time,
    liveStats:[{label:'Red cards',home:'1',away:'0'}],
    stoppageSignals:{firstHalf:{estimatedMinutes:1,events:[{timeline:'45+2′',category:'dismissal',reason:'Expulsão',team:'Universitario'}]}},
    periodStoppage:{firstHalf:{source:'365scores-sportradar',predictedAddedMinutes:1,totalStoppedMinutes:3}}},
 ]})));
 render(<CornerAgent/>);
 const alert = await screen.findByRole('alert');
 expect(alert).toHaveTextContent('45+2′ · Universitario');
 expect(screen.getByText('45+2′ · Expulsão (Universitario) · Duração não confirmada')).toBeTruthy();
 expect(screen.getAllByText('Acréscimo oficial: sem confirmação')).toHaveLength(2);
 expect(screen.getAllByText('Tempo total sem bola em jogo: Não informado')).toHaveLength(2);
 expect(screen.queryByText(/\+1 min/)).toBeNull();
 fireEvent.change(screen.getByLabelText('Buscar jogo ou campeonato'),{target:{value:'inexistente'}});
 expect(screen.getByText('Nenhum jogo disponível para este filtro.')).toBeTruthy();
});
it('does not claim there are no live games when acquisition fails', async () => {
 vi.stubGlobal('fetch', vi.fn(async () => new Response('{}',{status:503})));
 render(<CornerAgent/>);
 expect(await screen.findByRole('alert')).toBeTruthy();
 expect(screen.getByText(/Isso não confirma ausência/)).toBeTruthy();
});
it('keeps old event counts out of the forecast and separates aggregate time', async () => {
 const time = new Date().toISOString();
 vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
   lastUpdated:time, collectionConfirmed:true, persistenceConfirmed:true,
   matches:[{id:8,minute:'45+2',homeTeam:{name:'Blooming',score:0},awayTeam:{name:'Real Potosi',score:0},
     observedAt:time,periodStoppage:{firstHalf:{source:'365scores-actual-play-time',totalStoppedMinutes:11.5}},stoppageCoverage:'detail-received',stoppageSignals:{
       firstHalf:{events:[{timeline:'26′',reason:'Substituição',category:'substitution'}],estimatedMinutes:1},
     }},
   ],
 }))));
 render(<CornerAgent/>);
 expect(await screen.findByText('Previsão de acréscimos e paradas')).toBeVisible();
 expect(screen.getByText(/26′ · Substituição · Duração não confirmada/)).toBeTruthy();
 expect(screen.getByText('Tempo total sem bola em jogo: 11,5 min')).toBeTruthy();
 expect(screen.getByText('Tempo total sem bola em jogo: Não informado')).toBeTruthy();
 expect(screen.getAllByText('Acréscimo oficial: sem confirmação')).toHaveLength(2);
 expect(screen.getAllByText('Previsão: dados insuficientes para estimar')).toHaveLength(2);
 expect(screen.queryByText(/\+1 min/)).toBeNull();
});

it('shows the historical range and observed values separately', async () => {
 const time = new Date().toISOString();
 vi.stubGlobal('fetch', vi.fn(async () => Response.json({lastUpdated:time, collectionConfirmed:true,persistenceConfirmed:true,matches:[
   {id:100,minute:84,homeTeam:{name:'Casa',score:0},awayTeam:{name:'Fora',score:0},observedAt:time,
    addedTime:{firstHalf:{announced:{minutes:8,source:'Sofascore'},played:{minutes:10,source:'365Scores'}}},
    addedTimeForecast:{half:'secondHalf',target:'played',from:4,to:7,training:20,validated:10,withinRange:8}},
 ]})));
 render(<CornerAgent/>);
 expect(await screen.findByText(/Previsão de acréscimos e paradas · \+4 min a \+7 min/)).toBeVisible();
 expect(screen.getByText('Acréscimo oficial: +8 min (Sofascore)')).toBeTruthy();
 expect(screen.getByText('Acréscimo jogado até o apito: +10 min (365Scores)')).toBeTruthy();
 expect(screen.getByText(/8 de 10 jogos ficaram nessa faixa/)).toBeTruthy();
});

it('shows a database quota failure instead of reporting insufficient history', async () => {
 const time = new Date().toISOString();
 vi.stubGlobal('fetch',vi.fn(async () => Response.json({lastUpdated:time,
   collectionConfirmed:false,persistenceConfirmed:false,databaseStatus:'quota',
   matches:[{id:12,minute:84,homeTeam:{name:'Casa',score:0},awayTeam:{name:'Fora',score:0},observedAt:time}]
 })));
 render(<CornerAgent/>);
 expect(await screen.findByRole('alert')).toHaveTextContent('A cota do banco foi atingida');
 expect(screen.getAllByText('Previsão: histórico indisponível por cota do banco')).toHaveLength(2);
 expect(screen.queryByText('Previsão: dados insuficientes para estimar')).toBeNull();
});

it('reports a quota failure even if the unavailable feed returns no games', async () => {
 vi.stubGlobal('fetch',vi.fn(async () => Response.json({databaseStatus:'quota',matches:[]},{status:503})));
 render(<CornerAgent/>);
 expect(await screen.findByRole('alert')).toHaveTextContent('A cota do banco foi atingida');
 expect(screen.getByText(/Isso não confirma ausência/)).toBeTruthy();
});

it('shows a single compact radar, filters competitions and opens the selected match', async () => {
 const now=new Date().toISOString();
 const match=(id:number,name:string,competition:string,extra:Record<string,unknown>={})=>({
   id,competition,minute:84,homeTeam:{name,score:1},awayTeam:{name:'Visitante '+id,score:0},
   observedAt:now,statsObservedAt:now,corners:{total:0},...extra,
 });
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({lastUpdated:now,
   collectionConfirmed:true,persistenceConfirmed:true,matches:[
   match(1,'Brás FC','Liga Azul'),
   match(2,'Serra AC','Liga Verde',{addedTimeForecast:{half:'secondHalf',target:'announced',from:4,to:7,training:20,validated:10,withinRange:8}}),
   match(3,'Vale SC','Liga Verde',{addedTime:{secondHalf:{announced:{minutes:7,source:'Fonte'}}}}),
 ]})));
 render(<CornerAgent/>);
 const first=await screen.findByRole('button',{name:'Detalhes: Brás FC × Visitante 1'});
 expect(first).toHaveTextContent('Escanteios: 0');
 expect(screen.getByRole('button',{name:'Detalhes: Vale SC × Visitante 3'})).toHaveTextContent('Anunciado');
 fireEvent.change(screen.getByLabelText('Buscar jogo ou campeonato'),{target:{value:'bras'}});
 expect(screen.getByRole('button',{name:'Detalhes: Brás FC × Visitante 1'})).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Detalhes: Vale SC × Visitante 3'})).toBeNull();
 fireEvent.change(screen.getByLabelText('Buscar jogo ou campeonato'),{target:{value:''}});
 fireEvent.change(screen.getByLabelText('Campeonato'),{target:{value:'Liga Verde'}});
 expect(screen.queryByRole('button',{name:'Detalhes: Brás FC × Visitante 1'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Detalhes: Vale SC × Visitante 3'}));
 expect(screen.getByRole('heading',{name:'Vale SC × Visitante 3'})).toBeVisible();
 expect(document.querySelector('details')?.open).toBe(true);
 fireEvent.change(screen.getByLabelText('Filtrar sinais'),{target:{value:'previsoes'}});
 expect(screen.queryByRole('button',{name:'Detalhes: Vale SC × Visitante 3'})).toBeNull();
 expect(screen.getByRole('button',{name:'Detalhes: Serra AC × Visitante 2'})).toHaveTextContent('Previsão da placa');
});
