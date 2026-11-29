import { PartialType } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateGlossaryTermDto {
  @IsString() @MinLength(1) @MaxLength(200) term: string;
  @IsString() @MinLength(1) @MaxLength(4000) definition: string;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) synonyms?: string[];
}
export class UpdateGlossaryTermDto extends PartialType(CreateGlossaryTermDto) {}
