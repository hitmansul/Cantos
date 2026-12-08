// @vitest-environment node
import { expect, it } from 'vitest';
import { estimateFromMatchEvents } from './stoppageSignals';
const event = (gameTime: number, name: string, addedTime = 0, subTypeName?: string) =>
  ({ gameTime, addedTime, eventType: { name, subTypeName } });

it('groups substitutions, keeps VAR explicit, and separates added-time events by half', () => {
 const data = estimateFromMatchEvents([
   event(90,'Cartão Vermelho',3),
   event(26,'Substitution'), event(26,'Substitution'),
   event(27,'Gol Anulado',0,'Var'), event(27,'Gol'),
   event(45,'Substitution',2), event(45,'Cartão Amarelo',2),
   event(46,'Substitution',2), event(91,'Gol'),
 ]);
 expect(data.firstHalf?.events.map(e => [e.timeline,e.category])).toEqual([
   ['26′','substitution'], ['27′','var'], ['27′','goal'], ['45+2′','substitution'],
 ]);
 expect(data.firstHalf?.estimatedMinutes).toBe(2);
 expect(data.secondHalf?.events).toEqual([{timeline:'90+3′',category:'dismissal',reason:'Expulsão'}]);
 expect(data.secondHalf?.estimatedMinutes).toBe(1);
 expect(data.firstHalf?.events.every(e => !('durationMs' in e))).toBe(true);
});

it('does not invent an estimate from empty or unsupported events', () => {
 expect(estimateFromMatchEvents(undefined)).toEqual({});
 expect(estimateFromMatchEvents([event(22,'Cartão Amarelo'),event(35,'Pênalti perdido'),event(35,'Possível VAR'),null])).toEqual({});
});
