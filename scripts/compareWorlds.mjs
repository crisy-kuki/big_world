/** Multiyear replay with the complete daily scheduler, matching seeds and different interventions. */
import assert from 'node:assert/strict';
import { createServer } from 'vite';
const server=await createServer({server:{middlewareMode:true,watch:null,hmr:false},appType:'custom',
  optimizeDeps:{noDiscovery:true,include:[]},logLevel:'error'});
try {
  const load=name=>server.ssrLoadModule('/'+name+'.ts');
  const {book}=await load('tests/sim/fixture');
  const {createSimulation}=await load('src/sim/start');
  const {month}=await load('src/sim/model');
  const {advance,runText}=await load('src/sim/play');
  const {loadSnapshot}=await load('src/sim/snapshot');
  const rows=[];
  const modes=['正常','持续短缺','断路恢复','短缺后介入'];
  for(const mode of modes)for(const money of [true,false])for(let seed=1;seed<=4;seed++) {
    const b=book();
    b.features=b.features.filter(k=>!['death','birth','rebirth'].includes(k));
    if(!money)delete b.currency;
    b.groups=[];b.tensions=[];
    b.actors.push({...b.actors[2],name:'远端'});
    for(const [i,s] of b.sites.entries()) {
      s.population=100;
      s.stock={丝:4,网:4,点:80};
      s.supply={丝:i===0?9:2,网:i===1?9:3};
      s.demand={丝:3,网:3};
      if(i===1&&['持续短缺','短缺后介入'].includes(mode))s.demand.丝=24;
    }
    const w0=createSimulation(b,'sample-'+seed);
    let w=w0;
    let missing=0,produced=0,consumed=0,imports=0,price=0,stock=0,interventions=0;
    for(let t=0;t<80;t++){
      w.rules.roads[0].closed=mode==='断路恢复'&&t>=4&&t<20;
      const end=w.hour+month(w);
      if(mode==='短缺后介入'&&t===5){
        w=runText(w,'前往 乙');
      }
      if(mode==='短缺后介入'&&t>=5){
        const e=w.events.find(e=>e.site==='乙'&&!e.outcome);
        if(e) {
          w.tracked=e.id;
          const next=runText(w,'调查，然后调停');
          if(!next.queue){w=next;interventions++;}
        }
      }
      advance(w,end-w.hour);
      const site=w.sites.乙,m=site.economy;
      const q=k=>m[k].丝??0;
      assert.equal(q('opening')+q('produced')+q('imports')-q('exports')-q('consumed')-q('repairs')+q('other'),site.stock.丝);
      missing+=q('missing');produced+=q('produced');consumed+=q('consumed');imports+=q('imports');
      price=Math.max(price,site.prices.丝);stock=site.stock.丝;
    }
    assert.equal(w.hour,80*month(w));
    assert.deepEqual(JSON.parse(JSON.stringify(loadSnapshot(JSON.parse(JSON.stringify(w))))),JSON.parse(JSON.stringify(w)));
    rows.push({mode,money,seed,missing,produced,consumed,imports,price,stock,condition:w.sites.乙.condition,
      gap:w.sites.甲.condition-w.sites.乙.condition,pop:w.sites.乙.population,groups:Object.keys(w.groups).length,interventions});
  }
  const means=[];
  for(const mode of modes)for(const money of [true,false]) {
    const samples=rows.filter(r=>r.mode===mode&&r.money===money);
    const row={mode,money};
    for(const k of Object.keys(samples[0]).slice(3))row[k]=samples.reduce((v,r)=>v+r[k],0)/samples.length;
    means.push(row);
  }
  console.table(means);
  for(const money of [true,false]){
    const [normal,scarce,disrupted,helped]=means.filter(r=>r.money===money);
    assert(scarce.missing>normal.missing && disrupted.imports>0);
    assert(helped.interventions>0 && helped.condition!==scarce.condition);
  }
} finally {await server.close();}
