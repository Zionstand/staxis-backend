import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CreateTrackDto } from './create-track.dto';
import { CreatePlanDto } from './create-plan.dto';
import { CreateBundleDto } from './create-bundle.dto';

export class UpdateTrackDto extends PartialType(CreateTrackDto) {}

export class UpdatePlanDto extends PartialType(CreatePlanDto) {}

export class UpdateBundleDto extends PartialType(CreateBundleDto) {}

export class ReorderItemDto {
  @IsString()
  id: string;

  @IsInt()
  @Min(0)
  order: number;
}

export class ReorderItemsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReorderItemDto)
  items: ReorderItemDto[];
}

export class CreatePlanFeatureDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;
}

export class UpdatePlanFeatureDto extends PartialType(CreatePlanFeatureDto) {}

export class UpsertPlanFeatureValueDto {
  @IsOptional()
  @IsBoolean()
  included?: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  value?: string | null;
}
