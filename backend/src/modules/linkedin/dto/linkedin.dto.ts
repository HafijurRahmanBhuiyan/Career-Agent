import { IsInt, IsString, Min } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class LinkedInContentDto {
  @ApiProperty({ type: String, maxLength: 3000 })
  @IsString()
  content!: string;
}
export class LinkedInVersionDto {
  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  version!: number;
}
export class LinkedInUpdateDto extends LinkedInVersionDto {
  @ApiProperty({ type: String, maxLength: 3000 })
  @IsString()
  content!: string;
}
