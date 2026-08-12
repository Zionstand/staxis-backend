import {
  IsString,
  IsOptional,
  IsNumber,
  IsInt,
  IsUUID,
  Min,
  Max,
} from 'class-validator';

export class CreateThresholdDto {
  @IsUUID()
  trackId: string;

  @IsOptional()
  @IsUUID()
  planId?: string;

  @IsNumber()
  @Min(0)
  @Max(100)
  minScore: number;

  @IsNumber()
  @Min(0)
  @Max(100)
  maxScore: number;

  @IsString()
  label: string;

  @IsOptional()
  @IsInt()
  order?: number;
}

export class UpdateThresholdDto {
  @IsOptional()
  @IsUUID()
  planId?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  minScore?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  maxScore?: number;

  @IsOptional()
  @IsString()
  label?: string;

  @IsOptional()
  @IsInt()
  order?: number;
}
