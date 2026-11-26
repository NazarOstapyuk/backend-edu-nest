import { IsUUID } from 'class-validator';

export class ApplyPackageDiscountDto {
  @IsUUID('4')
  packageId: string;
}
