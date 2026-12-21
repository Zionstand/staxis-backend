import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { CompanyPaidEvent, PORTAL_EVENTS } from './portal-events';

// Tells the portal's API that a company has just paid for the first time, so the portal can
// create the company's client there. Only the company id is sent: the portal reads the rest
// back through /portal/sync with the same shared secret, so this notice grants nothing.
//
// Off unless PORTAL_API_URL and PORTAL_SYNC_SECRET (32+ characters) are both set. Never throws:
// a failed notice is logged, and the portal's own catch-up (GET /portal/sync/first-paid) picks
// the company up within hours. It never touches the payment that triggered it.
@Injectable()
export class PortalNotifyService {
  private readonly logger = new Logger(PortalNotifyService.name);

  // Overridable in tests.
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = (
    url,
    init,
  ) => fetch(url, init);
  timeoutMs = 10_000;
  retryDelayMs = 3_000;

  @OnEvent(PORTAL_EVENTS.COMPANY_PAID, { async: true })
  async onCompanyPaid(event: CompanyPaidEvent): Promise<void> {
    const base = process.env.PORTAL_API_URL?.trim();
    const secret = process.env.PORTAL_SYNC_SECRET;
    if (!base || !secret || secret.length < 32) return;

    const url = `${base.replace(/\/+$/, '')}/sync/staxis/companies/${encodeURIComponent(event.companyId)}/paid`;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${secret}` },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            outcome?: string;
          };
          this.logger.log(
            `Portal notified of first payment for company ${event.companyId}: ${body.outcome ?? 'ok'}`,
          );
          return;
        }
        // 4xx other than a portal-side outage will not get better on retry.
        if (res.status < 500 && res.status !== 429) {
          this.logger.warn(
            `Portal refused first-payment notice for company ${event.companyId}: HTTP ${res.status}`,
          );
          return;
        }
        this.logger.warn(
          `Portal first-payment notice attempt ${attempt} failed: HTTP ${res.status}`,
        );
      } catch (err) {
        this.logger.warn(
          `Portal first-payment notice attempt ${attempt} failed: ${(err as Error).message}`,
        );
      }
      if (attempt === 1)
        await new Promise((r) => setTimeout(r, this.retryDelayMs));
    }
    this.logger.error(
      `Portal not notified of first payment for company ${event.companyId}; its catch-up will retry`,
    );
  }
}
