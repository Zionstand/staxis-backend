import type { Request } from 'express';
import { clientIp } from './client-ip';

const request = (headers: Record<string, string> = {}) =>
  ({ ip: '10.0.0.1', headers }) as unknown as Request;

describe('clientIp', () => {
  const original = { ...process.env };
  beforeEach(() => {
    delete process.env.RENDER;
    delete process.env.CLIENT_IP_HEADER;
  });
  afterAll(() => {
    process.env = original;
  });

  it('ignores a forwarded header off Render', () => {
    expect(clientIp(request({ 'cf-connecting-ip': '203.0.113.5' }))).toBe(
      '10.0.0.1',
    );
  });

  it('uses CF-Connecting-IP on Render', () => {
    process.env.RENDER = 'true';
    expect(clientIp(request({ 'cf-connecting-ip': '203.0.113.5' }))).toBe(
      '203.0.113.5',
    );
  });

  it('uses the configured header', () => {
    process.env.CLIENT_IP_HEADER = 'X-Real-IP';
    expect(clientIp(request({ 'x-real-ip': '2001:db8::1' }))).toBe(
      '2001:db8::1',
    );
  });

  it('falls back to the socket address when the header is not an IP', () => {
    process.env.RENDER = 'true';
    expect(clientIp(request({ 'cf-connecting-ip': 'nonsense' }))).toBe(
      '10.0.0.1',
    );
    expect(clientIp(request())).toBe('10.0.0.1');
  });
});
