import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SendSampleDto } from './dto/send-sample.dto';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { Public } from 'src/decorators/public.decorator';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { ReengagementService } from './reengagement.service';

/**
 * Public unsubscribe landing.
 *
 * Served by the API rather than the frontend so the link in an email works
 * without a matching Next.js route existing — these emails go to people who are
 * locked out or half-onboarded, and a 404 on the opt-out link is the one thing
 * that turns a reminder into a complaint.
 */
@Controller('reengagement')
export class ReengagementPublicController {
  constructor(private readonly reengagement: ReengagementService) {}

  @Public()
  @SkipSubscriptionCheck()
  @Get('unsubscribe')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async unsubscribe(@Query('u') userId?: string, @Query('t') token?: string) {
    const valid =
      !!userId &&
      !!token &&
      this.reengagement.verifyUnsubscribeToken(userId, token) &&
      (await this.reengagement.optOut(userId));

    return valid
      ? page(
          'You are unsubscribed',
          'You will not receive any more setup or renewal reminders or holiday greetings from Staxis. Account and billing notices still apply while your subscription is active.',
        )
      : page(
          'That link is not valid',
          'This unsubscribe link is expired or incorrect. Reply to any Staxis email and we will remove you manually.',
        );
  }
}

/** Admin funnel visibility and a manual trigger for testing the campaigns. */
@UseGuards(JwtAuthGuard, PositionGuard)
@RequirePosition('SUPER_ADMIN', 'ADMIN')
@Controller('admin/reengagement')
export class ReengagementAdminController {
  constructor(private readonly reengagement: ReengagementService) {}

  /** Every company/user currently in one of the three drip segments. */
  @Get('funnel')
  getFunnel() {
    return this.reengagement.getFunnel();
  }

  /** Recent sends, newest first. Optional ?campaign= filter. */
  @Get('logs')
  getLogs(@Query('campaign') campaign?: string, @Query('take') take?: string) {
    return this.reengagement.getLogs(campaign, take ? Number(take) : 100);
  }

  /**
   * Runs the drips immediately instead of waiting for 9 AM.
   *
   * `?dryRun=true` walks the identical selection logic and renders every email,
   * but sends nothing and writes no log rows — so it can be run repeatedly and
   * returns the same answer. Use it before the first live run: that one fires
   * at the entire historical backlog at once (one email each, never a backlog
   * blast, but still everyone on the same morning).
   *
   * A live run is safe to repeat — the DripEmailLog unique constraint means a
   * second call sends nothing.
   */
  @Post('run')
  @HttpCode(HttpStatus.OK)
  @RequirePosition('SUPER_ADMIN')
  run(@Query('dryRun') dryRun?: string) {
    return this.reengagement.runAll({ dryRun: dryRun === 'true' });
  }

  /**
   * Read-only alias for the dry run, so previewing cannot be a POST typo away
   * from actually mailing several hundred customers.
   */
  @Get('preview')
  preview() {
    return this.reengagement.runAll({ dryRun: true });
  }

  @Post('digest')
  @HttpCode(HttpStatus.OK)
  @RequirePosition('SUPER_ADMIN')
  async digest() {
    await this.reengagement.sendAdminDigest();
    return { message: 'Digest sent' };
  }

  /**
   * Mails the templates, rendered with dummy data, to one nominated address.
   * Reads no customer records and writes no log rows, so it is safe to run as
   * often as the copy changes. Omit `campaign`/`step` to receive every variant.
   */
  @Post('sample')
  @HttpCode(HttpStatus.OK)
  @RequirePosition('SUPER_ADMIN')
  sample(@Body() dto: SendSampleDto) {
    return this.reengagement.sendSamples(dto.to, {
      campaign: dto.campaign,
      step: dto.step,
    });
  }
}

const page = (heading: string, body: string) => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${heading} | Staxis</title>
  </head>
  <body style="margin:0;background:#f1f5f9;font-family:'Inter','Helvetica Neue',Arial,sans-serif;">
    <div style="max-width:520px;margin:80px auto;background:#fff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">
      <div style="background:#0f172a;padding:28px 32px;text-align:center;">
        <p style="margin:0 0 4px;font-size:10px;font-weight:700;letter-spacing:4px;color:#f59e0b;text-transform:uppercase;">Zionstand Digital Technologies</p>
        <h1 style="margin:0;font-size:24px;font-weight:800;color:#fff;letter-spacing:2px;">STAXIS</h1>
      </div>
      <div style="padding:32px;">
        <h2 style="margin:0 0 10px;font-size:19px;color:#0f172a;">${heading}</h2>
        <p style="margin:0 0 24px;font-size:14px;line-height:1.7;color:#64748b;">${body}</p>
        <a href="${(process.env.FRONTEND_URL ?? '').split(',')[0].trim()}"
           style="display:inline-block;padding:12px 26px;background:#e11d48;color:#fff;font-size:13px;font-weight:700;text-decoration:none;border-radius:6px;">
          Back to Staxis
        </a>
      </div>
    </div>
  </body>
</html>`;
