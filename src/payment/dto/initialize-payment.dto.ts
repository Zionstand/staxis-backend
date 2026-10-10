import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsString,
} from 'class-validator';

export class InitializePaymentDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  selectedPlans: string[];

  @IsIn(['monthly', 'quarterly', 'annually'])
  billingCycle: 'monthly' | 'quarterly' | 'annually';
}
