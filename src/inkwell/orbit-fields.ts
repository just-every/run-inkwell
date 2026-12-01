export const orbitDealFields = {
  title: 'Deal title',
  stage_id: 'Stage ID',
  value_cents: 'Deal value',
  company_id: 'Company ID',
  expected_close_at: 'Expected close',
  owner_id: 'Owner ID',
  products: 'Products',
} as const

export type OrbitDealField = keyof typeof orbitDealFields
export type OrbitMapping = { field: string; property: OrbitDealField; readOnly: boolean }
