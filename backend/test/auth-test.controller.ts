import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Public } from '../src/modules/auth/decorators/public.decorator';
import { Roles } from '../src/modules/auth/decorators/roles.decorator';
import { CurrentUser } from '../src/modules/auth/decorators/current-user.decorator';
import type { AuthUser } from '../src/modules/auth/auth.types';

@Controller('test')
export class AuthTestController {
  @Get('auth-public')
  @Public()
  @ApiOperation({ summary: 'Public test route' })
  @ApiOkResponse({ description: 'Public test route' })
  public(): { ok: true } {
    return { ok: true };
  }

  @Get('auth-protected')
  @ApiOperation({ summary: 'Protected test route that defaults to deny' })
  @ApiOkResponse({ description: 'Protected test route' })
  protected(@CurrentUser() user: AuthUser): { userId: string } {
    return { userId: user.id };
  }

  @Get('auth-admin')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Admin-only test route' })
  @ApiOkResponse({ description: 'Admin-only test route' })
  admin(@CurrentUser() user: AuthUser): { userId: string } {
    return { userId: user.id };
  }

  @Get('auth-user')
  @Roles('USER')
  @ApiOperation({ summary: 'User-only test route' })
  @ApiOkResponse({ description: 'User-only test route' })
  user(@CurrentUser() user: AuthUser): { userId: string } {
    return { userId: user.id };
  }

  @Get('auth-both')
  @Roles('USER', 'ADMIN')
  @ApiOperation({ summary: 'Test route for both USER and ADMIN roles' })
  @ApiOkResponse({ description: 'Test route for both roles' })
  both(@CurrentUser() user: AuthUser): { userId: string } {
    return { userId: user.id };
  }
}
