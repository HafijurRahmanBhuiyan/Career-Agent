import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsString, Min } from 'class-validator';
import { Public } from '../src/modules/auth/decorators/public.decorator';

export class ValidationTestDto {
  @ApiProperty({ example: 'Ada' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiProperty({ example: 30 })
  @IsInt()
  @Min(1)
  age!: number;
}

@Controller('test')
@Public()
export class ValidationTestController {
  @Get('ping')
  ping(): { ok: true } {
    return { ok: true };
  }

  @Post('validate')
  validate(@Body() dto: ValidationTestDto): ValidationTestDto {
    return dto;
  }

  @Get('boom')
  boom(): never {
    throw new Error('internal secret /private/path');
  }
}
