import { Transform } from 'class-transformer';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';

export class ResolvePaymentDto {
  @IsIn(['CUSTOMER_DECLINED', 'CUSTOMER_MISTAKE', 'FAILED'])
  reason: 'CUSTOMER_DECLINED' | 'CUSTOMER_MISTAKE' | 'FAILED';

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note: string;
}
