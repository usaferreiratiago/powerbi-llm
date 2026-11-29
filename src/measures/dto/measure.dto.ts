import { PartialType } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateMeasureDto {
  @IsString() @MinLength(1) @MaxLength(200) name: string;
  @IsString() @MinLength(1) expression: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsString() @MaxLength(2000) businessDefinition?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) synonyms?: string[];
}
export class UpdateMeasureDto extends PartialType(CreateMeasureDto) {}
