import {
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MinLength,
  ArrayMinSize,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class AttachmentDto {
  @IsString()
  filename: string;

  @IsString()
  contentType: string;

  @IsString()
  base64Content: string;
}

export class CreateBroadcastDto {
  @IsString()
  @MinLength(5)
  subject: string;

  @IsString()
  @MinLength(10)
  content: string; // HTML from TipTap

  @IsArray()
  @IsUUID('4', { each: true })
  @ArrayMinSize(1)
  recipientIds: string[];

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  targetTrackIds?: string[];

  @IsOptional()
  @IsBoolean()
  includeOnDemand?: boolean;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AttachmentDto)
  attachments?: AttachmentDto[];
}
