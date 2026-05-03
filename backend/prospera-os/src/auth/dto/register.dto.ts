import {
  IsEmail,
  IsString,
  MinLength,
  MaxLength,
  IsOptional,
  Matches,
} from 'class-validator';

export class RegisterDto {
  @IsEmail({}, { message: 'Please provide a valid e-mail address.' })
  email!: string;

  /**
   * Password rules:
   *  - 8–64 characters
   *  - at least one uppercase letter
   *  - at least one lowercase letter
   *  - at least one digit
   */
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters long.' })
  @MaxLength(64, { message: 'Password must not exceed 64 characters.' })
  @Matches(/(?=.*[A-Z])(?=.*[a-z])(?=.*\d)/, {
    message:
      'Password must contain at least one uppercase letter, one lowercase letter, and one number.',
  })
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}
