import { appendEvent, insist, object, Refusal, text, type Env } from './model'
import type { CommandContext } from './envelopes'
import { loadTemplate, useTemplate, versionOf } from './templates'
import { generatedField } from './business-fields'
import { readBytes } from './body'
import { orbitDealFields, type OrbitDealField } from './orbit-fields'

const consentStatement = 'I authorize Inkwell to read this Orbit deal and merge the mapped fields into this draft.'

function connection(env: Env) {
  if (!env.ORBIT_ORIGIN || !env.ORBIT_ACCESS_TOKEN || /[\x00-\x20\x7f]/.test(env.ORBIT_ACCESS_TOKEN)) return
  let url: URL
  try { url = new URL(env.ORBIT_ORIGIN) } catch { return }
  const local = env.AUTH_LOCAL === 'true' && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !local) || url.href !== url.origin + '/') return
  return { origin: url.origin, token: env.ORBIT_ACCESS_TOKEN }
}

export const orbitConfigured = (env: Env) => Boolean(connection(env))

async function readOrbit(env: Env, path: string, fields: readonly string[]) {
  const config = connection(env)
  insist(config, 'Ask the owner to configure the Orbit connection.', 503)
  const url = new URL('/api/rest/v1/deals' + path, config.origin)
  url.searchParams.set('fields', [...new Set(fields)].join(','))
  let response: Response
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${config.token}`, Accept: 'application/json', 'Cache-Control': 'no-cache' },
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new Refusal('Orbit could not be reached. Try again.', 502)
  }
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 401 || response.status === 403) throw new Refusal('Orbit refused access. Ask the owner to check the connection and its deal permissions.', 403)
    if (response.status === 404) throw new Refusal('This deal is no longer available to the Orbit connection.', 404)
    throw new Refusal('Orbit could not return deals. Try again.', 502)
  }
  try {
    const body = await readBytes(response, 1_000_000)
    return { origin: config.origin, data: object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))) }
  } catch {
    throw new Refusal('Orbit returned an invalid response.', 502)
  }
}

const validDealId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value)

function dealValue(raw: unknown, property: OrbitDealField, type: string) {
  if (property === 'value_cents' && type === 'number') {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) return ''
    const cents = BigInt(Math.abs(raw))
    return `${raw < 0 ? '-' : ''}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
  }
  if (property === 'expected_close_at' && type === 'date' && typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const instant = Date.parse(raw)
    return Number.isFinite(instant) ? new Date(instant).toISOString().slice(0, 10) : ''
  }
  if (typeof raw === 'string' || typeof raw === 'number') return String(raw)
  if (property !== 'products' || !Array.isArray(raw) || !raw.length || !raw.every(item => typeof item === 'string')) return ''
  return type === 'checkbox_group' ? JSON.stringify(raw) : raw.join(', ')
}

export async function listOrbitDeals(env: Env) {
  const { data: { deals } } = await readOrbit(env, '', ['title'])
  insist(Array.isArray(deals) && deals.length <= 100, 'Orbit returned an invalid deal list.', 502)
  return deals.map(deal => {
    insist(validDealId(deal?.id) && typeof deal.title === 'string' && deal.title.trim().length > 0, 'Orbit returned an invalid deal.', 502)
    return { id: deal.id, title: deal.title as string }
  })
}

export async function prepareOrbitEnvelope(env: Env, context: CommandContext, input: Record<string, unknown>) {
  const dealId = input.recordId
  insist(validDealId(dealId), 'Choose an Orbit deal.')
  insist(input.consent === true, consentStatement, 403)
  insist(input.send === undefined || input.send === false, 'Prepare an Orbit draft and approve it separately.')
  const templateId = text(input.templateId, 'a template ID')
  const { template, row } = await loadTemplate(env, context.actor, templateId, 'use')
  insist(input.templateVersion === versionOf(template), 'The template changed. Go back and choose it again.', 409)
  insist(Array.isArray(input.mappings) && input.mappings.length >= 1 && input.mappings.length <= 100, 'Map 1–100 template fields.')
  const mappings = input.mappings.map(raw => {
    const mapping = object(raw)
    const fieldId = text(mapping.field, 'a template field ID', 100)
    const field = template.fields.find(candidate => candidate.id === fieldId)
    insist(field && !generatedField(field) && !field.calculation, 'Map only business fields in the selected template.')
    insist(typeof mapping.property === 'string' && Object.hasOwn(orbitDealFields, mapping.property), 'Choose a readable Orbit deal field.')
    const property = mapping.property as OrbitDealField
    insist(mapping.readOnly === undefined || typeof mapping.readOnly === 'boolean', 'Choose whether the mapped field is read-only.')
    return { field, property, readOnly: Boolean(field.readOnly || mapping.readOnly !== false) }
  })
  insist(new Set(mappings.map(mapping => mapping.field.id)).size === mappings.length, 'Map each template field once.')

  const { origin, data } = await readOrbit(env, '/' + encodeURIComponent(dealId), mappings.map(mapping => mapping.property))
  const deal = data.deal as Record<string, unknown> | undefined
  insist(deal?.id === dealId, 'Orbit returned a different or invalid deal.', 502)
  const prefill = Object.fromEntries(mappings.map(({ field, property, readOnly }) => {
    const value = dealValue(deal[property], property, field.type)
    insist(value.trim(), `The selected Orbit field is empty or invalid: ${property}.`, 422)
    return [field.id, { value, source: `Orbit deal ${dealId}.${property}`, readOnly }]
  }))
  return useTemplate(env, {
    ...context,
    guards: [...(context.guards ?? []), {
      sql: 'EXISTS(SELECT 1 FROM iw_templates WHERE id=? AND data=?)',
      values: [templateId, row.data],
    }],
    crm: {
      prefillById: true,
      prepare: envelope => appendEvent(envelope, 'orbit.record_prepared', context.actor.id, {
        origin, dealId, templateId, templateVersion: versionOf(template),
        mappings: mappings.map(({ field, property, readOnly }) => ({ field: field.id, property, readOnly })), consent: consentStatement,
      }),
      writes: async () => [],
    },
  }, { id: templateId, recipients: input.recipients, customFields: input.customFields, prefill })
}
