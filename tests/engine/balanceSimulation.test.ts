import { describe, expect, it } from 'vitest';
import { formatBalanceReport, runBalanceSimulation } from '../../scripts/simulateBalance';

describe('Multi-generation balance & homeostasis simulation', () => {
  it('maintains healthy lifespan, economy, trace encounter, and population homeostasis across 24 generations', () => {
    const report = runBalanceSimulation({
      seed: 'balance-24gen-stability',
      chaos: 'unrest',
      generations: 24,
      useFateOnLongevity: true,
    });
    expect(formatBalanceReport(report)).toContain('24 世自动化平衡模拟');

    expect(report.generationsCompleted).toBe(24);
    expect(report.takeoverCount).toBeGreaterThanOrEqual(10);
    expect(report.reincarnateCount).toBeGreaterThanOrEqual(10);
    // Longevity immortality exploit is prevented (average lifespan stays in realistic mortal range)
    expect(report.avgLifespan).toBeGreaterThanOrEqual(35);
    expect(report.avgLifespan).toBeLessThanOrEqual(68);
    // Economy stays healthy without runaway wealth inflation or perpetual poverty
    expect(report.medianMoney).toBeGreaterThanOrEqual(80);
    expect(report.medianMoney).toBeLessThanOrEqual(900);
    expect(report.medianReputation).toBeGreaterThanOrEqual(-30);
    expect(report.medianReputation).toBeLessThanOrEqual(80);
    // Multi-generation legacy & trace visibility
    expect(report.predecessorTraceEncounterRate).toBeGreaterThanOrEqual(0.5);
    // Population homeostasis holds over centuries
    expect(report.populationMin).toBeGreaterThanOrEqual(24);
    expect(report.populationMax).toBeLessThanOrEqual(62);
  }, 20000);
});
