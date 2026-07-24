import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { ContactStatus } from 'generated/prisma/enums';

export class UpdateContactStatusDto {
  @IsEnum(ContactStatus)
  status: ContactStatus;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  adminNote?: string;
}
