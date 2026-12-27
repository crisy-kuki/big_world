/** Run with node scripts/simulateEconomy.mjs [seeds] [years].
 * Monitors the monthly public economy apart from individual lifetimes.
 * The game uses the very same settlement and route functions. */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const seeds = Number(process.argv[2] || 8);
const years = Number(process.argv[3] || 40);
assert(Number.isSafeInteger(seeds) && seeds > 0 && Number.isSafeInteger(years) && years >= 3);
const server = await createServer({configFile:false,resolve:{alias:{'@':fileURLToPath(new URL('../src',import.meta.url))}},
  server:{middlewareMode:true,watch:null,hmr:false,ws:false},appType:'custom',optimizeDeps:{noDiscovery:true}});
try {
  const {fromOutline} = await server.ssrLoadModule('/src/sim/author.ts');
  const {createSimulation} = await server.ssrLoadModule('/src/sim/start.ts');
  const {month} = await server.ssrLoadModule('/src/sim/model.ts');
  const {monthlySociety} = await server.ssrLoadModule('/src/sim/society.ts');
  const reports = [];
  for (const currency of [true,false]) {
    for (let seed=1;seed<=seeds;seed++) {
      const book = fromOutline(['名称：经济检验','地点：甲、乙','个体：甲一、甲二、乙一、乙二',
        '资源：原料、制品','模块：生产、交换、技术演化、环境与迁移',...(currency?['货币：记账单位']:[])].join('\n'));
      const w = createSimulation(book,String(seed));
      const [a,b]=Object.values(w.sites);
      for (const s of [a,b]) {
        s.stock={原料:5,制品:5,...(currency?{记账单位:120}:{})};
        s.supply=s===a?{原料:7,制品:2}:{原料:2,制品:7};
        s.demand={原料:3,制品:3};
      }
      let short=0, healthy=0, trade=0, highPrice=0, minimum=100, maximum=0, resumed=false;
      const count = years*book.calendar.monthsPerYear;
      for (let t=0;t<count;t++) {
        const cut=t>=8 && t<16;
        w.rules.roads[0].closed=cut;
        w.hour+=month(w);
        monthlySociety(w);
        const net = {};
        for (const s of [a,b]) {
          const m=s.economy;
          for (const good of book.resources) {
            const q=field=>m[field][good]??0;
            assert.equal(q('opening')+q('produced')+q('imports')-q('exports')-q('consumed')-q('repairs')+q('other'),s.stock[good]);
            assert(Number.isFinite(s.stock[good]) && s.stock[good]>=0 && s.prices[good]>0 && Number.isFinite(s.prices[good]));
            if (cut) assert.equal(q('imports')+q('exports'),0);
            net[good]=(net[good]??0)+q('imports')-q('exports');
            if (good!==book.currency) {
              highPrice=Math.max(highPrice,s.prices[good]);
              trade+=q('imports');
              if (t>=16 && q('imports')) resumed=true;
            }
          }
          if (Object.values(m.missing).some(n=>n>0)) short++;
          if (s.condition>=40 && s.pressures<60) healthy++;
          minimum=Math.min(minimum,s.condition);
          maximum=Math.max(maximum,s.condition);
        }
        assert(Object.values(net).every(n=>n===0));
      }
      const well=healthy/(count*2);
      reports.push({seed,mode:currency?'计价':'易物',years,trade,short,highPrice,minimum,maximum,healthy:well.toFixed(3),resumed});
    }
  }
  console.table(reports);
  assert(reports.every(r=>r.trade>0 && r.resumed && Number(r.healthy)>=0.60 && r.minimum<r.maximum),
    '检查路线恢复、长期困顿或地点状态长期不变的案例');
} finally {await server.close();}
