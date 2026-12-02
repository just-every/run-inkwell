export function mergeValues(json: string): Record<string, unknown> {
  let value: unknown
  try { value = JSON.parse(json) }
  catch { throw new Error('Enter valid JSON for the Word merge values.') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Enter the Word merge values as a JSON object.')
  return value as Record<string, unknown>
}
