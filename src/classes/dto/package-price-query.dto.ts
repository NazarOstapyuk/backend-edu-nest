import { IsDateString, IsUUID } from 'class-validator';

export class PackagePriceQueryDto {
  @IsUUID('4')
  directionId: string;

  @IsUUID('4')
  tariffId: string;

  @IsDateString()
  date: string;
}
