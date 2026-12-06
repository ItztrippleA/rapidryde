import { applyRouteCap, priceRouteKey } from './consistency';
import { calculateFare } from './fare.engine';
import { DEFAULT_FARE_FACTORS } from './fare.types';

const pickup = { latitude: 9.0765, longitude: 7.3986 };
const dropoff = { latitude: 9.05, longitude: 7.45 };
const now = Date.now();

const veryBusy = {
  ...DEFAULT_FARE_FACTORS,
  surge: { ...DEFAULT_FARE_FACTORS.surge, levelId: 'very_busy' },
};

function quote(factors = DEFAULT_FARE_FACTORS) {
  return calculateFare(
    { km: 8, minutes: 20, classId: 'ryde', holiday: false },
    factors,
  );
}

describe('same-route consistency', () => {
  it('caps a jump against the confirmed fare for the same route', () => {
    const first = quote();
    expect(first.fare).toBe(4100);
    const later = quote(veryBusy);
    expect(later.fare).toBe(5330);

    const capped = applyRouteCap(
      later,
      DEFAULT_FARE_FACTORS.consistency,
      [{ fare: first.grossFare, at: now }],
      now,
      1,
      10,
    );
    // 4100 + 10% = 4510, not the 5330 the demand multiplier asks for.
    expect(capped.consistencyCapped).toBe(true);
    expect(capped.fare).toBe(4510);
    expect(capped.adjustments.at(-1)?.label).toBe(
      'Same-route price held steady',
    );
  });

  it('does not cap a quote when the condition multiplier changed', () => {
    // Night starting is a clear condition change, not a surprise jump.
    const day = quote();
    const night = calculateFare(
      { km: 8, minutes: 20, classId: 'ryde', night: true, holiday: false },
      DEFAULT_FARE_FACTORS,
    );
    const capped = applyRouteCap(
      night,
      DEFAULT_FARE_FACTORS.consistency,
      [{ fare: day.grossFare, at: now, multiplier: day.conditionalMultiplier }],
      now,
      1,
      10,
      DEFAULT_FARE_FACTORS.minimumFare,
    );
    expect(capped.consistencyCapped).toBeUndefined();
    expect(capped.fare).toBe(night.fare);
  });

  it('leaves a quote within the allowed difference alone', () => {
    const capped = applyRouteCap(
      quote(),
      DEFAULT_FARE_FACTORS.consistency,
      [{ fare: 4000, at: now }],
      now,
      1,
      10,
    );
    expect(capped.consistencyCapped).toBeUndefined();
    expect(capped.fare).toBe(4100);
  });

  it('never caps below the desk minimum fare', () => {
    // A stale remembered fare from a cheaper card must not undercut today's minimum.
    const capped = applyRouteCap(
      quote(veryBusy),
      DEFAULT_FARE_FACTORS.consistency,
      [{ fare: 1000, at: now }],
      now,
      1,
      10,
      DEFAULT_FARE_FACTORS.minimumFare,
    );
    expect(capped.consistencyCapped).toBe(true);
    expect(capped.fare).toBe(DEFAULT_FARE_FACTORS.minimumFare);
  });

  it('ignores 0,0 points from places that have not resolved yet', () => {
    expect(priceRouteKey({ latitude: 0, longitude: 0 }, dropoff, 'ryde')).toBe('');
    expect(priceRouteKey(pickup, { latitude: 0, longitude: 0 }, 'ryde')).toBe('');
  });

  it('keys routes by rounded coordinates and class', () => {
    expect(priceRouteKey(pickup, dropoff, 'ryde')).toBe(
      '9.076,7.399→9.050,7.450@ryde',
    );
    expect(priceRouteKey(pickup, dropoff, 'ryde')).not.toBe(
      priceRouteKey(pickup, { latitude: 9.12, longitude: 7.49 }, 'ryde'),
    );
    expect(priceRouteKey(undefined, dropoff, 'ryde')).toBe('');
  });
});
