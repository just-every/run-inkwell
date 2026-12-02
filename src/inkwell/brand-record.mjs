const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const localPattern = /^[a-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[a-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/i
const plainText = (value, max) => typeof value === 'string' && value.length <= max &&
  value.length > 0 && value.trim() === value && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)

export const brandColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
export const brandSenderName = value => plainText(value, 120) && !/[\x00-\x1f\x7f<>"\\\u2028\u2029]/.test(value)
export const brandDomain = value => typeof value === 'string' && value.length <= 189 && domainPattern.test(value)

export function brandLogoUrl(value) {
  if (typeof value !== 'string' || /[\x00-\x20\x7f]/.test(value)) return null
  const url = URL.canParse(value) ? new URL(value) : null
  return url?.protocol === 'https:' && !url.username && !url.password && !/[?#]/.test(url.href) ? url.href : null
}

export function brandMailbox(value) {
  if (typeof value !== 'string' || value.length > 254) return false
  const [local, domain, extra] = value.split('@')
  return extra === undefined && local.length <= 64 && localPattern.test(local) &&
    domain !== undefined && domainPattern.test(domain)
}

export function validSigningBrand(brand) {
  return brand && typeof brand === 'object' && plainText(brand.id, 100) &&
    Number.isSafeInteger(brand.version) && brand.version >= 1 && plainText(brand.name, 120) &&
    typeof brand.logoUrl === 'string' && brandLogoUrl(brand.logoUrl) === brand.logoUrl &&
    brandColor(brand.primaryColor) && brandColor(brand.secondaryColor) &&
    brandSenderName(brand.senderName) && brandMailbox(brand.replyTo) &&
    brandDomain(brand.sendingDomain) && plainText(brand.footer, 2000)
}
