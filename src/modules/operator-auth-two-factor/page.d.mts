import type { AuthPresentation } from '../operator-auth/index.mjs';
import type { TwoFactor } from './index.mjs';

export function twoFactorResponse(auth: { presentation: AuthPresentation; twoFactor: TwoFactor }, request: Request): Promise<Response | null>;
