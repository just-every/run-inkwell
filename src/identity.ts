// This edition's identity: what its installed Lobby and its run site say.
// The name and colour are the ones setup saves in src/branding.json. The
// tagline is the run site's meta description; public/rer-theme.css declares the faces and public/fonts/fonts.css
// Inkwell's tokens beyond the theme.
import type { EditionIdentity } from './base/identity'
import { ink } from './base/theme-frame'
import branding from './branding.json'
import site from '../deploy-site.json'

// Keep the seed's ink buttons until an installation chooses its own accent.
const installationAccent = /^#[0-9a-f]{6}$/i.test(branding.primaryColor)
  && branding.primaryColor.toLowerCase() !== '#0a9e6c' ? branding.primaryColor : undefined
export const installationAccentCss = installationAccent
  ? `:root{--iw-brand-button:${installationAccent};--iw-brand-button-text:${ink(installationAccent)}}`
  : ''

// Leave room for the verification subject even with the managed relay's 200-character limit.
export const verificationBrand = branding.name.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 150) || 'Inkwell'

export const identity: EditionIdentity = {
  product: branding.name,
  deployment: branding.name,
  purpose: '{deployment} sends agreements to each signer in order and keeps the signed record.',
  tagline: 'Send it once. Get it signed. Free, open source e-signature: the alternative to Docusign, Adobe Acrobat Sign and Dropbox Sign.',
  signInPath: '/signin',
  // The run site `rer deploy --site` publishes (deploy-site.json).
  runSite: `https://${site.domain}`,
  // An installed instance serves the Lobby at /.
  installedHome: 'lobby',
  theme: '/rer-theme.css',
  mark: '/brand/mark.svg',
  band: '/brand/band.svg',
  fonts: '/fonts/fonts.css',
  accentColor: branding.primaryColor,
}
