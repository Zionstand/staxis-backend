import {
  IsString,
  IsOptional,
  IsInt,
  IsBoolean,
  IsEnum,
  IsArray,
  ValidateNested,
  IsUUID,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { RiskLevel } from 'generated/prisma/enums';

export class CreateOptionDto {
  @IsString()
  text: string;

  @IsOptional()
  @IsString()
  helpText?: string;

  // Gap points: higher means more exposure, less active management.
  @IsInt()
  @Min(0)
  score: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  tier?: number;

  @IsOptional()
  @IsInt()
  order?: number;
}

export class UpdateOptionDto {
  @IsOptional()
  @IsString()
  text?: string;

  @IsOptional()
  @IsString()
  helpText?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  score?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  tier?: number;

  @IsOptional()
  @IsInt()
  order?: number;
}

export class CreateQuestionDto {
  @IsString()
  text: string;

  @IsOptional()
  @IsString()
  key?: string;

  @IsOptional()
  @IsString()
  helpText?: string;

  @IsUUID()
  trackId: string;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  extraTrackIds?: string[];

  @IsOptional()
  @IsBoolean()
  isMultiSelect?: boolean;

  @IsOptional()
  @IsEnum(RiskLevel)
  riskLevel?: RiskLevel;

  @IsOptional()
  @IsInt()
  order?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateOptionDto)
  options?: CreateOptionDto[];
}

export class UpdateQuestionDto {
  @IsOptional()
  @IsString()
  text?: string;

  @IsOptional()
  @IsString()
  key?: string;

  @IsOptional()
  @IsString()
  helpText?: string;

  @IsOptional()
  @IsUUID()
  trackId?: string;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  extraTrackIds?: string[];

  @IsOptional()
  @IsBoolean()
  isMultiSelect?: boolean;

  @IsOptional()
  @IsEnum(RiskLevel)
  riskLevel?: RiskLevel;

  @IsOptional()
  @IsInt()
  order?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ReorderItemDto {
  @IsUUID()
  id: string;

  @IsInt()
  order: number;
}

export class ReorderQuestionsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReorderItemDto)
  items: ReorderItemDto[];
}

export class BulkImportQuestionsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateQuestionDto)
  questions: CreateQuestionDto[];
}
