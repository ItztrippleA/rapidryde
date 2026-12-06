import { Injectable } from '@nestjs/common';
import { PromosService } from '../promos/promos.service';
import { JobsService } from '../queue/jobs.service';
import { PgStore } from '../storage/pg-store';
import {
  applyRouteCap,
  priceRouteKey,
  type PricePoint,
  type RoutePrice,
} from './consistency';
import { calculateFare, mergeFactors } from './fare.engine';
import type { FareBreakdown, FareFactors, QuoteInput } from './fare.types';
import type { UpdatePricingDto } from './dto/update-pricing.dto';

export type { PricePoint } from './consistency';

export type PricingQuoteInput = QuoteInput & {
  customerId?: string;
  /** Origin / destination let the same-route consistency rule match quotes. */
  pickup?: PricePoint;
  dropoff?: PricePoint;
  /** Record this fare as a confirmed route price (ride requests only). */
  remember?: boolean;
};

/** Bounded in-process memory of confirmed prices per origin → destination. */
const MAX_ROUTE_KEYS = 2000;
const MAX_ROUTE_PRICES = 25;

@Injectable()
export class PricingService {
  private readonly recentByRoute = new Map<string, RoutePrice[]>();

  constructor(
    private readonly store: PgStore,
    private readonly jobs: JobsService,
    private readonly promos: PromosService,
  ) {}

  getFactors(): Promise<FareFactors> {
    return this.store.getPricing();
  }

  async updateFactors(patch: UpdatePricingDto): Promise<FareFactors> {
    const current = await this.store.getPricing();
    const next = mergeFactors(current, patch);
    await this.store.setPricing(next);
    // A new rate card is a deliberate change — do not hold old prices against it.
    this.recentByRoute.clear();
    void this.jobs.enqueue('analytics.track', {
      name: 'pricing_updated',
      props: {
        baseFare: next.baseFare,
        perKm: next.perKm,
        perMinute: next.perMinute,
        minimumFare: next.minimumFare,
        distanceMode: next.distanceMode,
        surgeLevel: next.surge?.levelId,
        holidayActive: next.holidayActive,
      },
    });
    return next;
  }

  async quote(input: PricingQuoteInput): Promise<FareBreakdown> {
    if (input.promoCode && input.customerId) {
      await this.promos.assertCustomerEligible(
        input.promoCode,
        input.customerId,
      );
    }
    const catalog = await this.promos.fareEnginePromos();
    const factors = await this.getFactors();
    // Unknown / inactive codes yield zero discount (no demo fallbacks).
    const quote = calculateFare(input, factors, catalog);
    const priced = this.applyConsistency(quote, input, factors);
    if (input.remember) this.remember(priced, input, factors);
    return priced;
  }

  /** Same pickup → same destination should not jump by more than the desk allows. */
  private applyConsistency(
    quote: FareBreakdown,
    input: PricingQuoteInput,
    factors: FareFactors,
  ): FareBreakdown {
    const key = priceRouteKey(input.pickup, input.dropoff, quote.classId);
    if (!key) return quote;
    return applyRouteCap(
      quote,
      factors.consistency,
      this.recentByRoute.get(key) || [],
      Date.now(),
      factors.roundingStep,
      factors.commissionPercent,
      factors.minimumFare,
    );
  }

  private remember(
    quote: FareBreakdown,
    input: PricingQuoteInput,
    factors: FareFactors,
  ) {
    const key = priceRouteKey(input.pickup, input.dropoff, quote.classId);
    if (!key || quote.grossFare <= 0) return;
    const now = Date.now();
    const windowMinutes = Number.isFinite(
      factors.consistency?.extendedWindowMinutes,
    )
      ? factors.consistency.extendedWindowMinutes
      : 30;
    const windowMs = Math.max(1, windowMinutes) * 60_000;
    const rows = (this.recentByRoute.get(key) || []).filter(
      (row) => now - row.at <= windowMs,
    );
    rows.push({
      fare: quote.grossFare,
      at: now,
      multiplier: quote.conditionalMultiplier,
    });
    this.recentByRoute.set(key, rows.slice(-MAX_ROUTE_PRICES));
    while (this.recentByRoute.size > MAX_ROUTE_KEYS) {
      const oldest = this.recentByRoute.keys().next().value;
      if (!oldest) break;
      this.recentByRoute.delete(oldest);
    }
  }
}
