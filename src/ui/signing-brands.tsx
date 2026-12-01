import { useEffect, useState } from 'react'
import type { SigningBrand } from '../inkwell/brands'
import { ErrorNotice, useAction } from './feedback'
import { command, request } from './types'

type BrandFields = Omit<SigningBrand, 'id' | 'version'>
const emptyBrand: BrandFields = {
  name: '', logoUrl: '', primaryColor: '#162c48', secondaryColor: '#147759',
  senderName: '', replyTo: '', sendingDomain: '', footer: '',
}

async function signingBrands() {
  return (await request<{ brands: SigningBrand[] }>('/api/inkwell/signing-brands')).brands
}

export function SigningBrandsSettings() {
  const [brands, setBrands] = useState<SigningBrand[]>()
  const [selected, setSelected] = useState('')
  const action = useAction()
  const load = async () => setBrands(await signingBrands())
  useEffect(() => { void action.run(load) }, [])
  const brand = brands?.find(item => item.id === selected)
  return <section className="iw-panel iw-stack" aria-label="Signing brands">
    <h2>Signing brands</h2>
    <p>Assign a brand in Templates. It applies to new drafts and their invitations and signing pages.</p>
    <ErrorNotice error={action.error} />
    {brands && <>
      <label>Brand to edit<select disabled={action.busy} value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="">New brand</option>
        {brands.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <BrandForm key={brand ? `${brand.id}:${brand.version}` : 'new'} brand={brand} busy={action.busy}
        save={fields => void action.run(async () => {
          const { id } = await command<{ id: string }>('account.signing_brand', {
            ...fields, ...(brand ? { id: brand.id, version: brand.version } : {}),
          })
          await load()
          setSelected(id)
        })} />
    </>}
  </section>
}

function BrandForm({ brand, busy, save }: { brand?: SigningBrand; busy: boolean; save: (fields: BrandFields) => void }) {
  const [fields, setFields] = useState<BrandFields>(brand ?? emptyBrand)
  const set = (field: keyof BrandFields, value: string) => setFields(current => ({ ...current, [field]: value }))
  return <form className="iw-stack" onSubmit={event => { event.preventDefault(); save(fields) }}>
    <fieldset className="iw-stack" disabled={busy}>
      <legend>Invitation and signing appearance</legend>
      <label>Brand name<input required maxLength={120} value={fields.name} onChange={event => set('name', event.target.value)} /></label>
      <label>Public HTTPS logo URL<input type="url" required maxLength={1024} value={fields.logoUrl} onChange={event => set('logoUrl', event.target.value)} /></label>
      <div className="iw-actions">
        <label>Primary color<input type="color" value={fields.primaryColor} onChange={event => set('primaryColor', event.target.value)} /></label>
        <label>Secondary color<input type="color" value={fields.secondaryColor} onChange={event => set('secondaryColor', event.target.value)} /></label>
      </div>
      <label>Sender display name<input required maxLength={120} value={fields.senderName} onChange={event => set('senderName', event.target.value)} /></label>
      <label>Reply-to address<input type="email" required maxLength={254} value={fields.replyTo} onChange={event => set('replyTo', event.target.value)} /></label>
      <p className="iw-muted">If you enable follow-up with authenticated email replies, new invitations use the envelope’s tracked reply address.</p>
      <label>Sending domain<input required maxLength={189} value={fields.sendingDomain} onChange={event => set('sendingDomain', event.target.value)} /></label>
      <p className="iw-muted">Use a domain verified with Resend, SendGrid or Cloudflare Email Sending. Inkwell keeps the mailbox name from your configured sender and uses this domain after the @ sign.</p>
      <label>Email footer<textarea required maxLength={2000} value={fields.footer} onChange={event => set('footer', event.target.value)} /></label>
    </fieldset>
    <button className="iw-primary iw-fit" type="submit" disabled={busy}>Save brand</button>
  </form>
}

export function TemplateBrandAssignment({ template, onSaved }: {
  template: { id: string; title: string; brandId?: string; version?: number }
  onSaved: () => Promise<void>
}) {
  const [brands, setBrands] = useState<SigningBrand[]>()
  const [selected, setSelected] = useState(template.brandId ?? '')
  const action = useAction()
  useEffect(() => { void action.run(async () => setBrands(await signingBrands())) }, [])
  return <form className="iw-stack" aria-label={`Signing brand for ${template.title}`} onSubmit={event => {
    event.preventDefault()
    void action.run(async () => {
      await command('template.assign_brand', { id: template.id, version: template.version ?? 1, brandId: selected || null })
      await onSaved()
    })
  }}>
    <ErrorNotice error={action.error} />
    {brands && <div className="iw-actions">
      <label>Signing brand<select value={selected} onChange={event => setSelected(event.target.value)} disabled={action.busy}>
        <option value="">Default Inkwell branding</option>
        {brands.map(brand => <option key={brand.id} value={brand.id}>{brand.name}</option>)}
      </select></label>
      <button type="submit" disabled={action.busy || selected === (template.brandId ?? '')}>Save assignment</button>
    </div>}
  </form>
}
