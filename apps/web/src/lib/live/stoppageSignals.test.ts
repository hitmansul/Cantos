// @vitest-environment node
import { expect, it } from 'vitest';
import { collectMatchEvents } from './stoppageSignals';
const event = (gameTime: number, name: string, addedTime = 0, subTypeName?: string) =>
  ({ gameTime, addedTime, eventType: { name, subTypeName } });

it('groups substitutions, keeps VAR explicit, and separates added-time events by half', () => {
 const data = collectMatchEvents([
   event(90,'Cartão Vermelho',3),
   event(26,'Substitution'), event(26,'Substitution'),
   event(27,'Gol Anulado',0,'Var'), event(27,'Gol'),
   event(45,'Substitution',2), event(45,'Cartão Amarelo',2),
   event(46,'Substitution',2), event(91,'Gol'),
 ]);
 expect(data.firstHalf?.events.map(e => [e.timeline,e.category])).toEqual([
   ['26′','substitution'], ['27′','var'], ['27′','goal'], ['45+2′','substitution'],
 ]);
 expect(data.firstHalf).not.toHaveProperty('estimatedMinutes');
 expect(data.secondHalf?.events).toEqual([{timeline:'90+3′',category:'dismissal',reason:'Expulsão'}]);
 expect(data.secondHalf).not.toHaveProperty('estimatedMinutes');
 expect(data.firstHalf?.events.every(e => !('durationMs' in e))).toBe(true);
});

it('does not invent evidence from empty or unsupported events', () => {
 expect(collectMatchEvents(undefined)).toEqual({});
 expect(collectMatchEvents([event(22,'Cartão Amarelo'),event(35,'Pênalti perdido'),event(35,'Possível VAR'),null])).toEqual({});
});

it('uses only explicitly supported API-Football events and respects halftime', async () => {
 const {collectApiFootballEvents} = await import('./stoppageSignals');
 const data=collectApiFootballEvents([
   {time:{elapsed:45,extra:2},type:'Subst'},
   {time:{elapsed:89},type:'Card',detail:'Second Yellow card'},
   {time:{elapsed:90,extra:3},type:'Var',detail:'Goal cancelled'},
   {time:{elapsed:89},type:'Goal',detail:'Missed Penalty'},
   {time:{elapsed:89},type:'Card',detail:'Yellow Card'},
 ]);
 expect(data.firstHalf?.events[0].timeline).toBe('45+2′');
 expect(data.secondHalf?.events.map(e=>e.reason)).toEqual(['Expulsão','Gol anulado (VAR)']);
 expect(data.secondHalf?.source).toBe('API-Football');
 expect(collectApiFootballEvents([{time:{elapsed:70},type:'Card',detail:'Yellow Card'}])).toEqual({});
});

it('replays the Universitario dismissal and interruption without inventing a duration', async () => {
  const { collectScores365Events } = await import('./stoppageSignals');
  const sample = collectScores365Events([
    {gameTime:45,addedTime:2,gameTimeDisplay:"45'",eventType:{id:3,name:'Cartão Vermelho'},competitorId:7169},
  ], [{Timeline:'45', Period:'1', Comment:'Player is down and play has been interrupted for a few moments.'}], new Map([[7169,'Universitario']]));
  expect(sample.firstHalf).toEqual({events:[
    {timeline:'45′',category:'interruption',reason:'Jogo interrompido'},
    {timeline:'45+2′',team:'Universitario',category:'dismissal',reason:'Expulsão'},
  ]});
});
