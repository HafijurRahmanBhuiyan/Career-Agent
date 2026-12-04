import { Injectable } from '@nestjs/common';
import { OAuth2Client } from 'google-auth-library';
import { AppConfigService } from '../../config/app-config.service';
import type { GoogleClaims } from './google-claims';

export const GOOGLE_TOKEN_VERIFIER = Symbol('GOOGLE_TOKEN_VERIFIER');

export interface GoogleTokenVerifier {
  verify(credential: string): Promise<GoogleClaims>;
}

@Injectable()
export class GoogleTokenVerifierService implements GoogleTokenVerifier {
  private readonly client: OAuth2Client;
  private readonly audience: string;

  constructor(config: AppConfigService) {
    this.audience = config.googleClientId;
    this.client = new OAuth2Client({ clientId: this.audience });
  }

  async verify(credential: string): Promise<GoogleClaims> {
    const ticket = await this.client.verifyIdToken({
      idToken: credential,
      audience: this.audience,
    });
    const payload = ticket.getPayload();

    if (payload === undefined) {
      throw new Error('Google token payload is missing');
    }

    return {
      sub: payload.sub ?? '',
      email: payload.email ?? '',
      emailVerified: payload.email_verified === true,
      name: payload.name ?? '',
      picture: payload.picture ?? '',
      nonce: payload.nonce ?? '',
      issuer: payload.iss ?? '',
      audience: payload.aud ?? '',
      expiresAt: payload.exp ?? 0,
    };
  }
}
