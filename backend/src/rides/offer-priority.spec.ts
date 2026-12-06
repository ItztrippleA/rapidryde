import {
  PAID_OFFER_HEADSTART_MS,
  splitOfferRecipients,
} from './offer-priority';

describe('paid-plan offer priority', () => {
  it('holds standard drivers for at least five seconds', () => {
    expect(PAID_OFFER_HEADSTART_MS).toBe(5_000);
  });

  it('splits paid-plan drivers from pay-as-you-go without reordering', () => {
    const matches = [
      { driverId: 'standard-1' },
      { driverId: 'paid-1' },
      { driverId: 'standard-2' },
      { driverId: 'paid-2' },
    ];

    const { priority, standard } = splitOfferRecipients(
      matches,
      new Set(['paid-1', 'paid-2']),
    );

    expect(priority.map((match) => match.driverId)).toEqual([
      'paid-1',
      'paid-2',
    ]);
    expect(standard.map((match) => match.driverId)).toEqual([
      'standard-1',
      'standard-2',
    ]);
  });

  it('does not delay the only available drivers when no paid plan is in range', () => {
    const { priority, standard } = splitOfferRecipients(
      [{ driverId: 'commission-1' }],
      new Set(),
    );

    expect(priority).toHaveLength(0);
    expect(standard.map((match) => match.driverId)).toEqual(['commission-1']);
  });
});
