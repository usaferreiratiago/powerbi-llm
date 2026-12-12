import { IsEmail, IsEnum } from 'class-validator';
import { Role } from '../../generated/prisma/enums';

export class AddMemberDto {
  @IsEmail() email: string;
  @IsEnum(Role) role: Role;
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */