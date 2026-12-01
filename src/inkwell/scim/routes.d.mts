import type { AuthConfig, OperatorAuth } from '../../modules/operator-auth/index.mjs';

export const SCIM_SETTINGS: '/auth/settings/scim';
export const SCIM_USERS: '/scim/v2/Users';
interface AccountsOptions { db: D1Database; config: AuthConfig }
export function scimSettingsResponse(request: Request, options: AccountsOptions & { auth: OperatorAuth }): Promise<Response>;
export function scimUsersResponse(request: Request, options: AccountsOptions): Promise<Response>;
