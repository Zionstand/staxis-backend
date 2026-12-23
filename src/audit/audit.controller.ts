import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { AuditService } from './audit.service';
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
import { Throttle } from '@nestjs/throttler';
import { Public } from 'src/decorators/public.decorator';
import { SkipSubscriptionCheck } from 'src/decorators/skip-subscription.decorator';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { AdminGuard } from 'src/guards/admin.guard';
import { PositionGuard } from 'src/auth/guards/position.guard';
import { RequirePosition } from 'src/decorators/require-position.decorator';
import { FollowUpStatus } from 'generated/prisma/enums';

@Controller('audit')
export class AuditController {
  constructor(private auditService: AuditService) {}

  // ─── Public ───────────────────────────────────────────────────────────────

  @Public()
  @Get('questions/public')
  getPublicQuestions() {
    return this.auditService.getPublicQuestions();
  }

  @Public()
  @SkipSubscriptionCheck()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('submit')
  @HttpCode(HttpStatus.CREATED)
  submitAudit(@Body() dto: SubmitAuditDto) {
    return this.auditService.submitAudit(dto);
  }

  // ─── Admin: Questions ─────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Get('questions')
  getAdminQuestions(@Query('trackId') trackId?: string) {
    return this.auditService.getAdminQuestions(trackId);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Post('questions')
  @HttpCode(HttpStatus.CREATED)
  createQuestion(@Body() dto: CreateQuestionDto) {
    return this.auditService.createQuestion(dto);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Post('questions/bulk')
  @HttpCode(HttpStatus.CREATED)
  bulkImportQuestions(@Body() dto: BulkImportQuestionsDto) {
    return this.auditService.bulkImportQuestions(dto);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Post('questions/:id/duplicate')
  @HttpCode(HttpStatus.CREATED)
  duplicateQuestion(@Param('id') id: string) {
    return this.auditService.duplicateQuestion(id);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Patch('questions/reorder')
  reorderQuestions(@Body() dto: ReorderQuestionsDto) {
    return this.auditService.reorderQuestions(dto);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Patch('questions/:id')
  updateQuestion(@Param('id') id: string, @Body() dto: UpdateQuestionDto) {
    return this.auditService.updateQuestion(id, dto);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Delete('questions/:id')
  deleteQuestion(@Param('id') id: string) {
    return this.auditService.deleteQuestion(id);
  }

  // ─── Admin: Options ───────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Post('questions/:questionId/options')
  @HttpCode(HttpStatus.CREATED)
  createOption(
    @Param('questionId') questionId: string,
    @Body() dto: CreateOptionDto,
  ) {
    return this.auditService.createOption(questionId, dto);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Patch('questions/:questionId/options/:optionId')
  updateOption(
    @Param('questionId') questionId: string,
    @Param('optionId') optionId: string,
    @Body() dto: UpdateOptionDto,
  ) {
    return this.auditService.updateOption(questionId, optionId, dto);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Delete('questions/:questionId/options/:optionId')
  deleteOption(
    @Param('questionId') questionId: string,
    @Param('optionId') optionId: string,
  ) {
    return this.auditService.deleteOption(questionId, optionId);
  }

  // ─── Admin: Thresholds ────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Get('thresholds')
  getAllThresholds() {
    return this.auditService.getAllThresholds();
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Get('thresholds/:trackId')
  getThresholds(@Param('trackId') trackId: string) {
    return this.auditService.getThresholds(trackId);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Post('thresholds')
  @HttpCode(HttpStatus.CREATED)
  createThreshold(@Body() dto: CreateThresholdDto) {
    return this.auditService.createThreshold(dto);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Patch('thresholds/:id')
  updateThreshold(@Param('id') id: string, @Body() dto: UpdateThresholdDto) {
    return this.auditService.updateThreshold(id, dto);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Delete('thresholds/:id')
  deleteThreshold(@Param('id') id: string) {
    return this.auditService.deleteThreshold(id);
  }

  // ─── Admin: Submissions ───────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Get('submissions')
  getSubmissions(
    @Query('search') search?: string,
    @Query('status') status?: FollowUpStatus,
  ) {
    return this.auditService.getSubmissions(search, status);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Get('submissions/export')
  async exportSubmissions(@Res() res: Response) {
    const csv = await this.auditService.exportSubmissionsCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="audit-submissions-${Date.now()}.csv"`,
    );
    res.send(csv);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Get('submissions/:id')
  getSubmissionDetail(@Param('id') id: string) {
    return this.auditService.getSubmissionDetail(id);
  }

  @UseGuards(JwtAuthGuard, AdminGuard, PositionGuard)
  @RequirePosition('SUPER_ADMIN', 'ADMIN')
  @Patch('submissions/:id/follow-up')
  updateFollowUp(
    @Param('id') id: string,
    @Body('status') status: FollowUpStatus,
    @Body('notes') notes?: string,
  ) {
    return this.auditService.updateFollowUp(id, status, notes);
  }
}
