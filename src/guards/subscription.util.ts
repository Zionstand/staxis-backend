// Single source of truth for "is this company entitled to gated writes?".
// Shared by SubscriptionGuard (enforcement) and the /user/subscription endpoint
// (so the client can gate its UI to match the server), keeping the two in lockstep.

export type SubscriptionCompany = {
  status: string;
  paymentVerified: boolean;
  trialEndsAt: Date | null;
  gracePeriodEndsAt: Date | null;
} | null;

export type SubscriptionEntitlement = {
  /** May perform gated writes (create general ticket, reply, …). */
  allowed: boolean;
  /** PAST_DUE but still inside the 7-day grace window — allowed, with a warning. */
  inGrace: boolean;
  /** company.status, or null when there's no company on record. */
  status: string | null;
  /** Denial message when !allowed; null when allowed. */
  message: string | null;
  gracePeriodEndsAt: Date | null;
};

export function evaluateSubscription(
  company: SubscriptionCompany,
  now: Date = new Date(),
): SubscriptionEntitlement {
  // No company on record. Onboarding always creates one, so this means the
  // account isn't set up — treat as not entitled with a clear, client-handled 402.
  if (!company) {
    return {
      allowed: false,
      inGrace: false,
      status: null,
      message: 'Set up your company and choose a plan to use this feature.',
      gracePeriodEndsAt: null,
    };
  }

  const { status, paymentVerified, trialEndsAt, gracePeriodEndsAt } = company;

  // ACTIVE alone is not enough: a brand-new, never-paid company defaults to
  // ACTIVE with paymentVerified=false. Only a verified payment counts.
  if (status === 'ACTIVE') {
    if (paymentVerified) {
      return {
        allowed: true,
        inGrace: false,
        status,
        message: null,
        gracePeriodEndsAt: null,
      };
    }
    return {
      allowed: false,
      inGrace: false,
      status,
      message:
        'Complete your payment to activate your subscription and use this feature.',
      gracePeriodEndsAt: null,
    };
  }

  // TRIAL only counts while the trial window is still open (defense in depth
  // beyond the nightly scheduler that flips expired trials to PAST_DUE).
  if (status === 'TRIAL') {
    if (trialEndsAt && trialEndsAt > now) {
      return {
        allowed: true,
        inGrace: false,
        status,
        message: null,
        gracePeriodEndsAt: null,
      };
    }
    return {
      allowed: false,
      inGrace: false,
      status,
      message:
        'Your free trial has ended. Subscribe to continue using this feature.',
      gracePeriodEndsAt: null,
    };
  }

  // PAST_DUE within the 7-day grace period — allowed, but flagged so the client
  // (and guard headers) can warn the user.
  if (status === 'PAST_DUE' && gracePeriodEndsAt && gracePeriodEndsAt > now) {
    return {
      allowed: true,
      inGrace: true,
      status,
      message: null,
      gracePeriodEndsAt,
    };
  }

  // PAST_DUE (grace expired) or CANCELLED
  return {
    allowed: false,
    inGrace: false,
    status,
    message:
      status === 'CANCELLED'
        ? 'Your subscription has been cancelled. Please resubscribe to continue.'
        : 'Your subscription has expired. Renew your plan to continue using this feature.',
    gracePeriodEndsAt: null,
  };
}
