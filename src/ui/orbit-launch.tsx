import { useEffect, useState } from 'react'
import { orbitDealFields, type OrbitDealField, type OrbitMapping } from '../inkwell/orbit-fields'
import { ErrorNotice, useAction } from './feedback'
import { generatedField } from '../inkwell/business-fields'
import type { Template } from './templates'
import { request, type Field } from './types'

export type OrbitDeal = { id: string; title: string }

export function OrbitLaunch({ onChoose, onCancel }: {
  onChoose: (deal: OrbitDeal, template: Template) => void
  onCancel: () => void
}) {
  const [configured, setConfigured] = useState<boolean>()
  const [deals, setDeals] = useState<OrbitDeal[]>()
  const [templates, setTemplates] = useState<Template[]>([])
  const [dealId, setDealId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const action = useAction()

  async function loadDeals() {
    setDeals(undefined)
    const { configured } = await request<{ configured: boolean }>('/api/inkwell/orbit/config')
    setConfigured(configured)
    if (!configured) return
    const [orbit, agreements] = await Promise.all([
      request<{ deals: OrbitDeal[] }>('/api/inkwell/orbit/deals'),
      request<{ templates: Template[] }>('/api/inkwell/templates'),
    ])
    setDeals(orbit.deals)
    setTemplates(agreements.templates.filter(template => template.fields.some(field => !generatedField(field) && !field.calculation)))
  }
  useEffect(() => { void action.run(loadDeals) }, [])

  const deal = deals?.find(item => item.id === dealId)
  const template = templates.find(item => item.id === templateId)
  return <section className="iw-panel iw-stack" aria-label="Orbit launcher">
    <div className="iw-section-head"><h2>Prepare from Orbit</h2><button type="button" onClick={onCancel}>Cancel</button></div>
    {configured === false && <p>Ask the owner to set the private <code>ORBIT_ORIGIN</code> and <code>ORBIT_ACCESS_TOKEN</code> bindings with an <a href="https://run-orbit.com/docs/api-credentials">Orbit deal read credential</a>.</p>}
    {action.busy && <p role="status">Loading Orbit deals…</p>}
    <ErrorNotice error={action.error} />
    {action.error && <button type="button" className="iw-fit" onClick={() => void action.run(loadDeals)}>Retry loading deals</button>}
    {deals?.length === 0 && <p>No deals are available to this Orbit connection.</p>}
    {deals && deals.length > 0 && <form className="iw-stack" onSubmit={event => {
      event.preventDefault()
      if (deal && template) onChoose(deal, template)
    }}>
      <label>Orbit deal<select aria-label="Orbit deal" required value={dealId} onChange={event => setDealId(event.target.value)}>
        <option value="">Choose a deal</option>
        {deals.map(item => <option key={item.id} value={item.id}>{item.title} ({item.id})</option>)}
      </select></label>
      <label>Agreement template<select aria-label="Agreement template" required value={templateId} onChange={event => setTemplateId(event.target.value)}>
        <option value="">Choose a template</option>
        {templates.map(template => <option key={template.id} value={template.id}>{template.title}</option>)}
      </select></label>
      {templates.length === 0 && <p>Save a template with a business field first.</p>}
      <button type="submit" className="iw-primary iw-fit" disabled={!deal || !template}>Continue to field mapping</button>
    </form>}
  </section>
}

export function OrbitMappings({ fields, mappings, onChange }: {
  fields: Field[]
  mappings: OrbitMapping[]
  onChange: (mappings: OrbitMapping[]) => void
}) {
  function set(field: string, property: OrbitDealField | '', readOnly: boolean) {
    const remaining = mappings.filter(mapping => mapping.field !== field)
    onChange(property ? [...remaining, { field, property, readOnly }] : remaining)
  }

  return <fieldset className="iw-stack"><legend>Orbit field mappings</legend>
    {fields.map(field => {
      const mapping = mappings.find(item => item.field === field.id)
      return <div className="iw-callout iw-stack" key={field.id}>
        <label>Orbit source for {field.label}<select aria-label={`Orbit source for ${field.label}`} value={mapping?.property ?? ''} onChange={event => set(field.id, event.target.value as OrbitDealField | '', mapping?.readOnly ?? true)}>
          <option value="">Keep template value</option>
          {Object.entries(orbitDealFields).map(([name, label]) => <option key={name} value={name}>{name === 'value_cents' && field.type !== 'number' ? 'Deal value (cents)' : label}</option>)}
        </select></label>
        {mapping && <label className="iw-check"><input type="checkbox" checked={Boolean(field.readOnly || mapping.readOnly)} disabled={field.readOnly}
          onChange={event => set(field.id, mapping.property, event.target.checked)} />Read-only for recipients</label>}
      </div>
    })}
  </fieldset>
}
