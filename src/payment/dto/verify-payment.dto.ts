import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
} from 'class-validator';

export class VerifyPaymentDto {
  @IsString()
  reference: string;

  @IsArray()
  @IsString({ each: true })
  selectedPlans: string[];

  @IsNumber()
  amount: number;

  @IsOptional()
  @IsBoolean()
  isBundle?: boolean;

  @IsOptional()
  @IsNumber()
  discountAmount?: number;

  @IsOptional()
  @IsString()
  billingCycle?: string; // 'monthly' | 'quarterly' | 'annually'

  /**
   * How `selectedPlans` combines with what the company already has.
   *
   * 'replace' (default) — the payload is the complete new subscription. This is
   * what onboarding and /billing/renew send: the customer saw every track and
   * deselecting a plan there must actually drop it.
   *
   * 'merge' — the payload is an addition. Used by the marketing checkout, where
   * the customer only ever saw one track's plans and must not lose the others by
   * buying one. A new plan displaces an existing plan from the same track.
   */
  @IsOptional()
  @IsIn(['replace', 'merge'])
  mode?: 'replace' | 'merge';
}
