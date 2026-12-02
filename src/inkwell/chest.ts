import { Buffer } from 'node:buffer'
import { readBytes } from './body'
import { insist, Refusal, sha256, type Env } from './model'

const inlineLimit = 512 * 1024
const protocolVersion = '2026-07-28'
const unavailable = () => new Refusal('Chest could not confirm the requested file or folder. Check the Chest connection and access.', 502, 'chest_unavailable')
const conflict = () => new Refusal('The Chest destination contains a different artifact.', 409, 'filing_conflict')
type Json = Record<string, unknown>

function record(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable()
  return value as Json
}

export function chestOrigin(env: Env): string | undefined {
  try {
    const url = new URL(env.CHEST_ORIGIN ?? '')
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return
    if (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) return url.origin
  } catch {}
}

export const validChestId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,240}$/.test(value)

export const chestSourceReady = (env: Env) =>
  Boolean(chestOrigin(env) && validChestId(env.CHEST_SOURCE_FOLDER_ID) && env.CHEST_SOURCE_ACCESS_TOKEN)

async function callChest(origin: string, token: string, name: string, args: Json) {
  const id = crypto.randomUUID()
  try {
    const response = await fetch(origin + '/mcp', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
        'MCP-Protocol-Version': protocolVersion, 'Mcp-Method': 'tools/call', 'Mcp-Name': name,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: {
        name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': protocolVersion },
      } }),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw unavailable()
    }
    // MCP includes the structured result both as JSON and in the text content.
    const reply = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(response, 1_600_000))))
    const result = record(reply.result)
    if (reply.jsonrpc !== '2.0' || reply.id !== id || result.isError || result.resultType === 'input_required') throw unavailable()
    return record(result.structuredContent)
  } catch {
    throw unavailable()
  }
}

function item(value: unknown) {
  const data = record(value)
  const { id, name, kind = data.type } = data
  if (!validChestId(id) || typeof name !== 'string' || (kind !== 'folder' && kind !== 'file')) throw unavailable()
  const parent = data.parentId ?? data.parent_id ?? data.parent
  const space = data.spaceId ?? data.space_id ?? data.space
  const version = data.currentVersion ?? data.current_version ?? data.version
  const current = version && typeof version === 'object' ? record(version) : {}
  return { id, name, kind, parent, space, version: data.currentVersionId ?? data.current_version_id ?? data.versionId ?? current.id ?? version,
    sha256: current.sha256 ?? data.sha256, size: current.size ?? current.bytes ?? data.size ?? data.bytes }
}

async function getItem(origin: string, token: string, id: string) {
  const result = await callChest(origin, token, 'chest.items.get', { id })
  const found = item(result.item ?? result)
  if (found.id !== id) throw unavailable()
  return found
}

async function listItems(origin: string, token: string, parent: string, cursor?: string) {
  const result = await callChest(origin, token, 'chest.items.list', { parent, limit: 100, ...(cursor ? { cursor } : {}) })
  const nextCursor = result.nextCursor ?? null
  if (!Array.isArray(result.items) || result.items.length > 100 ||
      (nextCursor !== null && (typeof nextCursor !== 'string' || !nextCursor || nextCursor.length > 1000 || nextCursor === cursor))) throw unavailable()
  const items = result.items.map(item)
  if (items.some(entry => entry.parent !== parent)) throw unavailable()
  return { items, nextCursor }
}

const isPdf = (entry: ReturnType<typeof item>) =>
  entry.kind === 'file' && /^[^/\\\x00-\x1f\x7f]{1,195}\.pdf$/i.test(entry.name)

async function readOriginal(origin: string, token: string, entry: ReturnType<typeof item>) {
  insist(validChestId(entry.version), 'Chest could not identify the current file version.', 502)
  insist(typeof entry.size !== 'number' || entry.size <= inlineLimit, 'Chest supports PDFs up to 512 KiB through this connection.', 413)
  const result = await callChest(origin, token, 'chest.files.read', { id: entry.id, version: entry.version })
  const base64 = result.base64 ?? result.bodyBase64 ?? result.contentBase64
  if (typeof base64 !== 'string' || base64.length > Math.ceil(inlineLimit / 3) * 4) throw unavailable()
  const bytes = Buffer.from(base64, 'base64'), hash = await sha256(bytes)
  const expected = entry.sha256 ?? result.sha256 ?? result.checksum
  if (bytes.toString('base64') !== base64 || bytes.length > inlineLimit ||
      typeof expected !== 'string' || expected.toLowerCase() !== hash ||
      (typeof entry.size === 'number' && entry.size !== bytes.length) ||
      bytes.toString('ascii', 0, 5) !== '%PDF-') throw unavailable()
  return { filename: entry.name, pdfBase64: base64, sha256: hash }
}

export async function chestSources(env: Env, cursor?: string) {
  insist(chestSourceReady(env), 'Configure the Chest source connection first.', 409)
  const { items, nextCursor } = await listItems(chestOrigin(env)!, env.CHEST_SOURCE_ACCESS_TOKEN!, env.CHEST_SOURCE_FOLDER_ID!, cursor)
  return { files: items.filter(isPdf).map(entry => ({ id: entry.id, name: entry.name })), nextCursor }
}

export async function chestSource(env: Env, id: unknown) {
  insist(chestSourceReady(env), 'Configure the Chest source connection first.', 409)
  insist(validChestId(id), 'Choose a Chest PDF.')
  const origin = chestOrigin(env)!, token = env.CHEST_SOURCE_ACCESS_TOKEN!
  const entry = await getItem(origin, token, id)
  insist(entry.parent === env.CHEST_SOURCE_FOLDER_ID && isPdf(entry), 'Choose a PDF from the configured Chest source folder.', 404)
  return readOriginal(origin, token, entry)
}

export async function chestFolder(origin: string, token: string, id: string) {
  const folder = await getItem(origin, token, id)
  insist(folder.kind === 'folder', 'Choose an existing Chest folder.', 409)
  return folder
}

async function verifyFiledArtifact(origin: string, token: string, id: string, parent: string, name: string, hash: string) {
  const remote = await getItem(origin, token, id)
  if (remote.parent !== parent || remote.name !== name || !isPdf(remote)) throw conflict()
  const original = await readOriginal(origin, token, remote)
  if (original.sha256 !== hash) throw conflict()
  return { id: remote.id }
}

export async function fileChest(origin: string, token: string, parent: string, name: string, bytes: Uint8Array) {
  insist(bytes.length <= inlineLimit, 'The artifact exceeds Chest’s 512 KiB integration upload limit.', 413)
  const target = await chestFolder(origin, token, parent), hash = await sha256(bytes)
  // A renewed grant may have a different replay history. Check the destination
  // before uploading and verify any match using the current original bytes.
  const cursors = new Set<string>()
  let cursor: string | undefined
  let existing: string | undefined
  do {
    const page = await listItems(origin, token, parent, cursor)
    for (const entry of page.items) {
      if (entry.name.toLowerCase() !== name.toLowerCase()) continue
      if (existing || entry.name !== name || !isPdf(entry)) throw conflict()
      existing = entry.id
    }
    cursor = page.nextCursor ?? undefined
    if (cursor) {
      if (cursors.has(cursor)) throw unavailable()
      cursors.add(cursor)
    }
  } while (cursor)
  if (existing) return verifyFiledArtifact(origin, token, existing, parent, name, hash)

  const upload = await callChest(origin, token, 'chest.files.upload', {
    parent, ...(validChestId(target.space) ? { space: target.space } : {}), name, filename: name,
    size: bytes.length, checksum: hash, base64: Buffer.from(bytes).toString('base64'),
    idempotency_key: `inkwell:${await sha256(JSON.stringify([parent, name]))}`,
  })
  const saved = record(upload.item ?? upload.file ?? upload)
  if (!validChestId(saved.id)) throw unavailable()
  return verifyFiledArtifact(origin, token, saved.id, parent, name, hash)
}
