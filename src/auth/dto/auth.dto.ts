import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterDto {
  @IsEmail() email: string;
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsString() @MinLength(10) @MaxLength(128) password: string;
  @IsString() @MinLength(2) @MaxLength(100) organizationName: string;
}

export class LoginDto {
  @IsEmail() email: string;
  @IsString() password: string;
}

export class ForgotPasswordDto {
  @IsEmail() email: string;
}

export class ResetPasswordDto {
  @IsString() @MinLength(16) @MaxLength(256) token: string;
  @IsString() @MinLength(10) @MaxLength(128) newPassword: string;
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */