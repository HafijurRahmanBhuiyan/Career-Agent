import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

const toBool = ({ value }: { value: unknown }) =>
  value === true || value === 'true' ? true : value === false || value === 'false' ? false : value;
const toInt = ({ value }: { value: unknown }) =>
  value === undefined || value === '' ? undefined : Number(value);

export class GmailConnectDto {
  @ApiProperty({ enum: [true] })
  @Transform(toBool)
  @IsBoolean()
  @IsIn([true])
  acknowledgeAiProcessing!: true;
}

export class GmailDisconnectDto {
  @ApiProperty({ required: false, default: true })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  deleteImportedEmails?: boolean;
}

export class GmailListQueryDto {
  @ApiProperty({
    required: false,
    enum: ['INTERVIEW', 'ASSESSMENT', 'OFFER', 'APPLICATION_UPDATE', 'REJECTION', 'OTHER_CAREER'],
  })
  @IsOptional()
  @IsEnum(['INTERVIEW', 'ASSESSMENT', 'OFFER', 'APPLICATION_UPDATE', 'REJECTION', 'OTHER_CAREER'])
  category?:
    'INTERVIEW' | 'ASSESSMENT' | 'OFFER' | 'APPLICATION_UPDATE' | 'REJECTION' | 'OTHER_CAREER';

  @ApiProperty({ required: false })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  needsAction?: boolean;

  @ApiProperty({ required: false })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  handled?: boolean;

  @ApiProperty({ required: false, maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;

  @ApiProperty({ required: false, default: 25 })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class GmailHandledDto {
  @ApiProperty()
  @IsBoolean()
  handled!: boolean;
}
