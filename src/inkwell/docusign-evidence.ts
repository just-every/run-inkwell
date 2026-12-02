import { download, readBlob } from './blobs'
import { verifyDocusignMetadata } from './archive-policy.mjs'
import { insist, type Env, type Envelope } from './model'

type SourceObject = Record<string, unknown>
export type DocusignEvidence = {
 envelope: SourceObject
 recipients: SourceObject
 documents: SourceObject
 customFields: SourceObject
 audit: SourceObject
 artifacts: { kind: string; sourceId: string; name: string; sha256: string }[]
}

export const docusignArtifact = (envelope: Envelope, kind: string) =>
 envelope.docusign?.artifacts.find(file => file.kind === kind)

export async function downloadDocusignArtifact(env: Env, envelope: Envelope, kind: string) {
 if (kind === 'provider-audit') {
  insist(await verifyDocusignMetadata(envelope), 'The stored provider audit failed its integrity check.', 503)
  return download(new TextEncoder().encode(JSON.stringify(envelope.docusign!.audit)), 'Docusign-audit.json', 'application/json')
 }
 const file = docusignArtifact(envelope, kind)
 insist(file, 'Provider artifact not found.', 404)
 return download(await readBlob(env.DB, envelope.id, kind, file.sha256), file.name)
}
