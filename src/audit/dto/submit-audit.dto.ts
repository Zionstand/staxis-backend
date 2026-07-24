import {
  IsString,
  IsEmail,
  IsOptional,
  IsArray,
  ValidateNested,
  IsUUID,
  ArrayNotEmpty,
} from 'class-validator';
import { Type } from 'class-transformer';

export class AuditAnswerDto {
  @IsUUID()
  questionId: string;

  // Multi-select questions send more than one option; single-select sends one.
  @IsArray()
  @ArrayNotEmpty()
  @IsUUID('4', { each: true })
  optionIds: string[];
}

export class SubmitAuditDto {
  @IsString()
  name: string;

  @IsEmail()
  email: string;

  @IsOptional()
  @IsString()
  company?: string;

  @IsOptional()
  @IsString()
  role?: string;

  @IsOptional()
  @IsString()
  teamSize?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  industry?: string;

  @IsOptional()
  @IsString()
  platform?: string;

  @IsOptional()
  @IsString()
  painPoint?: string;

  @IsOptional()
  @IsString()
  budgetBand?: string;

  @IsOptional()
  @IsString()
  source?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AuditAnswerDto)
  answers: AuditAnswerDto[];
}
