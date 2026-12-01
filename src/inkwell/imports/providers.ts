import { NAMESPACE, readArchive } from './source'
import { PANDADOC_NAMESPACE, readPandaDocCsv } from './pandadoc-csv'

export const archiveNamespaces = JSON.stringify([NAMESPACE, PANDADOC_NAMESPACE])

export function archiveNamespace(provider: string) {
  return provider === 'pandadoc' ? PANDADOC_NAMESPACE : NAMESPACE
}

export function archiveUpload(route: string, input: Record<string, unknown>) {
  switch (route) {
    case 'preview': case 'apply':
      return { namespace: NAMESPACE, operation: 'docuseal', read: () => readArchive(input.archive) }
    case 'pandadoc/preview': case 'pandadoc/apply':
      return { namespace: PANDADOC_NAMESPACE, operation: 'pandadoc-csv', read: () => readPandaDocCsv(input.csv) }
  }
}
