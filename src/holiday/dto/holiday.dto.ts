import {
  IsBoolean,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class UpdateHolidayCampaignDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(150) subject?: string;
  @IsOptional() @IsString() @MinLength(10) @MaxLength(20000) content?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(300) inAppMessage?: string;
  @IsOptional() @IsInt() @Min(0) @Max(7) daysBefore?: number;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

export class SetHolidayDateDto {
  @IsUUID() campaignId: string;
  // YYYY-MM-DD, the calendar date of the holiday in Nigeria.
  @IsISO8601({ strict: true }) @MaxLength(10) date: string;
}
