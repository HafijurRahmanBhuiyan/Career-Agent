import { Body, Controller, Get, Header, HttpCode, Put } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { ReplaceProfileDto } from './dto/profile.dto';
import { ProfileResponseDto } from './dto/profile-response.dto';
import { ProfileService } from './profile.service';

@ApiTags('profile')
@ApiCookieAuth('sessionCookie')
@Controller('profile')
export class ProfileController {
  constructor(private readonly profiles: ProfileService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "Return the caller's career profile" })
  @ApiOkResponse({ type: ProfileResponseDto })
  @ApiExtraModels(ErrorResponseDto)
  @ApiResponse({ status: 401, description: 'No valid session' })
  get(@CurrentUser() user: AuthUser): Promise<ProfileResponseDto> {
    return this.profiles.getProfile(user.id);
  }

  @Put()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "Replace the caller's career profile atomically" })
  @ApiHeader({
    name: 'Origin',
    required: true,
    description: 'Must exactly equal WEB_ORIGIN.',
  })
  @ApiHeader({
    name: 'X-CSRF-Token',
    required: true,
    description: 'CSRF token returned by /auth/google or /auth/me.',
  })
  @ApiOkResponse({ type: ProfileResponseDto })
  @ApiExtraModels(ErrorResponseDto)
  @ApiResponse({ status: 400, description: 'Validation failed' })
  @ApiResponse({ status: 401, description: 'No valid session' })
  @ApiResponse({ status: 403, description: 'Origin or CSRF check failed' })
  @ApiResponse({ status: 409, description: 'Profile version conflict' })
  replace(
    @CurrentUser() user: AuthUser,
    @Body() body: ReplaceProfileDto,
  ): Promise<ProfileResponseDto> {
    return this.profiles.replaceProfile(user.id, body);
  }
}
