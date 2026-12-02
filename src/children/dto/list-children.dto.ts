import { IsIn, IsOptional } from 'class-validator';

export class ListChildrenDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  archived?: 'true' | 'false';
}
