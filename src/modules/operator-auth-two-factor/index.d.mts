import type { AuthConfig, Database, Session } from '../operator-auth/index.mjs';

export type SecondFactor = 'passkey' | 'totp' | 'recovery';
export interface TwoFactor {
  getSession(request: Request): Promise<(Session & { secondFactor?: SecondFactor }) | null>;
  info(request: Request): Promise<{ pending: boolean; sso: boolean; passkeys: boolean; owner: boolean; required: boolean; method: 'passkey' | 'totp' | null; fresh: boolean } | null>;
  act(request: Request, operation: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  protect(request: Request): Promise<Request>;
}
export function createTwoFactor(options: { db: Database; config: AuthConfig; clock?: () => number }): TwoFactor;
