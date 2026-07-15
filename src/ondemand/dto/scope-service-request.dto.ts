import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { ServicePricingType } from 'generated/prisma/enums';

class QuoteItemDto {
  @IsOptional()
  @IsString()
  taskId?: string;

  @IsString()
  name: string;

  @IsNumber()
  @Min(0)
  unitPrice: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  quantity?: number;
}

/** Admin action: attach a priced quote to a request (moves it to QUOTED). */
export class ScopeServiceRequestDto {
  @IsOptional()
  @IsString()
  scopeNotes?: string;

  @IsOptional()
  @IsEnum(ServicePricingType)
  pricingBasis?: ServicePricingType;

  @IsOptional()
  @IsNumber()
  @Min(0)
  estimatedHours?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuoteItemDto)
  items: QuoteItemDto[];
}
