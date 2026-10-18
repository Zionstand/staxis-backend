import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsString,
  IsBoolean,
  IsOptional,
} from 'class-validator';

export class InitializePaymentDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  selectedPlans: string[];

  @IsIn(['monthly', 'quarterly', 'annually'])
  billingCycle: 'monthly' | 'quarterly' | 'annually';

  @IsOptional()
  @IsIn(['replace', 'merge'])
  mode?: 'replace' | 'merge';

  @IsOptional()
  @IsString()
  bundleId?: string;

  @IsOptional()
  @IsBoolean()
  autoRenew?: boolean;
}
