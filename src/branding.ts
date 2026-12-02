import profile from './branding.json'

type Branding = {
  name: string
  primaryColor: string
  signingLabel?: string
}

export const branding: Branding = profile
