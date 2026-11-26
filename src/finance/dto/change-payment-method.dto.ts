import { PaymentMethod } from '@prisma/client';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

export class ChangePaymentMethodDto {
  @IsIn([PaymentMethod.cash, PaymentMethod.bank_transfer, PaymentMethod.card])
  method: PaymentMethod;

  @IsUUID()
  @IsOptional()
  cashDeskId?: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(400)
  reason: string;
}
