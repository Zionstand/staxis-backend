import { IsString } from 'class-validator';

export class ReconcilePaymentDto {
  @IsString()
  reference: string;
}
