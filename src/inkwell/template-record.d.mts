export function validTemplateRecord(envelope: unknown, canonical: (value: unknown) => string): boolean
export function usesOnlyTemplates(envelope: Pick<import('./model').Envelope, 'template' | 'templates' | 'copiedFrom' | 'documents'> & {
  events: readonly { action: string; detail?: Record<string, unknown> }[]
}): boolean
