// @vitest-environment node
import { expect, it } from 'vitest';
import { historicalRange, reconcileAddedTime, scores365AddedTime, sofaAddedTime, type Label } from './addedTime';

it('reads only explicit 365Scores end markers, not a dismissal at 45+2 or update timestamps', ()=>{
  const red={TypeName:'red card',Period:'1',Timeline:'45',TimeLineSecondaryText:"+2'",LastModified:'2026-12-08T23:47:56Z'};
  expect(scores365AddedTime([red])).toEqual({});
  expect(scores365AddedTime([red,
    {TypeName:'end 1',Period:'1',Timeline:'45',TimeLineSecondaryText:"+6'",Title:'Intervalo 0-0'},
    {TypeName:'end 2',Period:'2',Timeline:'90',TimeLineSecondaryText:"+7'",Title:'Fim de jogo 0-0'},
  ])).toEqual({firstHalf:{played:{minutes:6,source:'365Scores'}},secondHalf:{played:{minutes:7,source:'365Scores'}}});
});

it('extracts a narrated referee announcement but does not equate it to minutes played', ()=>{
  expect(scores365AddedTime([
    {Period:'1',Timeline:'45',Comment:'The fourth official has announced a minimum of 8 minutes of added time.'},
    {TypeName:'end 1',Period:'1',Timeline:'45',TimeLineSecondaryText:"+10'"},
    {Period:'2',Timeline:'90',Comment:'The team played 7 minutes of injury time.'},
  ])).toEqual({firstHalf:{announced:{minutes:8,source:'365Scores'},played:{minutes:10,source:'365Scores'}}});
});

it('ignores clocks, placeholders, future-period values and conflicts as announced evidence', ()=>{
  expect(sofaAddedTime({extra:8, injuryTime1:0, injuryTime2:7}, '1st half', "45+2′")).toEqual({});
  expect(sofaAddedTime({injuryTime1:8,injuryTime2:7},'2nd half',70)).toEqual({firstHalf:{announced:{minutes:8,source:'Sofascore'}}});
  expect(sofaAddedTime({injuryTime1:8,injuryTime2:7},'2nd half',90)).toHaveProperty('secondHalf.announced.minutes',7);
  expect(reconcileAddedTime({firstHalf:{announced:{minutes:8,source:'Sofascore'}}}, {firstHalf:{announced:{minutes:7,source:'365Scores'}}})).toEqual({});
});

const labels=(n:number):Label[]=>Array.from({length:n},(_,i)=>({event_key:String(i), competition_key:'365scores:12',
  half:'firstHalf', target:'played', minutes:2+i%4, observed_at:'2026-01-01T00:00:00Z'}));
it('requires distinct games and validates on newer games without mixing announced and played labels', ()=>{
  expect(historicalRange(labels(29),'firstHalf')).toBeUndefined();
  expect(historicalRange(labels(30).map(r=>({...r,event_key:'duplicate'})),'firstHalf')).toBeUndefined();
  expect(historicalRange(labels(30).map((r,i)=>i%2?{...r,target:'announced'}:r),'firstHalf')).toBeUndefined();
  expect(historicalRange(labels(30),'firstHalf')).toMatchObject({target:'played',from:2,to:5,training:20,validated:10,withinRange:10});
  expect(historicalRange(labels(30).map((r,i)=>i<10?{...r,minutes:17}:r),'firstHalf')).toBeUndefined();
});
