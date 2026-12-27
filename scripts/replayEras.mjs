import { createServer } from 'vite';
import assert from 'node:assert/strict';

const server=await createServer({server:{middlewareMode:true,watch:null,hmr:false},appType:'custom',
  optimizeDeps:{noDiscovery:true,include:[]},logLevel:'error'});
try{
  const load=name=>server.ssrLoadModule('/src/'+name+'.ts');
  const {BUILTIN_ERA_LIST}=await load('data/eraRegistry');
  const {classicBook}=await load('data/classicSimulation');
  const {createSimulation}=await load('sim/start');
  const {advance}=await load('sim/play');
  const {year}=await load('sim/model');
  const {loadSnapshot}=await load('sim/snapshot');
  for(const era of BUILTIN_ERA_LIST){
    const b=classicBook(era.loader());
    const w=createSimulation(b,'forty');
    const before=performance.now();
    advance(w,year(w)*40);
    const snapshot=JSON.stringify(w);
    assert.equal(w.hour,year(w)*40);
    assert.deepEqual(JSON.parse(JSON.stringify(loadSnapshot(JSON.parse(snapshot)))),JSON.parse(snapshot));
    console.log({era:era.id,years:w.hour/year(w),elapsedMs:Math.round(performance.now()-before),
      living:Object.values(w.agents).filter(a=>a.alive).length,groups:Object.keys(w.groups).length,
      bytes:Buffer.byteLength(snapshot),roundTrip:true});
  }
}finally{await server.close();}
