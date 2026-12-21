import {
  addBillingPeriod,
  renewalStart,
  servicePeriodStart,
} from './billing-cycle';

describe('renewal periods', () => {
  const now = new Date('2026-12-21T09:00:00.000Z');
  const later = new Date('2026-12-31T09:00:00.000Z');
  const paid = {
    paymentVerified: true,
    status: 'ACTIVE',
    nextBilling: later as Date | null,
    selectedPlans: ['p1', 'p2'],
  };

  it('starts an early renewal of the same plans when the current period ends', () => {
    expect(renewalStart(paid, ['p2', 'p1'], now)).toEqual(later);
  });

  it.each([
    ['a first payment', { paymentVerified: false }, ['p1', 'p2']],
    ['a late renewal', { nextBilling: new Date('2026-12-01') }, ['p1', 'p2']],
    ['no billing date', { nextBilling: null }, ['p1', 'p2']],
    ['a cancelled company', { status: 'CANCELLED' }, ['p1', 'p2']],
    ['different plans', {}, ['p1', 'p3']],
    ['only some of the plans', {}, ['p1']],
  ])('starts today for %s', (_label, overrides, plans) => {
    expect(renewalStart({ ...paid, ...overrides }, plans, now)).toEqual(now);
  });

  it('adds each cycle without changing its input', () => {
    expect(addBillingPeriod(later, 'monthly')).toEqual(
      new Date('2027-01-30T09:00:00.000Z'),
    );
    expect(addBillingPeriod(later, 'quarterly')).toEqual(
      new Date('2027-03-31T09:00:00.000Z'),
    );
    expect(addBillingPeriod(later, 'annually')).toEqual(
      new Date('2027-12-31T09:00:00.000Z'),
    );
    expect(later).toEqual(new Date('2026-12-31T09:00:00.000Z'));
  });

  it('dates the invoice period from when the paid period begins', () => {
    const end = addBillingPeriod(later, 'monthly');
    expect(servicePeriodStart(now, end, 'monthly')).toEqual(later);
    expect(
      servicePeriodStart(now, addBillingPeriod(now, 'monthly'), 'monthly'),
    ).toEqual(now);
    expect(servicePeriodStart(now, now, 'one-time')).toEqual(now);
  });
});
