import branding from '../../src/branding.json' with { type: 'json' }

const name = branding.name.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 150) || 'Inkwell'
export const verificationCodeSubject = `Your ${name} verification code`
export const completedCopyCodeSubject = `Your ${name} code for a completed copy`
