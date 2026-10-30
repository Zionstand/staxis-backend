import { PartialType } from '@nestjs/mapped-types';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

export const WORK_MODES = ['ONSITE', 'HYBRID', 'REMOTE'] as const;
export const EMPLOYMENT_TYPES = [
  'FULL_TIME',
  'PART_TIME',
  'CONTRACT',
  'INTERNSHIP',
] as const;

export class CreateJobOpeningDto {
  @IsString() @MinLength(3) @MaxLength(120) title: string;
  @IsString() @MinLength(2) @MaxLength(80) department: string;
  @IsString() @MinLength(2) @MaxLength(80) location: string;

  @IsOptional() @IsIn(WORK_MODES) workMode?: (typeof WORK_MODES)[number];
  @IsOptional()
  @IsIn(EMPLOYMENT_TYPES)
  employmentType?: (typeof EMPLOYMENT_TYPES)[number];

  @IsString() @MinLength(10) @MaxLength(300) summary: string;
  @IsString() @MinLength(20) @MaxLength(10000) description: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  responsibilities?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  requirements?: string[];

  // null clears it; the page then uses the company's support address.
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsEmail()
  @MaxLength(254)
  applyEmail?: string | null;

  // A role stops showing after this date. null clears it.
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  closesAt?: string | null;
}

export class UpdateJobOpeningDto extends PartialType(CreateJobOpeningDto) {}
