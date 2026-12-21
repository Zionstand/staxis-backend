import { PortalNotifyService } from './portal-notify.service';

const SECRET = 'portal-sync-secret-at-least-32-characters-x';
const ID = '3bc3ad9b-9f91-4939-9884-32cb23934308';

const res = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status });

function build(...answers: (Response | Error)[]) {
  const service = new PortalNotifyService();
  const calls: { url: string; init?: RequestInit }[] = [];
  service.retryDelayMs = 0;
  service.fetchImpl = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift() ?? res(200);
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { service, calls };
}

describe('PortalNotifyService', () => {
  afterEach(() => {
    delete process.env.PORTAL_API_URL;
    delete process.env.PORTAL_SYNC_SECRET;
  });
  const on = () => {
    process.env.PORTAL_API_URL = 'https://portal-api.test/';
    process.env.PORTAL_SYNC_SECRET = SECRET;
  };

  it('does nothing unless the portal address and a long enough secret are set', async () => {
    const { service, calls } = build();
    await service.onCompanyPaid({ companyId: ID });
    process.env.PORTAL_API_URL = 'https://portal-api.test';
    process.env.PORTAL_SYNC_SECRET = 'short';
    await service.onCompanyPaid({ companyId: ID });
    expect(calls).toHaveLength(0);
  });

  it('posts the company id with the shared secret', async () => {
    on();
    const { service, calls } = build(res(200, { outcome: 'created' }));
    await service.onCompanyPaid({ companyId: ID });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      `https://portal-api.test/sync/staxis/companies/${ID}/paid`,
    );
    expect(calls[0].init?.method).toBe('POST');
    expect(
      (calls[0].init?.headers as Record<string, string>).authorization,
    ).toBe(`Bearer ${SECRET}`);
  });

  it('retries once on a network error or server error, never throws', async () => {
    on();
    const a = build(new Error('ECONNRESET'), res(200));
    await expect(
      a.service.onCompanyPaid({ companyId: ID }),
    ).resolves.toBeUndefined();
    expect(a.calls).toHaveLength(2);

    const b = build(res(503), res(502));
    await expect(
      b.service.onCompanyPaid({ companyId: ID }),
    ).resolves.toBeUndefined();
    expect(b.calls).toHaveLength(2);
  });

  it('does not retry a refusal', async () => {
    on();
    const { service, calls } = build(res(401));
    await service.onCompanyPaid({ companyId: ID });
    expect(calls).toHaveLength(1);
  });
});
