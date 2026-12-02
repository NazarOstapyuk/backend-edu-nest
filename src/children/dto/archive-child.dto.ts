import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ArchiveChildDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
