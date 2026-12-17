import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SecretsModule } from '../secrets/secrets.module';
import { GithubController } from './github.controller';
import { GithubService } from './github.service';
import { OAuthConnectionService } from './oauth-connection.service';
import { OAuthFlashService } from './oauth-flash.service';
import { OAuthStateService } from './oauth-state.service';

@Module({
  imports: [AuthModule, SecretsModule],
  controllers: [GithubController],
  providers: [GithubService, OAuthConnectionService, OAuthFlashService, OAuthStateService],
  exports: [OAuthConnectionService, OAuthFlashService, OAuthStateService],
})
export class IntegrationsModule {}
