import { IsEmail, IsIn, IsInt, IsOptional } from 'class-validator';
import { Type } from 'class-transformer';
import { CAMPAIGN, type Campaign } from '../reengagement.constants';

export class SendSampleDto {
  /** The only address a sample is ever delivered to. */
  @IsEmail()
  to: string;

  /** Omit to receive every campaign. */
  @IsOptional()
  @IsIn(Object.values(CAMPAIGN))
  campaign?: Campaign;

  /** Omit to receive every step of the selected campaign(s). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  step?: number;
}
