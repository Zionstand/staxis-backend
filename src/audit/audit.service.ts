import type { Prisma } from 'generated/prisma/client';
type AuditSubmissionWithRecommendations = Prisma.AuditSubmissionGetPayload<{
  include: { recommendations: { include: { track: true; plan: true } } };
}>;
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { primaryFrontendUrl } from 'src/utils/frontend-url';
import { SubmitAuditDto } from './dto/submit-audit.dto';
import {
  CreateQuestionDto,
  UpdateQuestionDto,
  CreateOptionDto,
  UpdateOptionDto,
  ReorderQuestionsDto,
  BulkImportQuestionsDto,
} from './dto/question.dto';
import { CreateThresholdDto, UpdateThresholdDto } from './dto/threshold.dto';
import { FollowUpStatus } from 'generated/prisma/enums';

@Injectable()
export class AuditService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  // ─── Public ────────────────────────────────────────────────────────────────

  async getPublicQuestions() {
    const tracks = await this.prisma.track.findMany({
      orderBy: { order: 'asc' },
      include: {
        auditQuestions: {
          where: { isActive: true },
          orderBy: { order: 'asc' },
          include: {
            options: { orderBy: { order: 'asc' } },
          },
        },
      },
    });

    // A question can score into tracks other than the one it is displayed under,
    // so each track's ceiling has to be summed across every question, not just its own.
    const maxByTrack = new Map<string, number>();
    for (const t of tracks) {
      for (const q of t.auditQuestions) {
        const max = this.maxGapFor(q);
        for (const trackId of [q.trackId, ...q.extraTrackIds]) {
          maxByTrack.set(trackId, (maxByTrack.get(trackId) ?? 0) + max);
        }
      }
    }

    return tracks
      .filter((t) => t.auditQuestions.length > 0)
      .map((t) => ({
        id: t.id,
        label: t.label,
        color: t.color,
        title: t.title,
        subtitle: t.subtitle,
        questions: t.auditQuestions.map((q) => ({
          id: q.id,
          key: q.key,
          text: q.text,
          helpText: q.helpText,
          riskLevel: q.riskLevel,
          isMultiSelect: q.isMultiSelect,
          extraTrackIds: q.extraTrackIds,
          options: q.options.map((o) => ({
            id: o.id,
            text: o.text,
            helpText: o.helpText,
            score: o.score,
            tier: o.tier,
          })),
        })),
        maxScore: maxByTrack.get(t.id) ?? 0,
      }));
  }

  /**
   * Worst-case gap points for a question. A multi-select can accumulate every
   * option at once, so its ceiling is the sum rather than the highest option.
   */
  private maxGapFor(q: {
    isMultiSelect: boolean;
    options: { score: number }[];
  }): number {
    return q.isMultiSelect
      ? q.options.reduce((sum, o) => sum + Math.max(o.score, 0), 0)
      : Math.max(...q.options.map((o) => o.score), 0);
  }

  async submitAudit(dto: SubmitAuditDto) {
    // Load all referenced questions + options in one query
    const questionIds = [...new Set(dto.answers.map((a) => a.questionId))];
    if (questionIds.length !== dto.answers.length) {
      throw new BadRequestException(
        'Each question must appear at most once — send multi-select answers as a single entry with several optionIds',
      );
    }

    const questions = await this.prisma.auditQuestion.findMany({
      where: { id: { in: questionIds } },
      include: { options: true, track: true },
    });

    if (questions.length !== questionIds.length) {
      throw new BadRequestException('One or more question IDs are invalid');
    }

    // Build answer map: questionId → selected options
    const answerMap = new Map<string, { optionId: string; score: number }[]>();
    for (const answer of dto.answers) {
      const question = questions.find((q) => q.id === answer.questionId)!;
      const optionIds = [...new Set(answer.optionIds)];

      if (!question.isMultiSelect && optionIds.length > 1) {
        throw new BadRequestException(
          `Question ${question.id} accepts a single option`,
        );
      }

      const selected = optionIds.map((optionId) => {
        const option = question.options.find((o) => o.id === optionId);
        if (!option)
          throw new BadRequestException(
            `Invalid option for question ${answer.questionId}`,
          );
        return { optionId, score: option.score };
      });

      answerMap.set(answer.questionId, selected);
    }

    // Calculate per-track gap scores. A question can score into more than one
    // track — security exposure counts against both IT and infrastructure.
    const trackScores = new Map<
      string,
      { earned: number; max: number; trackId: string }
    >();
    for (const q of questions) {
      const earned = (answerMap.get(q.id) ?? []).reduce(
        (sum, s) => sum + s.score,
        0,
      );
      const max = this.maxGapFor(q);

      for (const trackId of [q.trackId, ...q.extraTrackIds]) {
        const existing = trackScores.get(trackId) ?? {
          earned: 0,
          max: 0,
          trackId,
        };
        trackScores.set(trackId, {
          earned: existing.earned + earned,
          max: existing.max + max,
          trackId,
        });
      }
    }

    const totalEarned = [...trackScores.values()].reduce(
      (s, v) => s + v.earned,
      0,
    );
    const totalMax = [...trackScores.values()].reduce((s, v) => s + v.max, 0);

    // Resolve recommendations via thresholds
    const trackIds = [...trackScores.keys()];
    const thresholds = await this.prisma.auditTrackThreshold.findMany({
      where: { trackId: { in: trackIds } },
      orderBy: { order: 'asc' },
      include: { plan: true },
    });

    const recommendations: Array<{
      trackId: string;
      planId: string | null;
      scorePct: number;
      label: string;
    }> = [];

    for (const [trackId, scores] of trackScores.entries()) {
      if (scores.max === 0) continue;
      const pct = (scores.earned / scores.max) * 100;
      const trackThresholds = thresholds.filter((t) => t.trackId === trackId);
      const match = trackThresholds.find(
        (t) => pct >= t.minScore && pct <= t.maxScore,
      );
      if (match) {
        recommendations.push({
          trackId,
          planId: match.planId ?? null,
          scorePct: pct,
          label: match.label,
        });
      }
    }

    // Persist submission
    const submission = await this.prisma.auditSubmission.create({
      data: {
        name: dto.name,
        email: dto.email,
        company: dto.company,
        role: dto.role,
        teamSize: dto.teamSize,
        phone: dto.phone,
        industry: dto.industry,
        platform: dto.platform,
        painPoint: dto.painPoint,
        budgetBand: dto.budgetBand,
        source: dto.source ?? 'full-audit',
        totalScore: totalEarned,
        maxScore: totalMax,
        answers: {
          // A multi-select question produces one row per selected option.
          create: dto.answers.flatMap((a) =>
            (answerMap.get(a.questionId) ?? []).map((s) => ({
              questionId: a.questionId,
              optionId: s.optionId,
              scoreSnapshot: s.score,
            })),
          ),
        },
        recommendations: {
          create: recommendations.map((r) => ({
            trackId: r.trackId,
            planId: r.planId,
            scorePct: r.scorePct,
            label: r.label,
          })),
        },
      },
      include: {
        recommendations: {
          include: { track: true, plan: true },
        },
      },
    });

    // Fire Make.com webhook async (non-blocking)
    this.fireWebhook(submission).catch(() => {});

    // Send results email async (non-blocking)
    this.sendAuditResultsEmail(submission).catch(() => {});

    return {
      submissionId: submission.id,
      totalScore: totalEarned,
      maxScore: totalMax,
      scorePct: totalMax > 0 ? Math.round((totalEarned / totalMax) * 100) : 0,
      trackScores: Object.fromEntries(
        [...trackScores.entries()].map(([id, v]) => [
          id,
          {
            earned: v.earned,
            max: v.max,
            pct: v.max > 0 ? Math.round((v.earned / v.max) * 100) : 0,
          },
        ]),
      ),
      recommendations: submission.recommendations.map((r) => ({
        track: {
          id: r.track.id,
          title: r.track.title,
          label: r.track.label,
          color: r.track.color,
        },
        plan: r.plan
          ? { id: r.plan.id, name: r.plan.name, price: r.plan.price }
          : null,
        scorePct: Math.round(r.scorePct),
        label: r.label,
      })),
    };
  }

  private async fireWebhook(submission: AuditSubmissionWithRecommendations) {
    const webhookUrl = process.env.MAKECOM_WEBHOOK_URL;
    if (!webhookUrl) return;

    const payload = {
      submissionId: submission.id,
      lead: {
        name: submission.name,
        email: submission.email,
        company: submission.company,
        role: submission.role,
        teamSize: submission.teamSize,
        phone: submission.phone,
        industry: submission.industry,
        platform: submission.platform,
        painPoint: submission.painPoint,
      },
      totalScore: submission.totalScore,
      maxScore: submission.maxScore,
      scorePct:
        submission.maxScore > 0
          ? Math.round((submission.totalScore / submission.maxScore) * 100)
          : 0,
      recommendations: submission.recommendations.map((r) => ({
        track: r.track?.title,
        plan: r.plan?.name ?? null,
        scorePct: Math.round(r.scorePct),
        label: r.label,
      })),
      submittedAt: submission.createdAt,
    };

    try {
      await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      await this.prisma.auditSubmission.update({
        where: { id: submission.id },
        data: { webhookFired: true },
      });
    } catch {
      // Webhook failure is silent — submission is already saved
    }
  }

  private async sendAuditResultsEmail(
    submission: AuditSubmissionWithRecommendations,
  ) {
    const scorePct =
      submission.maxScore > 0
        ? Math.round((submission.totalScore / submission.maxScore) * 100)
        : 0;

    // scorePct is a gap score: higher means more exposure, less active management.
    const band =
      scorePct >= 70
        ? { label: 'Critical — Immediate Action Required', color: '#dc2626' }
        : scorePct >= 50
          ? { label: 'At Risk — Significant Gaps Present', color: '#d97706' }
          : scorePct >= 25
            ? {
                label: 'Developing — Foundational Gaps Remain',
                color: '#2563eb',
              }
            : { label: 'Managed — Continue Strengthening', color: '#16a34a' };

    const escapeHtml = (value: string | null | undefined) =>
      String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const safeName = escapeHtml(submission.name);
    const trimmedCompany = submission.company?.trim();
    const companyClause = trimmedCompany
      ? ` for <strong>${escapeHtml(trimmedCompany)}</strong>`
      : '';
    const frontendUrl = primaryFrontendUrl();

    const recsHtml =
      submission.recommendations.length > 0
        ? submission.recommendations
            .map(
              (r) => `
              <tr>
                <td style="padding:10px 16px;border-bottom:1px solid #f1f5f9;font-weight:600;font-size:14px;">${escapeHtml(r.track?.title ?? '')}</td>
                <td style="padding:10px 16px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#64748b;">${escapeHtml(r.label)} · ${Math.round(r.scorePct)}%</td>
                <td style="padding:10px 16px;border-bottom:1px solid #f1f5f9;font-size:13px;font-weight:600;">${r.plan ? escapeHtml(r.plan.name) : '—'}</td>
              </tr>`,
            )
            .join('')
        : `<tr><td colspan="3" style="padding:12px 16px;color:#94a3b8;font-size:13px;">No specific recommendations generated — please contact us for a tailored review.</td></tr>`;

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:32px 0;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">

        <!-- Header -->
        <tr>
          <td style="background:#0d0203;padding:32px 40px;text-align:center;">
            <p style="margin:0;color:#94a3b8;font-size:11px;font-weight:700;letter-spacing:3px;text-transform:uppercase;">STAXIS by ZDT</p>
            <h1 style="margin:12px 0 0;color:#ffffff;font-size:26px;font-weight:700;">Your Audit Results Are Ready</h1>
          </td>
        </tr>

        <!-- Score band -->
        <tr>
          <td style="padding:32px 40px 24px;text-align:center;border-bottom:1px solid #f1f5f9;">
            <p style="margin:0 0 8px;color:#64748b;font-size:13px;">Hi ${safeName},</p>
            <div style="font-size:64px;font-weight:800;color:#0d0203;line-height:1;">${scorePct}<span style="font-size:28px;color:#94a3b8;">%</span></div>
            <p style="margin:6px 0 0;color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;">Overall gap score — lower is better</p>
            <div style="display:inline-block;margin-top:12px;padding:6px 16px;border-radius:100px;background:${band.color}20;color:${band.color};font-size:13px;font-weight:700;border:1px solid ${band.color}40;">
              ${band.label}
            </div>
            <p style="margin:16px 0 0;color:#64748b;font-size:14px;line-height:1.6;">
              Based on your responses${companyClause}, here is a summary of your technology audit results.
            </p>
          </td>
        </tr>

        <!-- Recommendations -->
        <tr>
          <td style="padding:24px 40px;">
            <p style="margin:0 0 12px;font-size:14px;font-weight:700;color:#0f172a;text-transform:uppercase;letter-spacing:1px;">Recommended Services</p>
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">
              <thead>
                <tr style="background:#f8fafc;">
                  <th style="padding:10px 16px;text-align:left;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:1px;">Track</th>
                  <th style="padding:10px 16px;text-align:left;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:1px;">Assessment</th>
                  <th style="padding:10px 16px;text-align:left;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:1px;">Plan</th>
                </tr>
              </thead>
              <tbody>${recsHtml}</tbody>
            </table>
          </td>
        </tr>

        <!-- CTA -->
        <tr>
          <td style="padding:0 40px 32px;text-align:center;">
            <p style="margin:0 0 20px;color:#64748b;font-size:14px;line-height:1.6;">
              Ready to address these gaps? Create your account and your recommended plans will be pre-selected for you.
            </p>
            <a href="${frontendUrl}/auth?tab=register"
               style="display:inline-block;background:#0d0203;color:#ffffff;text-decoration:none;padding:12px 32px;border-radius:8px;font-weight:700;font-size:14px;">
              Get Started
            </a>
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:20px 40px;text-align:center;">
            <p style="margin:0;color:#94a3b8;font-size:12px;">STAXIS by ZDT · NDPR Compliant · <a href="${frontendUrl}/privacy" style="color:#94a3b8;">Privacy Policy</a></p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;

    await this.mail.sendMail({
      toEmail: submission.email,
      toName: submission.name,
      subject: `Your STAXIS Business Audit Results — ${scorePct}% Gap Score`,
      html,
    });
  }

  // ─── Admin: Questions ───────────────────────────────────────────────────────

  async getAdminQuestions(trackId?: string) {
    return this.prisma.auditQuestion.findMany({
      where: trackId ? { trackId } : undefined,
      orderBy: [{ trackId: 'asc' }, { order: 'asc' }],
      include: {
        track: { select: { id: true, title: true, label: true, color: true } },
        options: { orderBy: { order: 'asc' } },
      },
    });
  }

  async createQuestion(dto: CreateQuestionDto) {
    return this.prisma.auditQuestion.create({
      data: {
        text: dto.text,
        trackId: dto.trackId,
        riskLevel: dto.riskLevel ?? 'MEDIUM',
        order: dto.order ?? 0,
        isActive: dto.isActive ?? true,
        options: dto.options
          ? {
              create: dto.options.map((o, i) => ({
                text: o.text,
                score: o.score,
                order: o.order ?? i,
              })),
            }
          : undefined,
      },
      include: { options: { orderBy: { order: 'asc' } }, track: true },
    });
  }

  async updateQuestion(id: string, dto: UpdateQuestionDto) {
    await this.findQuestionOrThrow(id);
    return this.prisma.auditQuestion.update({
      where: { id },
      data: dto,
      include: { options: { orderBy: { order: 'asc' } }, track: true },
    });
  }

  async deleteQuestion(id: string) {
    await this.findQuestionOrThrow(id);
    await this.prisma.auditQuestion.delete({ where: { id } });
    return { message: 'Question deleted' };
  }

  async bulkImportQuestions(dto: BulkImportQuestionsDto) {
    const created = await Promise.all(
      dto.questions.map((q, i) =>
        this.prisma.auditQuestion.create({
          data: {
            text: q.text,
            trackId: q.trackId,
            riskLevel: q.riskLevel ?? 'MEDIUM',
            order: q.order ?? i,
            isActive: q.isActive ?? true,
            options: q.options
              ? {
                  create: q.options.map((o, j) => ({
                    text: o.text,
                    score: o.score,
                    order: o.order ?? j,
                  })),
                }
              : undefined,
          },
          include: { options: { orderBy: { order: 'asc' } }, track: true },
        }),
      ),
    );
    return { imported: created.length, questions: created };
  }

  async duplicateQuestion(id: string) {
    const original = await this.prisma.auditQuestion.findUnique({
      where: { id },
      include: { options: { orderBy: { order: 'asc' } } },
    });
    if (!original) throw new NotFoundException('Question not found');

    return this.prisma.auditQuestion.create({
      data: {
        text: `Copy of ${original.text}`,
        trackId: original.trackId,
        riskLevel: original.riskLevel,
        order: original.order + 1,
        isActive: false,
        options: {
          create: original.options.map((o) => ({
            text: o.text,
            score: o.score,
            order: o.order,
          })),
        },
      },
      include: { options: { orderBy: { order: 'asc' } }, track: true },
    });
  }

  async reorderQuestions(dto: ReorderQuestionsDto) {
    await Promise.all(
      dto.items.map((item) =>
        this.prisma.auditQuestion.update({
          where: { id: item.id },
          data: { order: item.order },
        }),
      ),
    );
    return { message: 'Questions reordered' };
  }

  // ─── Admin: Options ─────────────────────────────────────────────────────────

  async createOption(questionId: string, dto: CreateOptionDto) {
    await this.findQuestionOrThrow(questionId);
    return this.prisma.auditOption.create({
      data: {
        questionId,
        text: dto.text,
        score: dto.score,
        order: dto.order ?? 0,
      },
    });
  }

  async updateOption(
    questionId: string,
    optionId: string,
    dto: UpdateOptionDto,
  ) {
    await this.findOptionOrThrow(questionId, optionId);
    return this.prisma.auditOption.update({
      where: { id: optionId },
      data: dto,
    });
  }

  async deleteOption(questionId: string, optionId: string) {
    await this.findOptionOrThrow(questionId, optionId);
    await this.prisma.auditOption.delete({ where: { id: optionId } });
    return { message: 'Option deleted' };
  }

  // ─── Admin: Thresholds ──────────────────────────────────────────────────────

  async getAllThresholds() {
    return this.prisma.auditTrackThreshold.findMany({
      orderBy: [{ trackId: 'asc' }, { order: 'asc' }],
      include: {
        track: { select: { id: true, title: true, label: true, color: true } },
        plan: { select: { id: true, name: true, price: true } },
      },
    });
  }

  async getThresholds(trackId: string) {
    return this.prisma.auditTrackThreshold.findMany({
      where: { trackId },
      orderBy: { order: 'asc' },
      include: { plan: { select: { id: true, name: true, price: true } } },
    });
  }

  async createThreshold(dto: CreateThresholdDto) {
    return this.prisma.auditTrackThreshold.create({ data: dto });
  }

  async updateThreshold(id: string, dto: UpdateThresholdDto) {
    return this.prisma.auditTrackThreshold.update({ where: { id }, data: dto });
  }

  async deleteThreshold(id: string) {
    await this.prisma.auditTrackThreshold.delete({ where: { id } });
    return { message: 'Threshold deleted' };
  }

  // ─── Admin: Submissions ─────────────────────────────────────────────────────

  async getSubmissions(search?: string, status?: FollowUpStatus) {
    return this.prisma.auditSubmission.findMany({
      where: {
        ...(search && {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { email: { contains: search, mode: 'insensitive' } },
            { company: { contains: search, mode: 'insensitive' } },
          ],
        }),
        ...(status && { followUpStatus: status }),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        recommendations: {
          include: {
            track: {
              select: { id: true, title: true, label: true, color: true },
            },
            plan: { select: { id: true, name: true } },
          },
        },
      },
    });
  }

  async getSubmissionDetail(id: string) {
    const submission = await this.prisma.auditSubmission.findUnique({
      where: { id },
      include: {
        answers: {
          include: {
            question: {
              include: {
                track: {
                  select: { id: true, title: true, label: true, color: true },
                },
              },
            },
            option: true,
          },
        },
        recommendations: {
          include: {
            track: {
              select: { id: true, title: true, label: true, color: true },
            },
            plan: { select: { id: true, name: true, price: true } },
          },
        },
      },
    });
    if (!submission) throw new NotFoundException('Submission not found');
    return submission;
  }

  async updateFollowUp(id: string, status: FollowUpStatus, notes?: string) {
    return this.prisma.auditSubmission.update({
      where: { id },
      data: {
        followUpStatus: status,
        ...(notes !== undefined && { followUpNotes: notes }),
      },
    });
  }

  async exportSubmissionsCsv(): Promise<string> {
    const submissions = await this.prisma.auditSubmission.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        recommendations: {
          include: {
            track: { select: { title: true } },
            plan: { select: { name: true } },
          },
        },
      },
    });

    const escape = (v: string | null | undefined) => {
      if (v == null) return '';
      const raw = String(v);
      const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      const s = neutralized.replace(/"/g, '""');
      return /[,"\n\r]/.test(s) ? `"${s}"` : s;
    };

    const headers = [
      'Name',
      'Email',
      'Company',
      'Role',
      'Team Size',
      'Phone',
      'Industry',
      'Pain Point',
      'Score',
      'Max Score',
      'Score %',
      'Follow Up Status',
      'Recommendations',
      'Submitted At',
    ];

    const rows = submissions.map((s) => {
      const scorePct =
        s.maxScore > 0 ? Math.round((s.totalScore / s.maxScore) * 100) : 0;
      const recs = s.recommendations
        .map(
          (r) => `${r.track?.title ?? ''}${r.plan ? ` → ${r.plan.name}` : ''}`,
        )
        .join(' | ');
      return [
        s.name,
        s.email,
        s.company,
        s.role,
        s.teamSize,
        s.phone ?? '',
        s.industry ?? '',
        s.painPoint ?? '',
        String(s.totalScore),
        String(s.maxScore),
        `${scorePct}%`,
        s.followUpStatus,
        recs,
        new Date(s.createdAt).toISOString(),
      ]
        .map(escape)
        .join(',');
    });

    return [headers.join(','), ...rows].join('\r\n');
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private async findQuestionOrThrow(id: string) {
    const q = await this.prisma.auditQuestion.findUnique({ where: { id } });
    if (!q) throw new NotFoundException('Question not found');
    return q;
  }

  private async findOptionOrThrow(questionId: string, optionId: string) {
    const o = await this.prisma.auditOption.findFirst({
      where: { id: optionId, questionId },
    });
    if (!o) throw new NotFoundException('Option not found');
    return o;
  }
}
