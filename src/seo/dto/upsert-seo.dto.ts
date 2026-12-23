import {
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  ValidateIf,
} from 'class-validator';

export class UpsertSeoDto {
  @IsOptional()
  @IsString()
  pageLabel?: string;

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  keywords?: string[];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  ogTitle?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  ogDescription?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  ogImage?: string | null;

  @IsOptional()
  @IsString()
  twitterCard?: string;

  @IsOptional()
  @IsBoolean()
  noIndex?: boolean;
}
