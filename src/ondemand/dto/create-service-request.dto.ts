import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';

export class CreateServiceRequestDto {
  @IsString()
  @MinLength(5, {
    message: 'Tell us a little about what you need (min 5 characters).',
  })
  summary: string;

  @IsOptional()
  @IsString()
  details?: string;

  @IsOptional()
  @IsBoolean()
  afterHours?: boolean;

  /** Catalogue task ids the requester picked (pre-fills the admin quote). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  taskIds?: string[];

  // Guest contact — required for guest (unauthenticated) submissions; validated
  // in the service so logged-in requests can omit them.
  @IsOptional()
  @IsString()
  guestName?: string;

  @IsOptional()
  @IsEmail()
  guestEmail?: string;

  @IsOptional()
  @IsString()
  guestPhone?: string;

  @IsOptional()
  @IsString()
  guestCompany?: string;
}
