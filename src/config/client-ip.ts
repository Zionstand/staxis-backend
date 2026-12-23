import { isIP } from 'node:net';
import type { Request } from 'express';

// Render serves every public request through Cloudflare, which sets
// CF-Connecting-IP to the caller's address and overwrites any value the caller
// sent. Elsewhere the header is just client input, so it is only read on Render
// (which sets RENDER) or when CLIENT_IP_HEADER names one explicitly.
function trustedHeader(): string | undefined {
  const configured = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (configured) return configured;
  return process.env.RENDER ? 'cf-connecting-ip' : undefined;
}

/** The address rate limits are counted against. */
export function clientIp(req: Request): string {
  const header = trustedHeader();
  const value = header ? req.headers[header] : undefined;
  if (typeof value === 'string' && isIP(value)) return value;
  return req.ip || req.socket?.remoteAddress || 'unknown';
}
