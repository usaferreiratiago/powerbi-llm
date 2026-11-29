import { PartialType } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { SourceType } from '../../generated/prisma/enums';

export class CreateSemanticModelDto {
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsEnum(SourceType) sourceType?: SourceType;
}
export class UpdateSemanticModelDto extends PartialType(CreateSemanticModelDto) {}
