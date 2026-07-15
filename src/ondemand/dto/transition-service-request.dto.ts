import { IsEnum, IsOptional, IsString } from 'class-validator';
import { ServiceRequestStatus } from 'generated/prisma/enums';

/** Admin action: move a request to the next lifecycle state. */
export class TransitionServiceRequestDto {
  @IsEnum(ServiceRequestStatus)
  status: ServiceRequestStatus;

  @IsOptional()
  @IsString()
  note?: string;
}
