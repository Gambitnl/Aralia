import {describe,it,expect} from 'vitest';
import {buildSurveyContours,type SurveyContourGrid} from '../surveyContours';

const plane=(x=0,columns=5):SurveyContourGrid=>({columns,rows:5,x,y:0,spacingXFt:10,spacingYFt:10,
  sampleFt:(column,row)=>x+column*10+row*20});
describe('measured world-foot contour geometry',()=>{
 it('intersects an analytic plane at absolute heights without changing source samples',()=>{
  const samples=Array.from({length:25},(_,i)=>(i%5)*10+Math.floor(i/5)*20),before=[...samples];
  const contours=buildSurveyContours({...plane(),sampleFt:(c,r)=>samples[r*5+c]},20);
  expect(contours.length).toBeGreaterThan(0);
  for(const contour of contours)for(const segment of contour.segments)for(const [x,y]of segment)
    expect(x+2*y).toBeCloseTo(contour.elevationFt,10);
  expect(samples).toEqual(before);
 });
 it('keeps identical geometry in aligned overlapping crops and a cold reconstruction',()=>{
  const a=buildSurveyContours(plane(),20),b=buildSurveyContours(plane(20),20);
  const shared=(rows:typeof a)=>rows.flatMap(row=>row.segments.filter(segment=>segment.every(([x])=>x>=20&&x<=40))
    .map(segment=>JSON.stringify([row.elevationFt,segment]))).sort();
  expect(shared(a)).toEqual(shared(b));
  expect(buildSurveyContours(plane(),20)).toEqual(a);
 });
 it('does not contour across water, unknown samples, a flat surface or a zero-length vertex',()=>{
  expect(buildSurveyContours({...plane(),sampleFt:()=>400},20)).toEqual([]);
  expect(buildSurveyContours({...plane(),sampleFt:()=>null},20)).toEqual([]);
  expect(buildSurveyContours({...plane(),sampleFt:()=>NaN},20)).toEqual([]);
  expect(buildSurveyContours({...plane(),sampleFt:(c,r)=>c===2&&r===2?null:c*10+r*20},20,4)).toEqual([]);
  const contours=buildSurveyContours({...plane(),sampleFt:(c,r)=>c===2?null:c*10+r*20},20);
  for(const row of contours)for(const segment of row.segments){
    expect(segment.every(([x])=>x<20)||segment.every(([x])=>x>20)).toBe(true);
    expect(segment[0]).not.toEqual(segment[1]);
  }
 });
 it('covers the final strip with a coarser stride and rejects invalid parameters',()=>{
  const contours=buildSurveyContours(plane(0,6),20,4);
  expect(contours.some(row=>row.segments.some(segment=>segment.some(([x])=>x===50)))).toBe(true);
  expect(()=>buildSurveyContours(plane(),0)).toThrow();
  expect(()=>buildSurveyContours(plane(),20,.5)).toThrow();
 });
});
