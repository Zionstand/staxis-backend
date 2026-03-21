import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { Priority, TicketStatus } from 'generated/prisma/enums';

export class CreateTicketDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  subject: string;

  @IsString()
  @IsNotEmpty()
  description: string;

  @IsEnum(['GENERAL', 'BILLING', 'TECHNICAL', 'FEATURE_REQUEST'])
  @IsOptional()
  category?: string;

  @IsEnum(Priority)
  @IsOptional()
  priority?: Priority;
}

export class ReplyTicketDto {
  @IsString()
  @IsNotEmpty()
  body: string;

  /** Admin-only: marks message as internal note */
  @IsOptional()
  isInternal?: boolean;
}

export class UpdateTicketStatusDto {
  @IsEnum(TicketStatus)
  status: TicketStatus;

  @IsString()
  @IsOptional()
  assignedToId?: string;
}
