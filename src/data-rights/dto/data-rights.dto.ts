import { DataRequestType } from 'generated/prisma/enums';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateDataRequestDto {
  @IsEmail() @MaxLength(254) email: string;
  @IsEnum(DataRequestType) type: DataRequestType;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class CloseDataRequestDto {
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}
