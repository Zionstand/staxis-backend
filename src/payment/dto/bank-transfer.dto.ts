import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** A client asks to pay a subscription by bank transfer instead of card. */
export class RequestBankTransferDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  selectedPlans: string[];

  @IsIn(['monthly', 'quarterly', 'annually'])
  billingCycle: 'monthly' | 'quarterly' | 'annually';

  @IsOptional()
  @IsString()
  bundleId?: string;
}

/** Staff record that the transfer reached the bank account. */
export class ConfirmBankTransferDto {
  /**
   * The amount that actually arrived, in naira. It must equal the invoice
   * total to the kobo; a short or over payment is not settled here.
   */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amountReceived: number;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note: string;
}

export class CancelBankTransferDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string;
}
