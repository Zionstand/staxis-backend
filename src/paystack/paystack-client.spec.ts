import {
  assertCheckoutUrl,
  initializePaystack,
  verifyPaystack,
} from './paystack-client';

describe('Paystack client trust boundaries', () => {
  let request: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    process.env.PAYSTACK_SECRET_KEY = 'test-secret';
    request = jest.spyOn(global, 'fetch');
  });
  afterEach(() => request.mockRestore());

  it.each([
    'http://checkout.paystack.com/a',
    'https://checkout.paystack.com.evil.test/a',
    'https://user@checkout.paystack.com/a',
    'https://checkout.paystack.com:444/a',
  ])('rejects an untrusted hosted URL %s', (url) => {
    expect(() => assertCheckoutUrl(url)).toThrow();
  });
  it('accepts the exact provider HTTPS origin', () => {
    expect(assertCheckoutUrl('https://checkout.paystack.com/example')).toBe(
      'https://checkout.paystack.com/example',
    );
  });
  it('checks the returned initialization reference', async () => {
    request.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          status: true,
          data: {
            reference: 'other',
            authorization_url: 'https://checkout.paystack.com/a',
          },
        }),
    } as Response);
    await expect(
      initializePaystack({
        reference: 'ours',
        email: 'payer@example.test',
        amount: 100,
        currency: 'NGN',
      }),
    ).rejects.toThrow();
  });
  it('keeps an incomplete provider charge incomplete and bounds requests', async () => {
    request.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          status: true,
          data: {
            reference: 'ours',
            amount: 100,
            currency: 'NGN',
            status: 'pending',
          },
        }),
    } as Response);
    expect((await verifyPaystack('ours')).status).toBe('pending');
    expect(request).toHaveBeenCalledWith(
      'https://api.paystack.co/transaction/verify/ours',
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );
  });
  it('returns a retryable error without disclosing upstream credentials', async () => {
    request.mockRejectedValue(new Error('private provider diagnostic'));
    await expect(verifyPaystack('ours')).rejects.toThrow(
      'Payment provider is temporarily unavailable',
    );
  });
});

describe('Paystack verify when the payer covers the fee', () => {
  let request: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    process.env.PAYSTACK_SECRET_KEY = 'test-secret';
    request = jest.spyOn(global, 'fetch');
  });
  afterEach(() => request.mockRestore());

  const answer = (data: Record<string, unknown>) =>
    request.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          status: true,
          data: {
            reference: 'ours',
            currency: 'NGN',
            status: 'success',
            ...data,
          },
        }),
    } as Response);

  it('reports the price asked for, not price plus fee', async () => {
    answer({ amount: 8935, requested_amount: 8800 });
    await expect(verifyPaystack('ours')).resolves.toMatchObject({
      amount: 8800,
    });
  });

  it.each([
    ['a short charge', { amount: 8000, requested_amount: 8800 }, 8000],
    ['no requested amount', { amount: 8935 }, 8935],
    ['a null requested amount', { amount: 8935, requested_amount: null }, 8935],
  ])('keeps the charged amount for %s', async (_case, data, amount) => {
    answer(data);
    await expect(verifyPaystack('ours')).resolves.toMatchObject({ amount });
  });
});
