import { NAMESPACE, readArchive } from './source'
import { ACROBAT_CSV_NAMESPACE, ACROBAT_CSV_PROVIDER, readAcrobatCsv } from './acrobat-csv'
import { PANDADOC_NAMESPACE, readPandaDocCsv } from './pandadoc-csv'

export const archiveNamespaces = JSON.stringify([NAMESPACE, PANDADOC_NAMESPACE, ACROBAT_CSV_NAMESPACE])

export function archiveNamespace(provider: string) {
  if (provider === ACROBAT_CSV_PROVIDER) return ACROBAT_CSV_NAMESPACE
  return provider === 'pandadoc' ? PANDADOC_NAMESPACE : NAMESPACE
}

type Archive = Awaited<ReturnType<typeof readArchive>> &
  Partial<Pick<ReturnType<typeof readAcrobatCsv>, 'unmappedColumns' | 'omittedTransactionDates' | 'originalRetained'>>

export function archiveUpload(route: string, input: Record<string, unknown>):
  { namespace: string; operation: string; read: () => Archive | Promise<Archive> } | undefined {
  switch (route) {
    case 'preview': case 'apply':
      return { namespace: NAMESPACE, operation: 'docuseal', read: () => readArchive(input.archive) }
    case 'acrobat/preview': case 'acrobat/apply':
      return { namespace: ACROBAT_CSV_NAMESPACE, operation: 'acrobat-csv', read: () => readAcrobatCsv(input.csv) }
    case 'pandadoc/preview': case 'pandadoc/apply':
      return { namespace: PANDADOC_NAMESPACE, operation: 'pandadoc-csv', read: () => readPandaDocCsv(input.csv) }
  }
}
