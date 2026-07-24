import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { ServiceOrderStatus } from 'generated/prisma/enums';

class OrderItemInput {
  @IsString()
  taskId: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  quantity?: number;
}

export class CreateOrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => OrderItemInput)
  items: OrderItemInput[];

  // Guest buyer contact — required for unauthenticated checkout, ignored when a
  // session is present. Enforced in the service, not here, so one DTO serves both.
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

export class PayOrderDto {
  @IsString()
  reference: string;
}

export class TransitionOrderDto {
  @IsEnum(ServiceOrderStatus)
  status: ServiceOrderStatus;

  @IsOptional()
  @IsString()
  note?: string;
}
