import { createServer } from 'vite';
import assert from 'node:assert/strict';

const vite=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom',
  optimizeDeps:{noDiscovery:true,include:[]},logLevel:'error'});
try {
  const load=p=>vite.ssrLoadModule('/'+p+'.ts');
  const {largeBook}=await load('tests/sim/scaleFixture');
  const {createSimulation}=await load('src/sim/start');
  const {loadSnapshot}=await load('src/sim/snapshot');
  const {advance}=await load('src/sim/play');
  const {year}=await load('src/sim/model');
  const now=()=>Math.round(performance.now());
  for(const century of [false,true]) {
    const b=largeBook(century);
    const begin=now(), w=createSimulation(b,'scale'), start=now();
    const hours=century?year(w)*100:24;
    advance(w,hours);
    assert.equal(w.hour,hours);
    const end=now();
    const json=JSON.stringify(w), saved=now();
    const copy=loadSnapshot(JSON.parse(json)), read=now();
    assert.deepEqual(JSON.parse(JSON.stringify(copy)),JSON.parse(json));
    console.log(JSON.stringify({scenario:century?'century':'dense',agents:Object.keys(w.agents).length,
      sites:b.sites.length,species:b.species.length,roads:b.roads.length,groups:b.groups.length,
      days:hours/24,initMs:start-begin,simulateMs:end-start,stringifyMs:saved-end,readMs:read-saved,
      bytes:Buffer.byteLength(json),roundTrip:true}));
  }
} finally {await vite.close();}
