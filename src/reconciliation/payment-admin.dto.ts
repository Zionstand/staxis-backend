import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class PaymentLedgerQuery {
  @IsOptional()
  @IsIn([
    'all',
    'Pending',
    'Paid',
    'Failed',
    'Replaced',
    'Resolved',
    'Hidden',
    'Review',
    'AwaitingTransfer',
    'Cancelled',
    'Expired',
  ])
  status?: string;
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page = 1;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 25;
}
