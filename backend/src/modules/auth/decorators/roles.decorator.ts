import { SetMetadata } from '@nestjs/common';
import type { AuthUserRole } from '../auth.types';

export const ROLES_KEY = 'auth:roles';

export const Roles = (...roles: AuthUserRole[]) => SetMetadata(ROLES_KEY, roles);
