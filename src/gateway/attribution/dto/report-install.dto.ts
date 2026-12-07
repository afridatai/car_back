import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNotEmpty, IsNumber, IsString } from 'class-validator';

/**
 * Payload sent once on mobile app first launch from Google Play Install Referrer.
 */
export class ReportInstallDto {
  @ApiProperty({
    description:
      'Exact installReferrer string from Google Play Install Referrer API',
    example:
      'utm_source=zomagebeya&utm_medium=referral&utm_campaign=wheegr1sus',
  })
  @IsString()
  @IsNotEmpty()
  referrer_url: string;

  @ApiProperty({
    description:
      'installBeginTimestampSeconds from Google Play Install Referrer API',
    example: 1789600000,
  })
  @Type(() => Number)
  @IsNumber()
  install_begin_timestamp: number;
}
