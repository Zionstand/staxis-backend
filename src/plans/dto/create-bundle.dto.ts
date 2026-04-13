import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ArrayMinSize,
} from 'class-validator';

export class CreateBundleDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsString()
  groupLabel: string;

  @IsString()
  groupTitle: string;

  @IsOptional()
  @IsString()
  groupDesc?: string;

  /** "table" renders a comparison table; "card" renders full-width cards */
  @IsOptional()
  @IsString()
  layout?: string;

  /** Ordered list of plan IDs — minimum 2 */
  @IsArray()
  @ArrayMinSize(2)
  @IsString({ each: true })
  planIds: string[];

  @IsNumber()
  bundlePrice: number;

  @IsOptional()
  @IsBoolean()
  highlight?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
