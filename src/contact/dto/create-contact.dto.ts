import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateContactDto {
  @IsString()
  @MinLength(2, { message: 'Please tell us your name.' })
  @MaxLength(120)
  name: string;

  @IsEmail({}, { message: 'Please enter a valid email address.' })
  email: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  company?: string;

  @IsString()
  @MinLength(10, {
    message: 'Please add a little more detail (min 10 characters).',
  })
  @MaxLength(5000)
  message: string;

  // Cloudflare Turnstile challenge token — verified server-side before we store
  // anything, so bots never reach the inbox. Optional in the type, required in
  // practice (the service rejects a missing/invalid token).
  @IsOptional()
  @IsString()
  turnstileToken?: string;
}
