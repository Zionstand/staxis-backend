import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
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
