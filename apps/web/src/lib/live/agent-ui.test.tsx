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
 expect(screen.getByText('Tempo extra jogado até o apito: +10 min (365Scores)')).toBeTruthy();
 expect(screen.getByText(/8 de 10 jogos ficaram nessa faixa/)).toBeTruthy();
});
