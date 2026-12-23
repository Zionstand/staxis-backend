import { Injectable, Logger } from '@nestjs/common';

export interface RevalidatePayload {
  tags?: string[];
  paths?: string[];
}

@Injectable()
export class RevalidateService {
  private readonly logger = new Logger(RevalidateService.name);

  /**
   * Fires a best-effort, non-blocking on-demand ISR revalidation webhook to
   * Staxis-Frontend (`POST /api/revalidate`). Strictly a no-op when
   * FRONTEND_REVALIDATE_URL or REVALIDATE_SECRET is unset.
   */
  trigger(payload: RevalidatePayload): void {
    void this.send(payload).catch((err) => {
      this.logger.warn(`Frontend revalidation failed: ${String(err)}`);
    });
  }

  async send(payload: RevalidatePayload): Promise<boolean> {
    const url = process.env.FRONTEND_REVALIDATE_URL?.trim();
    const secret = process.env.REVALIDATE_SECRET?.trim();
    if (!url || !secret) {
      return false;
    }

    const tags = Array.from(
      new Set((payload.tags ?? []).map((t) => t.trim()).filter(Boolean)),
    );
    const paths = Array.from(
      new Set((payload.paths ?? []).map((p) => p.trim()).filter(Boolean)),
    );
    if (tags.length === 0 && paths.length === 0) {
      return false;
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-revalidate-secret': secret,
        },
        body: JSON.stringify({ tags, paths }),
        signal: AbortSignal.timeout(5_000),
      });

      if (!res.ok) {
        this.logger.warn(
          `Frontend revalidation returned HTTP ${res.status} for tags=[${tags.join(',')}] paths=[${paths.join(',')}]`,
        );
        return false;
      }
      return true;
    } catch (err) {
      this.logger.warn(`Frontend revalidation error: ${String(err)}`);
      return false;
    }
  }
}
