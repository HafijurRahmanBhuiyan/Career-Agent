import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { AuthGuard } from './guards/auth.guard';
import { AuthController } from './auth.controller';
import { AuthRateLimiter } from './auth-rate-limiter';
import { AuthService } from './auth.service';
import { AuditService } from './audit.service';
import { GOOGLE_TOKEN_VERIFIER, GoogleTokenVerifierService } from './google-token-verifier';
import { NonceService } from './nonce.service';
import { SessionService } from './session.service';

@Global()
@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    AuditService,
    AuthRateLimiter,
    FixedWindowLimiter,
    GoogleTokenVerifierService,
    NonceService,
    SessionService,
    {
      provide: GOOGLE_TOKEN_VERIFIER,
      useExisting: GoogleTokenVerifierService,
    },
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
  ],
  exports: [FixedWindowLimiter, AuditService],
})
export class AuthModule {}
