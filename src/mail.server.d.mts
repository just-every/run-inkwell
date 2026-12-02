import type { MailSender } from './modules/operator-auth/index.mjs'
import type { Bindings } from './auth.server'
export function operatorMail(env: Bindings): MailSender | undefined
export function usesLocalMailOutbox(env: Bindings): boolean
export function developmentOutboxResponse(request: Request, env: Bindings): Promise<Response>
