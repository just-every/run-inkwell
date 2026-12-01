import type { OperatorAuth } from './index.mjs';

export const SCIM_SETTINGS: '/auth/settings/scim';
export const SCIM_USERS: '/scim/v2/Users';
export function scimSettingsResponse(request: Request, auth: OperatorAuth): Promise<Response>;
export function scimUsersResponse(request: Request, auth: OperatorAuth): Promise<Response>;
