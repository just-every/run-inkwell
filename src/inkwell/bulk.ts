import {seal,unseal} from './seal'
import { canonical,id,insist,now,object,sha256,text,type Actor,type Envelope,type Env } from './model'
import { atomic,roleGuard,previousCommand,type Guard } from './storage'
import { loadTemplate,useTemplate,type Template } from './templates'
import { templateUseGuard } from './template-shares'
import { evaluateSendPolicy,insistAllowed } from './send-policies'
import { readBulkSheet } from './bulk-sheet'
import { dispatchMail } from './mail'
import { mailSuppressed } from './manual-invitations'

type Cells=Record<string,string>
const codeColumn=(key:string)=>/(^|\.)accessCode$/.test(key)
/** A preview validates a frozen definition. Reuse identical reads within this request so large
 * lists do not spend one database round trip per shared setting per row. Release never uses this cache. */
function validationEnv(env:Env):Env {
 const cache=new Map<string,Promise<unknown>>()
 const statement=(prepared:D1PreparedStatement,sql:string,values:unknown[]):D1PreparedStatement=>new Proxy(prepared,{
  get(target,property) {
   if(property==='bind')return(...parameters:unknown[])=>statement(target.bind(...parameters),sql,parameters)
   if(property==='first'||property==='all')return(...options:unknown[])=>{
    const key=canonical([sql,values,property,options])
    if(!cache.has(key))cache.set(key,Promise.resolve(Reflect.apply(Reflect.get(target,property),target,options)))
    return cache.get(key)!.then(value=>structuredClone(value))
   }
   const value=Reflect.get(target,property)
   return typeof value==='function'?value.bind(target):value
  }
 })
 return {...env,DB:new Proxy(env.DB,{get(target,property){
  if(property==='prepare')return(sql:string)=>statement(target.prepare(sql),sql,[])
  const value=Reflect.get(target,property)
  return typeof value==='function'?value.bind(target):value
 }})}
}
async function protectRows(env:Env,binding:string,rows:Cells[]) {
 const result:Cells[]=[]
 for(const [index,row] of rows.entries()) {
  const copy={...row}
  for(const [key,value] of Object.entries(row)) if(codeColumn(key)&&value) copy[key]=await seal(env,'bulk-access-code',`${binding}:${index}:${key}`,value)
  result.push(copy)
 }
 return result
}
async function openRows(env:Env,binding:string,source:string):Promise<Cells[]> {
 const rows=JSON.parse(source) as Cells[]
 for(const [index,row] of rows.entries()) for(const [key,value] of Object.entries(row)) if(codeColumn(key)&&value) {
  const code=await unseal(env,'bulk-access-code',`${binding}:${index}:${key}`,value)
  insist(code,'The stored access code cannot be opened. Upload the recipient list again.',409)
  row[key]=code
 }
 return rows
}
const shownCells=(row:Cells)=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,codeColumn(key)&&value?'••••':value]))
interface Batch {id:string;owner:string;name:string;template_id:string;template_data:string;rows_json:string;validation_json:string;state:'preview'|'approved'|'held';approved_at:string|null;policy_fingerprint:string|null;revision:number}
const recipientLimits = { name: 100, email: 254, accessCode: 32, phone: 40 }
const recipientPrefix = (template: Template, role: string) => template.roles.length === 1 ? '' : role + '.'
const needsPhone = (role: Template['roles'][number]) => role.sms || role.providerAuth === 'voice'

function recipientColumns(template: Template) {
  return template.roles.flatMap(role => {
    const prefix = recipientPrefix(template, role.role)
    const kinds: (keyof typeof recipientLimits)[] = ['name', 'email']
    if (role.accessCode) kinds.push('accessCode')
    if (needsPhone(role)) kinds.push('phone')
    return kinds.map(kind => ({ key: prefix + kind, kind, maxLength: recipientLimits[kind] }))
  })
}

function rowInput(template: Template, row: Cells) {
  const recipients = template.roles.map(role => {
    const prefix = recipientPrefix(template, role.role)
    const name = text(row[prefix + 'name'], `the ${role.role} name`, recipientLimits.name)
    const email = text(row[prefix + 'email'], `the ${role.role} email`, recipientLimits.email).toLowerCase()
    insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), `Invalid email for ${role.role}.`)
    return {
      name, email,
      ...(role.accessCode ? { accessCode: text(row[prefix + 'accessCode'], 'an access code', recipientLimits.accessCode) } : {}),
      ...(needsPhone(role) ? { phone: text(row[prefix + 'phone'], 'a phone number', recipientLimits.phone) } : {}),
    }
  })
  const prefill = Object.fromEntries(template.fields.filter(f => row[f.id] !== undefined && row[f.id] !== '').map(f => [f.id, { value: row[f.id], source: 'bulk spreadsheet' }]))
  return { recipients, prefill }
}
const model=(batch:Batch)=>({template:{id:batch.template_id},bulkBatch:{id:batch.id,name:batch.name,row:0,approvedAt:batch.approved_at}} as Envelope)
async function batchFor(env:Env,actor:Actor,key:string){const row=await env.DB.prepare('SELECT * FROM iw_bulk_batches WHERE id=? AND owner=?').bind(key,actor.id).first<Batch>();insist(row,'Batch not found.',404);return row}
export async function bulkIndex(env:Env,actor:Actor){return {batches:(await env.DB.prepare('SELECT id,name,state FROM iw_bulk_batches WHERE owner=? ORDER BY rowid DESC').bind(actor.id).all()).results,lists:(await env.DB.prepare('SELECT id,name FROM iw_bulk_lists WHERE owner=? ORDER BY rowid DESC').bind(actor.id).all()).results}}
async function validateRows(env: Env, actor: Actor, template: Template, rows: Cells[]) {
  const validating = validationEnv(env), validation: (string | null)[] = []
  for (const row of rows) {
    try {
      const input = rowInput(template, row)
      await useTemplate(validating, { actor, commandId: 'preview', fingerprint: '' }, { id: template.id, ...input }, false, true)
      validation.push(null)
    } catch (error) {
      validation.push(error instanceof Error ? error.message : 'Invalid row.')
    }
  }
  return JSON.stringify(validation)
}

export async function previewBulk(env: Env, actor: Actor, templateId: string, name: string, request: Request, listId?: string) {
  const { template, row } = await loadTemplate(env, actor, templateId, 'use')
  insist(!template.word, 'Use a fixed PDF template for a bulk batch.', 409)
  let rows: Cells[]
  if (listId) {
    const saved = await env.DB.prepare('SELECT rows_json FROM iw_bulk_lists WHERE id=? AND owner=?').bind(listId, actor.id).first<{rows_json:string}>()
    insist(saved, 'Saved list not found.', 404)
    rows = await openRows(env, listId, saved.rows_json)
  } else {
    rows = await readBulkSheet(request)
  }
  const key = id()
  const validation = await validateRows(env, actor, template, rows)
  const protectedRows = JSON.stringify(await protectRows(env, key, rows))
  await atomic(env.DB, [roleGuard(actor), templateUseGuard(actor, template.id, row.data)], [
    env.DB.prepare("INSERT INTO iw_bulk_batches (id,owner,name,template_id,template_data,rows_json,validation_json,state) VALUES(?,?,?,?,?,?,?,'preview')")
      .bind(key, actor.id, text(name, 'a batch name', 100), template.id, row.data, protectedRows, validation),
  ])
  return bulkView(env, actor, key)
}

export async function bulkView(env: Env, actor: Actor, key: string) {
  const batch = await batchFor(env, actor, key), template = JSON.parse(batch.template_data) as Template
  const records = (await env.DB.prepare('SELECT r.row_number,e.id,e.data FROM iw_bulk_rows r LEFT JOIN iw_envelopes e ON e.id=r.envelope_id WHERE r.batch_id=?')
    .bind(key).all<{row_number:number;id:string|null;data:string|null}>()).results
  const mapped = new Map(records.map(r => [r.row_number, r]))
  const validation = JSON.parse(batch.validation_json) as (string | null)[]
  return {
    id: batch.id, name: batch.name, state: batch.state, approvedAt: batch.approved_at, revision: batch.revision,
    recipientColumns: recipientColumns(template),
    rows: (await openRows(env, batch.id, batch.rows_json)).map((cells, index) => {
      const row = { number: index + 1, cells: shownCells(cells) }
      try {
        insist(!validation[index], validation[index] ?? 'Invalid row.')
        rowInput(template, cells)
        const record = mapped.get(index)
        if (!record) return { ...row, valid: true, status: batch.state === 'held' ? 'held' : 'ready' }
        const envelope = record.data ? JSON.parse(record.data) as Envelope : undefined
        let status: string = envelope?.status ?? 'erased'
        if ((envelope?.status === 'prepared' && (envelope.sendHold || batch.state === 'held')) || (envelope?.scheduled && batch.state === 'held')) status = 'held'
        else if (envelope?.status === 'awaiting_signature' && Date.parse(envelope.expiresAt) <= Date.now()) status = 'expired'
        else if (envelope?.internalApproval?.state === 'pending') status = 'internal approval'
        return { ...row, valid: true, status, envelopeId: record.id ?? undefined }
      } catch (error) {
        return { ...row, valid: false, status: 'invalid', error: error instanceof Error ? error.message : 'Invalid row.' }
      }
    }),
  }
}

async function currentPreview(env: Env, actor: Actor, key: string, revision: unknown) {
  const batch = await batchFor(env, actor, key)
  insist(batch.state === 'preview', 'This batch is no longer a preview.', 409)
  insist(revision === batch.revision, 'The preview changed. Refresh and review the current rows.', 409)
  const { template, row } = await loadTemplate(env, actor, batch.template_id, 'use')
  insist(row.data === batch.template_data, 'The template changed. Create a new preview.', 409)
  const guards: Guard[] = [
    roleGuard(actor),
    templateUseGuard(actor, template.id, batch.template_data),
    {
      sql: "EXISTS(SELECT 1 FROM iw_bulk_batches WHERE id=? AND owner=? AND state='preview' AND revision=?)",
      values: [key, actor.id, batch.revision],
    },
  ]
  return { batch, template, guards }
}

export async function correctBulkRow(env: Env, actor: Actor, key: string, input: Record<string, unknown>) {
  const { batch, template, guards } = await currentPreview(env, actor, key, input.revision)
  const rows = await openRows(env, key, batch.rows_json)
  const row = input.row
  insist(typeof row === 'number' && Number.isInteger(row) && row >= 1 && row <= rows.length, 'Choose a row in this preview.')
  const columns = new Map(recipientColumns(template).map(column => [column.key, column.maxLength]))
  const changes = Object.entries(object(input.cells))
  insist(changes.length > 0, 'Change at least one recipient cell.')
  for (const [column, value] of changes) {
    const maxLength = columns.get(column)
    insist(maxLength !== undefined, 'Only recipient cells can be edited.')
    insist(typeof value === 'string' && value.length <= maxLength, `Use at most ${maxLength} characters for ${column}.`)
    rows[row - 1][column] = value.trim()
  }
  const validation = await validateRows(env, actor, template, rows)
  const protectedRows = JSON.stringify(await protectRows(env, key, rows))
  await atomic(env.DB, guards, [
    env.DB.prepare('UPDATE iw_bulk_batches SET rows_json=?,validation_json=?,revision=revision+1 WHERE id=?')
      .bind(protectedRows, validation, key),
  ])
  return bulkView(env, actor, key)
}

export async function approveBulk(env: Env, actor: Actor, key: string, eligible: unknown, revision: unknown) {
  insist(eligible === true, 'Confirm eligibility and approve this entire batch.')
  insist(!mailSuppressed(env), 'Configure email before sending a bulk batch.', 409)
  const { batch, guards } = await currentPreview(env, actor, key, revision)
  const decision = await evaluateSendPolicy(env, model(batch), actor.id, { deferred: false, approved: false, stage: 'request' })
  insistAllowed(decision)
  await atomic(env.DB, [...guards, decision.fence], [
    env.DB.prepare("UPDATE iw_bulk_batches SET state='approved',approved_at=?,policy_fingerprint=? WHERE id=?")
      .bind(now(), decision.record.fingerprint, key),
  ])
  return bulkView(env, actor, key)
}
export async function processBulk(env:Env,actor:Actor,key:string){const batch=await batchFor(env,actor,key);insist(batch.state==='approved','Approve the preview before processing; a held batch needs a new preview.',409);const rows=await openRows(env,batch.id,batch.rows_json),template=JSON.parse(batch.template_data) as Template,validation=JSON.parse(batch.validation_json) as (string|null)[];const done=new Set((await env.DB.prepare("SELECT row_number FROM iw_bulk_rows WHERE batch_id=?").bind(key).all<{row_number:number}>()).results.map(r=>r.row_number));let processed=0
 for(let index=0;index<rows.length&&processed<5;index++){if(done.has(index))continue;const commandId=`bulk:${key}:${index}`,fingerprint=await sha256(canonical({batch:key,row:index})),previous=await previousCommand(env.DB,actor.id,commandId,fingerprint);if(previous){await dispatchMail(env,previous.id);continue}if(validation[index])continue;let input:ReturnType<typeof rowInput>;try{input=rowInput(template,rows[index])}catch{continue}
 const current=await env.DB.prepare('SELECT data FROM iw_templates WHERE id=?').bind(batch.template_id).first<{data:string}>(),decision=await evaluateSendPolicy(env,model(batch),actor.id,{deferred:false,approved:false,stage:'request'});if(current?.data!==batch.template_data||!decision.allowed||decision.record.fingerprint!==batch.policy_fingerprint){await atomic(env.DB,[roleGuard(actor)],[env.DB.prepare("UPDATE iw_bulk_batches SET state='held' WHERE id=?").bind(key)]);break}
 const guard:Guard={sql:"EXISTS(SELECT 1 FROM iw_bulk_batches WHERE id=? AND owner=? AND state='approved' AND revision=? AND policy_fingerprint=?) AND EXISTS(SELECT 1 FROM iw_templates WHERE id=? AND data=?)",values:[key,actor.id,batch.revision,batch.policy_fingerprint,batch.template_id,batch.template_data]}
 const result=await useTemplate(env,{actor,commandId,fingerprint,guards:[guard,decision.fence],bulk:{id:key,name:batch.name,row:index+1,approvedAt:batch.approved_at!,writes:e=>[env.DB.prepare('INSERT INTO iw_bulk_rows VALUES(?,?,?)').bind(key,index,e.id)]}},{id:batch.template_id,...input,eligible:true},true);await dispatchMail(env,result.id);processed++
 }return bulkView(env,actor,key)
}
export async function saveBulkList(env:Env,actor:Actor,key:string,name:unknown){const batch=await batchFor(env,actor,key),listId=id(),rows=JSON.stringify(await protectRows(env,listId,await openRows(env,batch.id,batch.rows_json)));await atomic(env.DB,[roleGuard(actor)],[env.DB.prepare('INSERT INTO iw_bulk_lists VALUES(?,?,?,?)').bind(listId,actor.id,text(name,'a list name',100),rows)]);return {id:listId}}
