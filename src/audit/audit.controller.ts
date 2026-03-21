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
} from './dto/question.dto';
import { CreateThresholdDto, UpdateThresholdDto } from './dto/threshold.dto';
import { Public } from 'src/decorators/public.decorator';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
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
  @Post('submit')
  @HttpCode(HttpStatus.CREATED)
  submitAudit(@Body() dto: SubmitAuditDto) {
    return this.auditService.submitAudit(dto);
  }

  // ─── Admin: Questions ─────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @Get('questions')
  getAdminQuestions(@Query('trackId') trackId?: string) {
    return this.auditService.getAdminQuestions(trackId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('questions')
  @HttpCode(HttpStatus.CREATED)
  createQuestion(@Body() dto: CreateQuestionDto) {
    return this.auditService.createQuestion(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('questions/reorder')
  reorderQuestions(@Body() dto: ReorderQuestionsDto) {
    return this.auditService.reorderQuestions(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('questions/:id')
  updateQuestion(@Param('id') id: string, @Body() dto: UpdateQuestionDto) {
    return this.auditService.updateQuestion(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('questions/:id')
  deleteQuestion(@Param('id') id: string) {
    return this.auditService.deleteQuestion(id);
  }

  // ─── Admin: Options ───────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @Post('questions/:questionId/options')
  @HttpCode(HttpStatus.CREATED)
  createOption(@Param('questionId') questionId: string, @Body() dto: CreateOptionDto) {
    return this.auditService.createOption(questionId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('questions/:questionId/options/:optionId')
  updateOption(
    @Param('questionId') questionId: string,
    @Param('optionId') optionId: string,
    @Body() dto: UpdateOptionDto,
  ) {
    return this.auditService.updateOption(questionId, optionId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('questions/:questionId/options/:optionId')
  deleteOption(
    @Param('questionId') questionId: string,
    @Param('optionId') optionId: string,
  ) {
    return this.auditService.deleteOption(questionId, optionId);
  }

  // ─── Admin: Thresholds ────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @Get('thresholds')
  getAllThresholds() {
    return this.auditService.getAllThresholds();
  }

  @UseGuards(JwtAuthGuard)
  @Get('thresholds/:trackId')
  getThresholds(@Param('trackId') trackId: string) {
    return this.auditService.getThresholds(trackId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('thresholds')
  @HttpCode(HttpStatus.CREATED)
  createThreshold(@Body() dto: CreateThresholdDto) {
    return this.auditService.createThreshold(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('thresholds/:id')
  updateThreshold(@Param('id') id: string, @Body() dto: UpdateThresholdDto) {
    return this.auditService.updateThreshold(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('thresholds/:id')
  deleteThreshold(@Param('id') id: string) {
    return this.auditService.deleteThreshold(id);
  }

  // ─── Admin: Submissions ───────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @Get('submissions')
  getSubmissions(
    @Query('search') search?: string,
    @Query('status') status?: FollowUpStatus,
  ) {
    return this.auditService.getSubmissions(search, status);
  }

  @UseGuards(JwtAuthGuard)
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

  @UseGuards(JwtAuthGuard)
  @Get('submissions/:id')
  getSubmissionDetail(@Param('id') id: string) {
    return this.auditService.getSubmissionDetail(id);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('submissions/:id/follow-up')
  updateFollowUp(
    @Param('id') id: string,
    @Body('status') status: FollowUpStatus,
    @Body('notes') notes?: string,
  ) {
    return this.auditService.updateFollowUp(id, status, notes);
  }
}
