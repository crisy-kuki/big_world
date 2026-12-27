import assert from 'node:assert/strict';
import { createServer } from 'vite';

// Run with node scripts/simulateCrowd.mjs. Concentrate almost nine tenths of the
// population in a location without local supply, with every feature enabled.
const server = await createServer({ server: { middlewareMode: true, hmr: false, watch: null },
  appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] }, logLevel: 'error' });
try {
  const load = path => server.ssrLoadModule('/' + path + '.ts');
  const { book } = await load('tests/sim/fixture');
  const { createSimulation } = await load('src/sim/start');
  const { year } = await load('src/sim/model');
  const { advance } = await load('src/sim/play');
  const { loadSnapshot } = await load('src/sim/snapshot');
  const b = book();
  b.species[0].lifespan = 160;
  b.lifePolicy = { populationLimit: 1100, intervalDays: 50, maxOffspring: 3 };
  b.calendar = { hoursPerDay: 12, daysPerMonth: 5, monthsPerYear: 4 };
  b.groups = [];
  b.tensions = [];
  b.actors = Array.from({ length: 1000 }, (_, i) => ({
    ...b.actors[0], name: '人' + i, site: i === 0 ? '甲' : i % 9 ? '丙' : '乙',
  }));
  const w = createSimulation(b, 'large');
  const start = performance.now();
  for (const span of [5, 15, 80]) {
    advance(w, span * year(w));
    const agents = Object.values(w.agents);
    const bonds = agents.reduce((total, a) => total + Object.keys(a.bonds).length, 0);
    const json = JSON.stringify(w);
    console.log(JSON.stringify({ years: w.hour / year(w), elapsedMs: Math.round(performance.now() - start),
      agents: agents.length, bonds, facts: w.facts.length, archive: w.archive?.length ?? 0,
      events: w.events.length, bytes: Buffer.byteLength(json) }));
    assert.ok(agents.length <= b.lifePolicy.populationLimit);
    assert.ok(bonds < agents.length * 100, 'unexpectedly dense relationships');
  }
  assert.equal(w.hour, year(w) * 100);
  const snapshot = JSON.parse(JSON.stringify(w));
  const copy = loadSnapshot(snapshot);
  assert.deepEqual(JSON.parse(JSON.stringify(copy)), snapshot);
  console.log('roundTrip: true');
} finally {
  await server.close();
}
