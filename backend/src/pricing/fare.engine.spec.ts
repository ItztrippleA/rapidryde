import {
  calculateFare,
  hourInLagos,
  isNightRate,
  surgeLevel,
} from './fare.engine';
import { DEFAULT_FARE_FACTORS } from './fare.types';

const veryBusy = {
  ...DEFAULT_FARE_FACTORS,
  surge: { ...DEFAULT_FARE_FACTORS.surge, levelId: 'very_busy' },
};

describe('calculateFare', () => {
  it('uses the launch card: base + km + time, minimum, rounded', () => {
    const quote = calculateFare(
      { km: 5, minutes: 14, classId: 'ryde', holiday: false },
      DEFAULT_FARE_FACTORS,
    );
    // 1400 + 1250 + 490 = 3140
    expect(quote.standardFare).toBe(3140);
    expect(quote.fare).toBe(3140);
    expect(quote.adjustments).toHaveLength(0);
  });

  it('applies the minimum fare to short trips', () => {
    const quote = calculateFare(
      { km: 1, minutes: 6, classId: 'ryde', holiday: false },
      DEFAULT_FARE_FACTORS,
    );
    // 1400 + 250 + 210 = 1860 → floor 2200
    expect(quote.minimumApplied).toBe(true);
    expect(quote.fare).toBe(DEFAULT_FARE_FACTORS.minimumFare);
  });

  it('stacks night and demand but caps the total at 1.50×', () => {
    const quote = calculateFare(
      { km: 8, minutes: 20, classId: 'ryde', night: true, holiday: true },
      veryBusy,
    );
    // 1.15 × 1.15 × 1.30 = 1.719 → clipped to 1.50
    expect(quote.cappedByMax).toBe(true);
    expect(quote.conditionalMultiplier).toBe(1.5);
    // 4100 × 1.5 = 6150
    expect(quote.fare).toBe(6150);
  });

  it('adds a fixed airport fee outside the multiplier cap', () => {
    const quote = calculateFare(
      { km: 8, minutes: 20, classId: 'ryde', airport: true, holiday: false },
      DEFAULT_FARE_FACTORS,
    );
    expect(quote.airportAddOn).toBe(DEFAULT_FARE_FACTORS.airportAddOn);
    expect(quote.fare).toBe(4850);
  });

  it('derives the night rate from the configured window', () => {
    const night = new Date('2026-12-06T23:30:00');
    const day = new Date('2026-12-06T12:00:00');
    expect(isNightRate(DEFAULT_FARE_FACTORS, night.getTime())).toBe(true);
    expect(isNightRate(DEFAULT_FARE_FACTORS, day.getTime())).toBe(false);
  });

  it('reads the night window on Lagos time, not the server clock', () => {
    // 21:00 UTC is 22:00 in Lagos — the first minute of the night rate.
    const start = Date.UTC(2026, 11, 6, 21, 0);
    expect(hourInLagos(start)).toBe(22);
    expect(isNightRate(DEFAULT_FARE_FACTORS, start)).toBe(true);
    // 20:59 UTC is 21:59 in Lagos.
    expect(isNightRate(DEFAULT_FARE_FACTORS, start - 60_000)).toBe(false);

    // 04:00 UTC is 05:00 in Lagos — the night rate has ended.
    const end = Date.UTC(2026, 11, 6, 4, 0);
    expect(hourInLagos(end)).toBe(5);
    expect(isNightRate(DEFAULT_FARE_FACTORS, end)).toBe(false);
    // 03:59 UTC is 04:59 in Lagos.
    expect(isNightRate(DEFAULT_FARE_FACTORS, end - 60_000)).toBe(true);

    // Mid-afternoon in Lagos is 14:00 UTC.
    expect(isNightRate(DEFAULT_FARE_FACTORS, Date.UTC(2026, 11, 6, 14, 0))).toBe(false);
  });

  it('matches the published launch fare table', () => {
    const rows: [number, number, number][] = [
      [1, 6, 2200],
      [3, 10, 2500],
      [5, 14, 3140],
      [7, 16, 3710],
      [8.3, 21, 4210],
      [10, 22, 4670],
      [12, 25, 5275],
    ];
    for (const [km, minutes, fare] of rows) {
      const quote = calculateFare(
        { km, minutes, classId: 'ryde', holiday: false },
        DEFAULT_FARE_FACTORS,
      );
      expect(quote.fare).toBe(fare);
    }
  });

  it('clamps the selected demand level to the desk maximum', () => {
    expect(surgeLevel(veryBusy).multiplier).toBe(1.3);
    const lowered = {
      ...veryBusy,
      surge: { ...veryBusy.surge, max: 1.2 },
    };
    expect(surgeLevel(lowered).multiplier).toBe(1.2);
  });
});
