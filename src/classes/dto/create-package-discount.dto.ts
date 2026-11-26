import { PackageDiscountType } from '@prisma/client';
import {
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { AMOUNT_PATTERN } from '../../finance/finance-calc';

export class CreatePackageDiscountDto {
  @IsOptional()
  @IsUUID('4')
  directionId?: string | null;

  @IsOptional()
  @IsUUID('4')
  tariffId?: string | null;

  @IsEnum(PackageDiscountType)
  type: PackageDiscountType;

  @IsString()
  @Matches(AMOUNT_PATTERN)
  value: string;

  @IsDateString()
  validFrom: string;

  @IsOptional()
  @IsDateString()
  validTo?: string | null;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(500)
  reason: string;
}
