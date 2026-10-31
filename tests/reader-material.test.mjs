import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
function luminance(rgb) { return rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0); }
function contrast(a,b) { const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05); }
test('reader glass labels remain legible over page text even when blur cannot sample an iframe',async()=>{
  const css=await readFile(new URL('../app/reader-controls.css',import.meta.url),'utf8');
  const gradients=[...css.matchAll(/--rr-chip-bg: ([^;]+);/g)].map(m=>m[1]);assert.equal(gradients.length,2);
  for(const [index,gradient] of gradients.entries()) {
    const ink=index?[245,245,247]:[28,28,30];
    const stops=[...gradient.matchAll(/rgba\((\d+),(\d+),(\d+),([\d.]+)\)/g)];assert.equal(stops.length,3);
    for(const s of stops){const alpha=Number(s[4]);assert.ok(alpha<1,'retain translucency');
      for(const under of [0,24,128,245,255]){const surface=s.slice(1,4).map(v=>Number(v)*alpha+under*(1-alpha));assert.ok(contrast(ink,surface)>=4.5,`contrast ${contrast(ink,surface)} at ${s[0]} over ${under}`);}
    }
  }
});
