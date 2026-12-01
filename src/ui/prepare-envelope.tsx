import { isSigningLanguage, type SigningLanguage } from '../inkwell/signing-language'
import { MicrosoftSource } from './microsoft-source'
import { PaymentRequirementEditor } from './payment-requirement-editor'
import type { PaymentRequirement } from '../inkwell/payment-requirement'
import { embedFetch } from './embed-client'
import { mergeValues } from './word-merge'
import { CustomEnvelopeFields } from './envelope-metadata'
import { RecipientAuthority } from './recipient-authority'
import { RecipientRoleControls } from './recipient-role-controls'
import { convertWord, documentFileTypes, OrderedDocuments, uploadDocument, type DocumentFile } from './ordered-documents'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { command, fileBase64, request, type Envelope, type EnvelopeDefaults, type Field, type Signer } from './types'
import type { Template } from './templates'
import type { TemplateFolder } from './template-sharing'
import type { RoutingRule } from '../inkwell/model'
import { currentSigners } from './envelope-view'
import { RoutingRuleEditor, RoutingPreview } from './routing-rules'
import { RuleFields, ruleDraft, ruleInput } from './internal-approval'
import { GroupChoice, groupSummary, useSigningGroups } from './signing-groups'

// IDV-003: an optional access code per recipient, shared out of band and entered before the document opens.
// ROUTE-002: each recipient's routing order; recipients who share a number sign at the same time.
// PREP-009: a private message per recipient; `keep` holds an access code already set on a saved draft.
// DELIV-006: when correcting a sent envelope, `locked` marks a recipient who has acted (fixed for good) and `removed` one
// the correction takes off; both keep their place so every field and audit event still names the right recipient.
// TMPL-001: in a template a recipient is a role: `name` is the role's name, there is no email, and `needsCode` asks the
// sender for that person's access code at each send.
// TMPL-005: `role` names the template role a recipient fills after a matching template is applied.
// ROUTE-005: `group` is the signing group's ID when a group fills the place; `groupLabel` describes its members.
type Recipient = { language?: SigningLanguage; payment?: PaymentRequirement; paymentConsent?: boolean;providerAuth?: 'identity' | 'voice' | 'knowledge' | '';delegates?:number[];unresolvedIdentity?:true; sms?: boolean; phone?: string; witnessFor?: number; recipientRole?: Signer['role']; witnesses?: Signer['witnesses']; completedAt?: string; group?: string; groupLabel?: string; values?: Signer['values']; routeResult?: Signer['routeResult']; signedAt?: string; activatedAt?: string; removedAt?: string; includeWhen?: RoutingRule; routingLocked?: boolean; name: string; email: string; accessCode: string; order: number; keep?: boolean; message?: string; locked?: string; removed?: boolean; existing?: boolean; needsCode?: boolean; role?: string; linkOnly?: boolean; inPerson?: boolean }
// DELIV-007 / ROUTE-001: people who only receive the completed copy, with no action link.
type Copy = { name: string; email: string; language?: SigningLanguage; includeWhen?: RoutingRule }
import { ErrorNotice, useAction } from './feedback'
import { FieldEditor } from './field-editor'
import { Icon } from './icons'
import { ContactPicker, type Contact } from './contacts'
import { TemplateOffer, findMatches, offeredTemplate, type Match } from './template-offer'

/** A new envelope, or with `draft` a saved draft reopened with everything editable until it is approved (PREP-009), or
 * with `correcting` a sent envelope corrected in flight (DELIV-006): the PDF and title stay fixed, recipients who have
 * acted and their fields are locked, and only what the correction changes is sent. With `asTemplate` it saves a template
 * (TMPL-001): roles in place of people, and no copy recipients; with `template` too it saves that template's next
 * version (TMPL-003). A template is saved with its tags and in a folder this person may edit (TMPL-002). */
export function PrepareEnvelope({ draft, correcting, asTemplate, template, folders = [], defaultFolder = '', onSaved, onCancel }: { draft?: Envelope; correcting?: Envelope; asTemplate?: boolean; template?: Template; folders?: TemplateFolder[]; defaultFolder?: string; onSaved: (id: string) => Promise<void>; onCancel: () => void }) {
  const [microsoftUploadId,setMicrosoftUploadId]=useState<string>()
  const gmailContext=typeof window==='undefined'?null:new URLSearchParams(window.location.search).get('gmailMessage')
  const gmailSelf=typeof window!=='undefined'&&new URLSearchParams(window.location.search).get('gmailAction')==='self'
  const [googleKind,setGoogleKind]=useState(gmailContext?'message':'drive'),[googleId,setGoogleId]=useState(gmailContext??''),[googleAttachments,setGoogleAttachments]=useState<{id:string;filename:string}[]>([]),[googleStatus,setGoogleStatus]=useState('')
  const [googleAdministrator,setGoogleAdministrator]=useState(false)
  useEffect(()=>{void request<{actor:{role:string}}>('/api/inkwell').then(value=>setGoogleAdministrator(['owner','admin'].includes(value.actor.role))).catch(()=>{})},[])
  const [documents,setDocuments]=useState<DocumentFile[]>([])
  const [matchingDocument,setMatchingDocument]=useState<string>()
  const [freeForm, setFreeForm] = useState(Boolean(draft?.freeForm || correcting?.freeForm))
  const [freeFormAllowed, setFreeFormAllowed] = useState(false)
  const [canConfigurePayments, setCanConfigurePayments] = useState(false)
  const [chestSource, setChestSource] = useState(false)
  const [tags, setTags] = useState((template?.tags??draft?.tags)?.join(', ') ?? '')
  const [customFields,setCustomFields]=useState(template?.customFields??draft?.customFields??[])
  // ROUTE-004: the template's internal approval rule.
  const [approval, setApproval] = useState(ruleDraft(template?.approval))
  const [folderId, setFolderId] = useState(template ? template.folder?.id ?? '' : defaultFolder)
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [title, setTitle] = useState('')
  const [expiryDays, setExpiryDays] = useState(120)
  const [expiryChanged, setExpiryChanged] = useState(false)
  const [allowPaper, setAllowPaper] = useState(false)
  // ROUTE-006: recipients may reassign their signing to someone else only when the sender allows it.
  const [defaultLinkOnly, setDefaultLinkOnly] = useState(false)
  const [allowReassign, setAllowReassign] = useState(false)
  // DELIV-003: optional reminders in business days, first after the invitation, then repeating.
  const [remind, setRemind] = useState(false)
  const [afterDays, setAfterDays] = useState(2)
  const [everyDays, setEveryDays] = useState(2)
  const [file, setFile] = useState<File>()
  const localFile = useRef<HTMLInputElement>(null)
  const [pdf, setPdf] = useState<Uint8Array>()
  const [wordMode, setWordMode] = useState(Boolean(template?.word))
  const [wordFile, setWordFile] = useState<File>()
  const [sampleValues, setSampleValues] = useState('{}')
  const resetDocument = () => {
    setFile(undefined); setPdf(undefined); setDocuments([]); setFields([]); setMatches([]); setCarried(0)
  }
  const [signers, setSigners] = useState<Recipient[]>([{ name: '', email: '', accessCode: '', order: 1 }, { name: '', email: '', accessCode: '', order: 2 }])
  const [copies, setCopies] = useState<Copy[]>([])
  const [fields, setFields] = useState<Field[]>([])
  // PREP-007: how many fields the uploaded document carried itself (text tags and PDF form fields) and placed here.
  const [carried, setCarried] = useState(0)
  const [signer, setSigner] = useState(0)
  const [matches, setMatches] = useState<Match[]>([])
  const [convertingWord, setConvertingWord] = useState(false)
  const action = useAction()
  const groups = useSigningGroups()
  const source = draft ?? correcting
  const generatedDraft = Boolean(draft?.template?.wordSourceSha256)
  const recipientLimit = 100
  const recipientCount = signers.reduce((n, r, i) => r.removed ? n : n + 1 + Math.max(0, (r.witnesses?.maximum ?? 0) - signers.filter(w => !w.removed && w.witnessFor === i).length), copies.length)
  useEffect(() => { void action.run(async () => { const [result, settings] = await Promise.all([request<{ policy: { enabled: boolean } }>('/api/inkwell/freeform-policy'), request<{ defaults: EnvelopeDefaults; canConfigurePayments?: boolean; chestSource?: boolean }>('/api/inkwell/envelope-defaults')]); setCanConfigurePayments(settings.canConfigurePayments === true); setChestSource(settings.chestSource === true); setFreeFormAllowed(result.policy.enabled); setDefaultLinkOnly(settings.defaults.authentication === 'link'); if (!source && !template) { setSigners(current => current.map(s => ({ ...s, linkOnly: settings.defaults.authentication === 'link' }))); setAllowReassign(Boolean(settings.defaults.allowReassignment)); setExpiryDays(settings.defaults.expiryDays); setRemind(Boolean(settings.defaults.reminders)); setAfterDays(settings.defaults.reminders?.afterDays ?? 2); setEveryDays(settings.defaults.reminders?.everyDays ?? 2) } }) }, [])
  useEffect(() => {
    if (!template) return
    void action.run(async () => {
      const response = await embedFetch(`/api/inkwell/templates/${encodeURIComponent(template.id)}/document`, { credentials: 'same-origin' })
      if (!response.ok) throw new Error('Could not load the template’s PDF.')
      const bytes = new Uint8Array(await response.arrayBuffer())
      setFile(new File([bytes], template.filename, { type: 'application/pdf' })); setPdf(bytes); setTitle(template.title)
      setSigners(template.roles.map(role => ({ payment: role.payment, paymentConsent: Boolean(role.payment), name: role.role, recipientRole:role.action, witnesses:role.witnesses, delegates:role.delegates,unresolvedIdentity:role.unresolvedIdentity, email: '', accessCode: '', order: role.order, needsCode: Boolean(role.accessCode), providerAuth: role.providerAuth, sms: Boolean(role.sms), linkOnly: Boolean(role.linkOnly), includeWhen: role.includeWhen, message: role.message ?? '' })))
      if(template.documents) setDocuments(await Promise.all(template.documents.map(async(d,i)=>{const response=await embedFetch(`/api/inkwell/templates/${template.id}/documents/${i}`,{credentials:'same-origin'});if(!response.ok)throw new Error('Could not load a template document.');return{key:crypto.randomUUID(),file:new File([await response.blob()],d.filename,{type:'application/pdf'}),mode:d.mode,pages:d.pages,visibleTo:d.visibleTo}})))
      setFields(template.fields); setAllowPaper(Boolean(template.allowPaper)); setAllowReassign(Boolean(template.allowReassign)); setSubject(template.subject ?? ''); setMessage(template.message ?? ''); setExpiryDays(template.expiryDays)
      setRemind(Boolean(template.reminders)); if (template.reminders) { setRemind(true); setAfterDays(template.reminders.afterDays); setEveryDays(template.reminders.everyDays) }
    })
  }, [template?.id])
  useEffect(() => {
    if (!source) return
    const draft = source
    void action.run(async () => {
      const response = await embedFetch(`/api/inkwell/envelopes/${encodeURIComponent(draft.id)}/artifacts/original`, { credentials: 'same-origin' })
      if (!response.ok) throw new Error('Could not load the draft’s PDF.')
      const bytes = new Uint8Array(await response.arrayBuffer())
      setFile(new File([bytes], draft.filename ?? 'document.pdf', { type: 'application/pdf' })); setPdf(bytes); setTitle(draft.title)
      setSigners(draft.signers.map((signer, index) => ({ language: signer.language, payment: signer.payment, paymentConsent: Boolean(signer.payment), delegates:signer.delegates,unresolvedIdentity:signer.unresolvedIdentity,witnessFor: signer.witnessFor, recipientRole: signer.role, witnesses: signer.witnesses, completedAt: signer.completedAt, name: signer.name, email: signer.group ? '' : signer.email, ...(signer.group ? { group: signer.group.id, groupLabel: groupSummary(signer.group) } : {}), accessCode: '', order: signer.order ?? index + 1, keep: Boolean(signer.accessCode), providerAuth: signer.providerAuth, sms: Boolean(signer.sms), phone: signer.phone ?? '', linkOnly: Boolean(signer.linkOnly), inPerson: Boolean(signer.inPerson), message: signer.message ?? '', includeWhen: signer.includeWhen, ...(correcting ? { values: signer.values, routeResult: signer.routeResult, signedAt: signer.signedAt, activatedAt: signer.activatedAt, removedAt: signer.removedAt } : {}), routingLocked: Boolean(correcting && (signer.activatedAt || signer.signedAt || signer.completedAt || signer.removedAt || signer.routeResult?.state === 'skipped' || currentSigners(draft).includes(index))), ...(correcting ? { existing: true, ...(signer.removedAt ? { removed: true } : {}), ...(signer.routeResult?.state === 'skipped' ? { locked: 'Skipped' } : signer.completedAt ? { locked: 'Completed' } : signer.signedAt ? { locked: 'Signed' } : signer.paper?.status === 'pending' ? { locked: 'Signed on paper' } : {}) } : {}) })))
      if (correcting) setSigner(Math.max(0, draft.signers.findIndex(signer => !signer.signedAt && !signer.removedAt && signer.routeResult?.state !== 'skipped' && signer.paper?.status !== 'pending')))
      if(draft.documents) setDocuments(await Promise.all(draft.documents.map(async(d,i)=>{const response=await embedFetch(`/api/inkwell/envelopes/${draft.id}/artifacts/document-${i}`,{credentials:'same-origin'});if(!response.ok)throw new Error('Could not load a draft document.');return{key:crypto.randomUUID(),file:new File([await response.blob()],d.filename,{type:'application/pdf'}),mode:d.mode,pages:d.pages,visibleTo:d.visibleTo}})))
      setFreeForm(Boolean(draft.freeForm)); setFields(draft.fields); setCopies((draft.copies ?? []).map(({ name, email, language, includeWhen }) => ({ name, email, language, ...(includeWhen ? { includeWhen } : {}) }))); setAllowPaper(Boolean(draft.allowPaper)); setAllowReassign(Boolean(draft.allowReassign)); setSubject(draft.subject ?? ''); setMessage(draft.message ?? '')
      setExpiryDays(Math.min(365, Math.max(1, Math.round((Date.parse(draft.expiresAt) - Date.now()) / 86_400_000))))
      if (draft.reminders) { setRemind(true); setAfterDays(draft.reminders.afterDays); setEveryDays(draft.reminders.everyDays) }
    })
  }, [source?.id])
  async function submit(event: FormEvent) {
    event.preventDefault()
    await action.run(async () => {
      if (!file || !pdf) throw new Error('Choose a PDF before saving.')
      for (const [index, recipient] of signers.entries()) {
        if (recipient.removed) continue
        const own = fields.filter(field => field.signer === index)
        if (recipient.recipientRole && !['signer','form_filler','witness'].includes(recipient.recipientRole) && own.length) throw new Error(`Remove fields from non-signing recipient ${index + 1}.`)
        if (recipient.recipientRole === 'form_filler' && (!own.length || own.some(field => ['signature','initials','stamp'].includes(field.type)))) throw new Error(`Place business fields only for form filler ${index + 1}.`)
      }
      if (recipientCount > 100) throw new Error('Use at most 100 recipients, including copies and reserved witnesses.');
      if (!freeForm && signers.some((recipient, index) => !recipient.removed && (!recipient.recipientRole || recipient.recipientRole === 'signer' || recipient.recipientRole === 'witness') && !fields.some(field => field.signer === index && field.type === 'signature'))) throw new Error('Place at least one signature field for every recipient.')
      if (correcting) {
        const correction = { id: correcting.id, signers: signers.map(({ group, name, email, order, accessCode, providerAuth, sms, phone, linkOnly, inPerson, includeWhen, message: note, removed, recipientRole, witnesses, delegates, unresolvedIdentity, payment, paymentConsent, language }) => removed ? { remove: true } : group ? { group, ...(recipientRole ? { role: recipientRole } : {}), ...(witnesses ? { witnesses } : {}) } : { name, email, order, language, payment: payment ?? null, paymentConsent: Boolean(paymentConsent), ...(delegates?{delegates}:{}), ...(unresolvedIdentity?{unresolvedIdentity:true}:{}), providerAuth: providerAuth || '', sms: Boolean(sms), phone: phone ?? '', ...(recipientRole ? { role: recipientRole } : {}), ...(witnesses ? { witnesses } : {}), includeWhen: includeWhen ?? null, message: note ?? '', linkOnly: Boolean(linkOnly), inPerson: Boolean(inPerson), ...(accessCode ? { accessCode } : {}) }), fields, copies, subject, message, ...(expiryChanged ? { expiresAt: new Date(Date.now() + expiryDays * 86_400_000).toISOString() } : {}) }
        await command('envelope.correct', correction)
        return onSaved(correcting.id)
      }
      const documentInput=documents.length?{documents:await Promise.all(documents.map(async d=>({
        uploadId:d.uploadId??await uploadDocument(d.file),
        mode:d.mode,...(d.visibleTo?{visibleTo:d.visibleTo}:{})
      })))}:{}
      if (asTemplate) {
        const templateDocument = wordMode
          ? wordFile ? { word: { filename: wordFile.name, docxBase64: await fileBase64(wordFile) }, merge: mergeValues(sampleValues) } : {}
          : { ...documentInput, filename: file.name, ...(documents.length ? {} : { pdfBase64: await fileBase64(file) }), fields }
        const saved = await command<{ id: string }>(template ? 'template.update' : 'template.save', { ...(template ? { id: template.id } : {}), ...templateDocument, customFields, title, roles: signers.map(({ payment, paymentConsent, name, recipientRole, witnesses, delegates, unresolvedIdentity, order, needsCode, providerAuth, sms, linkOnly, includeWhen, message: note }) => ({ payment: payment ?? null, paymentConsent: Boolean(paymentConsent), role: name, ...(delegates?{delegates}:{}),...(unresolvedIdentity?{unresolvedIdentity:true}:{}), ...(recipientRole?{action:recipientRole}:{}), ...(witnesses?{witnesses}:{}), order, ...(includeWhen ? { includeWhen } : {}), ...(needsCode ? { accessCode: true } : {}), ...(providerAuth ? {providerAuth}:{}), ...(sms ? {sms:true}:{}), linkOnly: Boolean(linkOnly), ...(note?.trim() ? { message: note } : {}) })), ...(subject.trim() ? { subject } : {}), ...(message.trim() ? { message } : {}), expiryDays, ...(allowPaper ? { allowPaperSigning: true } : {}), allowReassignment: allowReassign, reminders: remind ? { afterDays, everyDays } : null, tags: tags.split(',').map(tag => tag.trim()).filter(Boolean), folderId: folderId || null, approval: ruleInput(approval) })
        return onSaved(saved.id)
      }
      const input = { ...(microsoftUploadId?{microsoftUploadId}:{}), tags:tags.split(',').map(t=>t.trim()).filter(Boolean),...(freeForm ? { freeForm: true } : {}), ...documentInput, customFields, title, filename: file.name, ...(documents.length || generatedDraft ? {} : { pdfBase64: await fileBase64(file) }), signers: signers.map(({ payment, paymentConsent, accessCode, keep, message: note, role: _role, recipientRole, witnessFor: _witnessFor, completedAt: _completedAt, needsCode: _needsCode, routingLocked: _routingLocked, values: _values, routeResult: _routeResult, signedAt: _signedAt, activatedAt: _activatedAt, removedAt: _removedAt, linkOnly, group, groupLabel: _label, ...recipient }) => ({ payment: payment ?? null, paymentConsent: Boolean(paymentConsent), ...(group ? { group, language: recipient.language, ...(recipientRole ? { role: recipientRole } : {}), ...(recipient.witnesses ? { witnesses: recipient.witnesses } : {}), order: recipient.order, ...(recipient.includeWhen ? { includeWhen: recipient.includeWhen } : {}) } : { ...recipient, ...(recipientRole ? { role: recipientRole } : {}) }), linkOnly: Boolean(linkOnly), ...(accessCode ? { accessCode } : keep ? { keepAccessCode: true } : {}), ...(note?.trim() ? { message: note } : {}) })), fields, ...(subject.trim() ? { subject } : {}), ...(message.trim() ? { message } : {}), expiresAt: new Date(Date.now() + expiryDays * 86_400_000).toISOString(), ...(copies.length ? { copies } : {}), ...(allowPaper ? { allowPaperSigning: true } : {}), allowReassignment: allowReassign, reminders: remind ? { afterDays, everyDays } : null }
      const result = draft ? await command<{ id: string }>('envelope.update', { id: draft.id, ...input }) : await command<{ id: string }>('envelope.prepare', input)
      await onSaved(result.id)
    })
  }
  // ROUTE-008: a picked contact fills the first empty recipient (or a new one), or joins the copy recipients.
  function pick(contact: Contact, as: 'signer' | 'copy') {
    const person = { name: contact.name, email: contact.email }
    if (as === 'copy') { action.setError(copies.length >= 20 || recipientCount >= 100 ? 'An envelope has at most 20 copy recipients.' : ''); if (copies.length < 20 && recipientCount < 100) setCopies(current => [...current, person]); return }
    const empty = signers.findIndex(recipient => !recipient.name.trim() && !recipient.email.trim())
    if (empty >= 0) { setSigners(current => current.map((recipient, i) => i === empty ? { ...recipient, ...person } : recipient)); return }
    action.setError(recipientCount >= recipientLimit ? 'The recipient limit includes copy recipients and reserved witnesses.' : '')
    if (recipientCount < recipientLimit) setSigners(current => [...current, { ...person, accessCode: '', linkOnly: defaultLinkOnly, order: Math.max(...current.map(recipient => recipient.order)) + 1 }])
  }
  // TMPL-005: applying a matching template sets one recipient per role, in its routing order with its private message
  // and access-code need, keeping any name and email already typed in that place, and places every template field.
  async function applyTemplate(id: string) {
    const template = await offeredTemplate(id),matched=matches.find(m=>m.template.id===id)?.template.document,source=matched===undefined?undefined:template.documents?.[matched],matchedFields=source?template.fields.filter(f=>f.page>=source.pageStart&&f.page<source.pageStart+source.pages).map(f=>({...f,page:f.page-source.pageStart})):template.fields
    setSigners(current => template.roles.map((role, index) => ({ payment: role.payment, paymentConsent: Boolean(role.payment), name: current[index]?.name ?? '', email: current[index]?.email ?? '', language: current[index]?.language, accessCode: '', order: role.order, role: role.role, recipientRole:role.action, witnesses:role.witnesses, delegates:role.delegates,unresolvedIdentity:role.unresolvedIdentity, needsCode: Boolean(role.accessCode), providerAuth: role.providerAuth, sms: Boolean(role.sms), linkOnly: Boolean(role.linkOnly), includeWhen: role.includeWhen, message: role.message ?? '' })))
    const index=documents.findIndex(d=>d.key===matchingDocument),start=index<0?0:documents.slice(0,index).reduce((n,d)=>n+d.pages,0),end=index<0?Infinity:start+documents[index].pages
    setFields(current=>[...(index<0?[]:current.filter(f=>f.page<start||f.page>=end)),...matchedFields.map(field=>({...field,id:index<0?field.id:`d${index}-${field.id}`,page:field.page+start,document:undefined,documentPage:undefined}))]);setSigner(0);setMatches([])
  }
  async function changeDocuments(next:DocumentFile[]) {
    if(next.length>20||next.reduce((n,d)=>n+d.file.size,0)>100*1024*1024)throw new Error('Use at most 20 documents and 100 MiB in total.')
    const {PDFDocument}=await import('pdf-lib')
    const old=documents.length?documents:file?[{key:'primary',file,mode:'sign' as const,pages:(await PDFDocument.load(pdf!)).getPageCount()}]:[]
    const oldStarts=old.map((_,i)=>old.slice(0,i).reduce((n,d)=>n+d.pages,0)),starts=next.map((_,i)=>next.slice(0,i).reduce((n,d)=>n+d.pages,0))
    let preview=next[0].file
    if(next.length>1) {
      const combined=await PDFDocument.create()
      for(const d of next){const source=await PDFDocument.load(await d.file.arrayBuffer());for(const page of await combined.copyPages(source,source.getPageIndices()))combined.addPage(page)}
      preview=new File([(await combined.save()).slice().buffer],'combined.pdf',{type:'application/pdf'})
    }
    setDocuments(next);setPdf(new Uint8Array(await preview.arrayBuffer()));setFile(preview)
    if(matchingDocument&&!next.some(d=>d.key===matchingDocument)) {
      setMatchingDocument(undefined)
      setMatches([])
    }
    setFields(current=>current.flatMap(f=>{const before=old.findIndex((d,i)=>f.page>=oldStarts[i]&&f.page<oldStarts[i]+d.pages),after=next.findIndex(d=>d.key===old[before]?.key);return after<0||next[after].mode==='view'?[]:[{...f,page:starts[after]+f.page-oldStarts[before],document:undefined,documentPage:undefined,...(next[after].mode==='optional'?{required:false}:{})}]}))
  }
  async function inspectUpload(selected:File) {
    if(selected.size>25_000_000)throw new Error('A document must be no larger than 25 MB.')
    if(/\.docx$/i.test(selected.name)) {
      setConvertingWord(true)
      try {
        const result=await convertWord(selected)
        return {...result,input:{uploadId:result.uploadId},word:true}
      } finally {setConvertingWord(false)}
    }
    const uploadId=selected.size>2*1024*1024?await uploadDocument(selected):undefined
    return {file:selected,uploadId,input:uploadId?{uploadId}:{pdfBase64:await fileBase64(selected)},word:false}
  }
  function placeCarriedFields(found:Field[], pageStart=0, key?:string) {
    const needed=Math.min(recipientLimit,Math.max(0,...found.map(field=>field.signer+1)))
    if(found.length) {
      if(!freeForm)setFields(current=>[...current,...found.map(field=>key?{...field,id:`${key}-${field.id}`,page:pageStart+field.page}:field)])
      setSigners(current=>current.length>=needed?current:[...current,...Array.from({length:needed-current.length},(_,k)=>({name:'',email:'',accessCode:'',order:current.length+k+1}))])
    }
    setCarried(freeForm?0:found.length)
  }
  async function loadDocument(selected:File) {
    const upload=await inspectUpload(selected)
    const found=(await request<{fields:Field[]}>('/api/inkwell/documents/fields',upload.input)).fields
    const bytes=new Uint8Array(await upload.file.arrayBuffer()),{PDFDocument}=await import('pdf-lib')
    const pages=(await PDFDocument.load(bytes)).getPageCount()
    setMicrosoftUploadId(undefined);setFile(upload.file);setPdf(bytes)
    setFields([]);setMatches([])
    setDocuments([{key:'primary',file:upload.file,uploadId:upload.uploadId,mode:'sign',pages}])
    setMatchingDocument('primary')
    if(!title)setTitle(upload.file.name.replace(/\.pdf$/i,''))
    placeCarriedFields(found)
    if(!asTemplate&&!freeForm)setMatches(await findMatches(upload.input))
  }
  async function addDocument(selected:File) {
    const upload=await inspectUpload(selected)
    const {PDFDocument}=await import('pdf-lib'),added=await PDFDocument.load(await upload.file.arrayBuffer()),key=crypto.randomUUID()
    const primary=documents.length?documents:[{key:'primary',file:file!,mode:'sign' as const,pages:(await PDFDocument.load(pdf!)).getPageCount()}]
    const found=upload.word&&!freeForm?(await request<{fields:Field[]}>('/api/inkwell/documents/fields',upload.input)).fields:[]
    await changeDocuments([...primary,{key,file:upload.file,uploadId:upload.uploadId,mode:'sign',pages:added.getPageCount()}])
    setMatches([])
    setMatchingDocument(key)
    if(upload.word)placeCarriedFields(found,primary.reduce((pages,d)=>pages+d.pages,0),key)
    if(!asTemplate&&!freeForm)setMatches(await findMatches(upload.input))
  }
  async function importChest(id: string) {
    const { filename, pdfBase64 } = await request<{ filename: string; pdfBase64: string }>('/api/inkwell/chest/sources', { id })
    const bytes = Uint8Array.from(atob(pdfBase64), character => character.charCodeAt(0))
    await loadDocument(new File([bytes], filename, { type: 'application/pdf' }))
    if (localFile.current) localFile.current.value = ''
    setGoogleStatus('')
  }
  function updateSigner(index: number, key: keyof Recipient, value: string | number) { setSigners(current => current.map((recipient, i) => i === index ? { ...recipient, [key]: value } : recipient)) }
  async function previewWord(selected: File) {
    if (selected.size > 1024 * 1024) throw new Error('Choose a DOCX no larger than 1 MiB.')
    const response = await embedFetch('/api/inkwell/templates/word-preview', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: selected.name, docxBase64: await fileBase64(selected), merge: mergeValues(sampleValues) }),
    })
    if (!response.ok) {
      const failure = await response.json().catch(() => null) as { error?: string } | null
      throw new Error(failure?.error ?? 'Could not generate the sample PDF.')
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    const sample = new File([bytes], selected.name.replace(/\.docx$/i, '.pdf'), { type: 'application/pdf' })
    const input = sample.size > 2 * 1024 * 1024 ? { uploadId: await uploadDocument(sample) } : { pdfBase64: await fileBase64(sample) }
    const { fields } = await request<{ fields: Field[] }>('/api/inkwell/documents/fields', input)
    const needed = Math.max(1, ...fields.map(field => field.signer + 1))
    setFields(fields)
    setSigners(current => [
      ...current.slice(0, !template && current.every(person => !person.name) ? needed : current.length),
      ...Array.from({ length: Math.max(0, needed - current.length) }, (_, i) => ({ name: '', email: '', accessCode: '', order: current.length + i + 1, linkOnly: defaultLinkOnly })),
    ])
    setFile(sample); setPdf(bytes)
    if (!title) setTitle(selected.name.replace(/\.docx$/i, ''))
  }
  async function importGoogle(attachmentId?:string,self=false) {
   const value=await request<{filename:string;pdfBase64:string;sha256:string;participants?:{name:string;email:string}[];attachments?:{id:string;filename:string}[]}>('/api/inkwell/google',{kind:attachmentId?'attachment':googleKind,id:googleId,...(attachmentId?{attachmentId}:{})})
   if(value.attachments){setGoogleAttachments(value.attachments);setGoogleStatus('Choose an attached PDF.');return}
   const bytes=Uint8Array.from(atob(value.pdfBase64),character=>character.charCodeAt(0)),selected=new File([bytes],value.filename,{type:'application/pdf'}),{PDFDocument}=await import('pdf-lib')
   setMicrosoftUploadId(undefined);setFile(selected);setPdf(bytes);setDocuments([{key:'primary',file:selected,mode:'sign',pages:(await PDFDocument.load(bytes)).getPageCount()}]);setTitle(value.filename.replace(/\.pdf$/i,''));setFields([]);setMatches([]);setCarried(0)
   if(self||attachmentId&&gmailSelf){const {actor}=await request<{actor:{name:string;email:string}}>('/api/inkwell');setSigners([{name:actor.name,email:actor.email,order:1,accessCode:''}])}
   else if(value.participants?.length)setSigners(value.participants.map((person,i)=>({...person,order:i+1,accessCode:''})))
   setGoogleStatus(`Imported ${value.filename}. PDF fingerprint: ${value.sha256}. Review recipients and place fields before saving.`)
  }
  return <section className="iw-panel iw-prepare"><div className="iw-section-head"><div><h1>{template ? 'Edit template' : asTemplate ? 'New template' : correcting ? 'Correct envelope' : draft ? 'Edit draft' : 'Prepare an envelope'}</h1><p>{asTemplate ? 'Choose a PDF or Word template and name each role in routing order.' : correcting ? 'Signatures already given stay. A corrected or removed recipient’s old link stops working; whoever’s turn it is gets a new invitation.' : 'Upload the final PDF, set the routing order, then place fields.'}</p></div><button type="button" onClick={onCancel} disabled={action.busy}>Cancel</button></div>
    <form onSubmit={submit} className="iw-stack">
      {!source&&!template&&!wordMode&&googleAdministrator&&<fieldset className="iw-stack"><legend>Google Workspace</legend><p>Import a Drive PDF, Google Doc or Gmail attachment. Importing sends no invitation. Replies require a separately configured authenticated connection and an explicit envelope follow-up grant.</p><label>Google source<select aria-label="Google source" value={googleKind} onChange={event=>{setGoogleKind(event.target.value);setGoogleAttachments([])}}><option value="drive">Drive or Google Docs</option><option value="message">Gmail message</option></select></label><label>Google source ID<input value={googleId} onChange={event=>{setGoogleId(event.target.value);setGoogleAttachments([])}} maxLength={200}/></label><button type="button" className="iw-fit" disabled={!googleId||action.busy} onClick={()=>void action.run(()=>importGoogle())}>Open Google source</button>{googleAttachments.map(attachment=><div className="iw-actions" key={attachment.id}><span>{attachment.filename}</span><button type="button" disabled={action.busy} onClick={()=>void action.run(()=>importGoogle(attachment.id))}>Use attachment</button><button type="button" disabled={action.busy} onClick={()=>void action.run(()=>importGoogle(attachment.id,true))}>Sign attachment myself</button></div>)}{googleStatus&&<p role="status" style={{overflowWrap:'anywhere'}}>{googleStatus}</p>}</fieldset>}
      {!source&&!asTemplate&&canConfigurePayments&&<MicrosoftSource onLoad={proposal=>{const bytes=Uint8Array.from(atob(proposal.pdfBase64),c=>c.charCodeAt(0));setMicrosoftUploadId(proposal.uploadId);setFile(new File([bytes],proposal.filename,{type:'application/pdf'}));setPdf(bytes);setDocuments([]);setFields(proposal.fields);setCarried(proposal.fields.length);setTitle(proposal.filename.replace(/\.pdf$/i,''));setMatches([]);if(proposal.participants.length)setSigners(proposal.participants.map((p,i)=>({...p,accessCode:'',order:i+1,linkOnly:defaultLinkOnly})))}}/>}
      {asTemplate && !template && <label>Template document type<select disabled={action.busy} value={wordMode ? 'word' : 'pdf'} onChange={event => { resetDocument(); setWordFile(undefined); setWordMode(event.target.value === 'word') }}><option value="pdf">Fixed PDF</option><option value="word">Word template (DOCX)</option></select></label>}
      {!source && !template && !wordMode && !generatedDraft && chestSource && <ChestSourcePicker busy={action.busy} run={action.run} onPick={importChest}/>}
      <div className="iw-two">
        <label>{asTemplate ? 'Template name' : 'Envelope title'}<input required maxLength={200} disabled={Boolean(correcting)} value={title} onChange={event => setTitle(event.target.value)} /></label>
        {!wordMode && !generatedDraft && !correcting && <label>PDF or Word document<input ref={localFile} type="file" required={!file} accept={documentFileTypes} disabled={action.busy} onChange={event => {
          const selected=event.target.files?.[0]
          event.target.value=''
          if(!selected)return
          setMicrosoftUploadId(undefined);setFile(undefined);setPdf(undefined);setDocuments([]);setMatchingDocument(undefined)
          setFields([]);setMatches([]);setCarried(0)
          void action.run(()=>loadDocument(selected))
        }} /></label>}
      </div>
      {convertingWord&&<p role="status">Converting Word to PDF…</p>}
      {wordMode && <fieldset className="iw-stack" disabled={action.busy}>
        <legend>Word document</legend>
        {template?.word && <p className="iw-muted">Saved source: {template.word.filename}</p>}
        <label>{template?.word ? 'Replace Word source' : 'Word source'}<input type="file" accept=".docx" onChange={event => { const selected = event.target.files?.[0]; if (selected) { resetDocument(); setWordFile(selected) } }} /></label>
        <p>In Word, use <code>[[clientName]]</code> for a merge value and <code>{'{{signature:1}}'}</code> for the first role’s signature. Keep signing tags outside repeating and conditional sections.</p>
        {wordFile && <>
          <label>Sample merge values (JSON)<textarea rows={4} value={sampleValues} onChange={event => { setSampleValues(event.target.value); resetDocument() }} /></label>
          <button type="button" className="iw-fit" onClick={() => void action.run(() => previewWord(wordFile))}>Preview sample PDF</button>
        </>}
      </fieldset>}
      {file&&pdf&&!wordMode&&!generatedDraft&&!correcting&&!microsoftUploadId&&<OrderedDocuments signers={signers} copies={copies} documents={documents} busy={action.busy} onChange={next=>{if(next.length===documents.length&&next.every((d,i)=>d.key===documents[i].key&&d.mode===documents[i].mode)){setDocuments(next);return}void action.run(()=>changeDocuments(next))}} onAdd={selected=>void action.run(()=>addDocument(selected))}/>}
      {microsoftUploadId&&file&&<p role="status">Loaded Microsoft document: {file.name}</p>}
      {carried > 0 && <p className="iw-muted" role="status">Placed {carried} {carried === 1 ? 'field' : 'fields'} from the document’s own text tags and form fields. Check each one below; you can move, change or remove any of them.</p>}
      {matches.length > 0 && <TemplateOffer matches={matches} busy={action.busy} onApply={id => void action.run(() => applyTemplate(id))} onIgnore={() => setMatches([])} />}
      <fieldset disabled={action.busy}><legend>{asTemplate ? 'Roles' : 'Recipients'} <span>· in routing order; the same number signs at the same time</span></legend><div className="iw-stack">{!asTemplate && <ContactPicker onPick={pick} />}{signers.map((recipient, index) => recipient.removed ? null : <div key={index} className="iw-recipient"><input className="iw-order" disabled={Boolean(recipient.locked)} aria-label={`Recipient ${index + 1} routing order`} type="number" required min={1} max={100} step={1} value={recipient.order} onChange={event => updateSigner(index, 'order', Math.round(Number(event.target.value)))} />{!asTemplate && (!recipient.recipientRole || recipient.recipientRole === 'signer') && <GroupChoice label={`Recipient ${index + 1}`} groups={groups} value={recipient.group} disabled={Boolean(recipient.locked || recipient.existing && correcting)} onChange={group => setSigners(current => current.map((r, k) => k === index ? group ? { ...r, group: group.id, groupLabel: groupSummary(group), name: group.name, email: '', accessCode: '', keep: false, inPerson: false } : { ...r, group: undefined, groupLabel: undefined, name: '', email: '' } : r))} />}{recipient.group ? <span className="iw-muted">{recipient.groupLabel}</span> : <label><span className="iw-sr">Name</span><input aria-label={`${asTemplate ? 'Role' : 'Recipient'} ${index + 1} name`} disabled={Boolean(recipient.locked || !asTemplate && recipient.unresolvedIdentity)} placeholder={asTemplate ? 'Role, for example Client' : recipient.role ? `${recipient.role}: full name` : 'Full name'} required={asTemplate||!recipient.unresolvedIdentity} value={recipient.name} maxLength={160} onChange={event => updateSigner(index, 'name', event.target.value)} /></label>}{asTemplate ? <label className="iw-check"><input type="checkbox" aria-label={`Role ${index + 1} needs an access code`} checked={Boolean(recipient.needsCode)} onChange={event => setSigners(current => current.map((r, i) => i === index ? { ...r, needsCode: event.target.checked } : r))} />Access code at each send</label> : recipient.group ? null : <><label><span className="iw-sr">Email</span><input aria-label={`Recipient ${index + 1} email`} disabled={Boolean(recipient.locked || recipient.unresolvedIdentity)} placeholder="Email" type="email" required={!recipient.unresolvedIdentity} value={recipient.email} onChange={event => updateSigner(index, 'email', event.target.value)} /></label><label><span className="iw-sr">Access code</span><input aria-label={`Recipient ${index + 1} access code`} disabled={Boolean(recipient.locked)} required={recipient.needsCode} placeholder={recipient.keep ? 'Keep current code' : 'Access code'} autoComplete="off" pattern="\S{4,32}" title="4–32 characters, no spaces" maxLength={32} value={recipient.accessCode} onChange={event => updateSigner(index, 'accessCode', event.target.value)} /></label></>}<label style={recipient.inPerson ? { gridColumn: '2 / -1' } : recipient.sms || recipient.providerAuth ? {gridColumn:'1 / -1'} : undefined}><span className="iw-sr">Authentication</span><select aria-label={`${asTemplate ? 'Role' : 'Recipient'} ${index + 1} authentication`} disabled={Boolean(recipient.locked || recipient.unresolvedIdentity)} value={recipient.providerAuth || (recipient.inPerson ? 'person' : recipient.sms ? 'sms' : recipient.linkOnly ? 'link' : 'email')} onChange={event => setSigners(current => current.map((r, i) => i === index ? { ...r, providerAuth: ['identity','voice','knowledge'].includes(event.target.value) ? event.target.value as 'identity'|'voice'|'knowledge' : '', sms: event.target.value === 'sms', linkOnly: event.target.value === 'link', inPerson: event.target.value === 'person' } : r))}><option value="email">Email code</option>{!recipient.group && <option value="sms">SMS code</option>}{!recipient.group && <><option value="identity">Identity document and selfie</option><option value="voice">Voice-call code</option><option value="knowledge">Knowledge questions (US)</option></>}<option value="link">Link only</option>{!asTemplate && !recipient.group && (!recipient.recipientRole || recipient.recipientRole === 'signer') && <option value="person">In person (host attests)</option>}</select></label>{(recipient.sms || recipient.providerAuth==='voice') && !asTemplate && <label style={{gridColumn:'1 / -1'}}>{recipient.providerAuth==='voice'?'US phone number':'US mobile number'}<input aria-label={`Recipient ${index + 1} ${recipient.providerAuth==='voice'?'phone':'mobile'} number`} type="tel" required disabled={Boolean(recipient.locked)} placeholder="+1 202 555 0146" value={recipient.phone ?? ''} onChange={event=>updateSigner(index,'phone',event.target.value)} /></label>}{!asTemplate && !(correcting && (recipient.group || recipient.witnessFor !== undefined || recipient.unresolvedIdentity)) && <LanguageChoice label={`Recipient ${index + 1} language`} value={recipient.language} disabled={Boolean(recipient.locked)} onChange={language => updateSigner(index, 'language', language)} />}{!asTemplate && <RecipientRoleControls index={index} role={recipient.recipientRole ?? 'signer'} witnesses={recipient.witnesses} disabled={Boolean(correcting || recipient.locked)} remaining={100-recipientCount+(recipient.witnesses?.maximum ?? 0)} onChange={(recipientRole, witnesses) => setSigners(current => current.map((r,i) => i === index ? { ...r, recipientRole, witnesses, delegates:['specify_recipients','editor'].includes(recipientRole)?r.delegates:undefined } : r))} />}{<RecipientAuthority index={index} people={signers} disabled={Boolean(correcting || recipient.locked)} onChange={(place,changes)=>setSigners(current=>current.map((p,i)=>i===place?{...p,...changes,...(asTemplate?{name:p.name}:{})}:p))}/>}{(!recipient.recipientRole || recipient.recipientRole === 'signer' || recipient.payment) && <PaymentRequirementEditor label={`${asTemplate ? 'Role' : 'Recipient'} ${index + 1}`} value={recipient.payment} consent={recipient.paymentConsent} readOnly={!canConfigurePayments || Boolean(correcting || recipient.locked) || Boolean(recipient.recipientRole && recipient.recipientRole !== 'signer')} disabled={action.busy} onChange={(payment, paymentConsent) => setSigners(current => current.map((person, place) => place === index ? { ...person, payment, paymentConsent } : person))} />}{recipient.inPerson && <span className="iw-muted" style={{ gridColumn: '1 / -1' }}>In person · a host must confirm their identity; no signing invitation is emailed.</span>}{recipient.linkOnly && !recipient.locked && <span className="iw-muted" role="note">Anyone with this link can sign as {recipient.name || (asTemplate ? 'this role' : 'this recipient')}.</span>}{recipient.locked && <span className="iw-muted">{recipient.locked} · cannot change</span>}{signers.filter(r => !r.removed).length > 1 && !recipient.locked && <button className="iw-text-button" type="button" aria-label={`Remove recipient ${index + 1}`} onClick={() => { if (recipient.existing) { setSigners(current => current.map((r, i) => i === index ? { ...r, removed: true } : r)); setFields(current => current.filter(field => field.signer !== index)); return } setDocuments(current=>current.map(d=>({...d,...(d.visibleTo?{visibleTo:{...d.visibleTo,signers:d.visibleTo.signers.filter(n=>n!==index).map(n=>n>index?n-1:n)}}:{})}))); setSigners(current => current.filter((_, i) => i !== index)); setFields(current => current.filter(field => field.signer !== index).map(field => ({ ...field, signer: field.signer > index ? field.signer - 1 : field.signer }))); setSigner(0) }}>Remove</button>}</div>)}{recipientCount < recipientLimit && signers.length < 100 && <button className="iw-fit" type="button" onClick={() => setSigners(current => [...current, { name: '', email: '', accessCode: '', linkOnly: defaultLinkOnly, order: Math.max(...current.map(recipient => recipient.order)) + 1 }])}>{asTemplate ? 'Add role' : 'Add recipient'}</button>}</div></fieldset>
      {!correcting&&<CustomEnvelopeFields fields={customFields} onChange={setCustomFields} definitions={asTemplate}/>}
      {!correcting&&!asTemplate&&<label>Envelope tags<input value={tags} onChange={e=>setTags(e.target.value)} placeholder="Comma-separated tags"/></label>}
      {asTemplate && <div className="iw-two"><label>Tags<input placeholder="Comma-separated, for example W-9, vendors" value={tags} onChange={event => setTags(event.target.value)} /></label><label>Template folder<select value={folderId} disabled={Boolean(template && template.access !== 'manage')} onChange={event => setFolderId(event.target.value)}><option value="">My templates</option>{template?.folder && !folders.some(f => f.id === template.folder?.id) && <option value={template.folder.id}>{template.folder.name}</option>}{folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label></div>}
      {asTemplate && <RuleFields legend="Internal approval" value={approval} onChange={setApproval} />}
      {!asTemplate && <fieldset disabled={action.busy}><legend>Receive a copy <span>· the executed PDF and certificate when everyone has signed</span></legend><div className="iw-stack">{copies.map((copy, index) => <div key={index} className="iw-recipient"><span className="iw-order" aria-hidden="true"><Icon name="envelope" /></span><label><span className="iw-sr">Name</span><input aria-label={`Copy recipient ${index + 1} name`} placeholder="Full name" required value={copy.name} maxLength={100} onChange={event => setCopies(current => current.map((item, i) => i === index ? { ...item, name: event.target.value } : item))} /></label><label><span className="iw-sr">Email</span><input aria-label={`Copy recipient ${index + 1} email`} placeholder="Email" type="email" required value={copy.email} onChange={event => setCopies(current => current.map((item, i) => i === index ? { ...item, email: event.target.value } : item))} /></label><button className="iw-text-button" type="button" aria-label={`Remove copy recipient ${index + 1}`} onClick={() => {setDocuments(current=>current.map(d=>({...d,...(d.visibleTo?{visibleTo:{...d.visibleTo,copies:d.visibleTo.copies.filter(n=>n!==index).map(n=>n>index?n-1:n)}}:{})})));setCopies(current => current.filter((_, i) => i !== index))}}>Remove</button><LanguageChoice label={`Copy recipient ${index + 1} language`} value={copy.language} onChange={language => setCopies(current => current.map((item, i) => i === index ? { ...item, language } : item))} /><RoutingRuleEditor copy label={`Copy recipient ${index + 1}${copy.name ? `: ${copy.name}` : ''}`} value={copy.includeWhen} fields={fields} onChange={includeWhen => setCopies(current => current.map((item, i) => i === index ? { ...item, includeWhen } : item))} /></div>)}{copies.length < 20 && recipientCount < 100 && <button className="iw-fit" type="button" onClick={() => setCopies(current => [...current, { name: '', email: '' }])}>Add copy recipient</button>}</div></fieldset>}
      <fieldset disabled={action.busy}><legend>Message <span>· in each invitation; a private message goes only to its recipient</span></legend><div className="iw-stack"><label>Email subject<input maxLength={200} placeholder={`Please sign: ${title || 'your document'}`} value={subject} onChange={event => setSubject(event.target.value)} /></label><label>Message to everyone<textarea maxLength={2000} rows={3} value={message} onChange={event => setMessage(event.target.value)} /></label>{signers.map((recipient, index) => recipient.removed ? null : <label key={index}>Private message for {recipient.name || `recipient ${index + 1}`}<textarea maxLength={1000} rows={2} disabled={Boolean(recipient.locked)} value={recipient.message ?? ''} onChange={event => updateSigner(index, 'message', event.target.value)} /></label>)}</div></fieldset>
      <label className="iw-fit">Expires after (days)<input type="number" required min={1} max={365} step={1} disabled={action.busy} value={expiryDays} onChange={event => { setExpiryChanged(true); setExpiryDays(Math.round(Number(event.target.value))) }} /><small className="iw-muted">Recipients and you are warned three days before. You can extend it later.</small></label>
      {!correcting && <><label className="iw-check"><input type="checkbox" disabled={action.busy} checked={allowPaper} onChange={event => setAllowPaper(event.target.checked)} />Allow recipients to sign on paper and upload a scan for you to review</label>
      <label className="iw-check"><input type="checkbox" disabled={action.busy} checked={allowReassign} onChange={event => setAllowReassign(event.target.checked)} />Allow recipients to reassign their signing to someone else, with a reason</label>
      <label className="iw-check"><input type="checkbox" disabled={action.busy} checked={remind} onChange={event => setRemind(event.target.checked)} />Remind the recipients whose turn it is by email</label>
      {remind && <div className="iw-two"><label>First reminder after (business days)<input type="number" required min={1} max={30} step={1} disabled={action.busy} value={afterDays} onChange={event => setAfterDays(Math.round(Number(event.target.value)))} /></label><label>Then every (business days)<input type="number" required min={1} max={30} step={1} disabled={action.busy} value={everyDays} onChange={event => setEveryDays(Math.round(Number(event.target.value)))} /></label><small className="iw-muted">Business days are Monday to Friday, Eastern time; reminders go out from 9 am and stop once they sign.</small></div>}</>}
      {!asTemplate && !correcting && !generatedDraft && <div className="iw-stack"><label className="iw-check"><input type="checkbox" checked={freeForm} disabled={action.busy || !freeFormAllowed && !freeForm || signers.some(r => Boolean(r.recipientRole && r.recipientRole !== 'signer'))} onChange={event => { setFreeForm(event.target.checked); setFields([]); setMatches([]); setCarried(0) }} />Let each signer place their own fields (free-form)</label>{!freeFormAllowed && <p className="iw-muted">Free-form signing is off. An owner or admin can allow it in Settings; a free-form draft cannot be sent while it is off.</p>}{freeForm && <p className="iw-muted">No fields are placed by the sender. Each signer adds their own signature and any date, initials, name or text fields.</p>}</div>}
      {pdf && <FieldEditor pdf={pdf} readOnly={freeForm || wordMode} fields={freeForm && !correcting ? [] : fields} setFields={setFields} signer={signer} setSigner={setSigner} recipients={signers.map(recipient => ({ name: recipient.name, locked: Boolean(recipient.locked || recipient.removed) }))} asTemplate={asTemplate} busy={action.busy} />}
      <fieldset disabled={action.busy} className="iw-stack"><legend>Conditional routing</legend>{signers.map((recipient, index) => recipient.removed ? null : <RoutingRuleEditor key={index} label={`${asTemplate ? 'Role' : 'Recipient'} ${index + 1}${recipient.name ? `: ${recipient.name}` : ''}`} value={recipient.includeWhen} fields={fields} disabled={Boolean(recipient.routingLocked || recipient.locked)} onChange={includeWhen => setSigners(current => current.map((item, i) => i === index ? { ...item, includeWhen, routeResult: undefined } : item))} />)}{correcting && <p className="iw-muted">Routing conditions for activated, signed, skipped or removed recipients cannot change.</p>}</fieldset>
      <RoutingPreview signers={signers} fields={fields} copies={asTemplate ? [] : copies} />
      <ErrorNotice error={action.error} /><div className="iw-actions iw-submit"><button className="iw-primary" disabled={action.busy || !file} type="submit">{action.busy ? 'Saving…' : template ? 'Save new version' : asTemplate ? 'Save template' : correcting ? 'Save correction' : draft ? 'Save draft' : 'Save prepared envelope'}</button><p className="iw-muted">{asTemplate ? 'Each envelope sent from it is approved like any other before its first invitation.' : correcting ? 'Every change is recorded in the audit trail with its before and after values.' : 'A human must approve eligibility before the first invitation is sent.'}</p></div>
    </form>
  </section>
}


function LanguageChoice({ label, value = 'en', disabled, onChange }: { label: string; value?: SigningLanguage; disabled?: boolean; onChange: (language: SigningLanguage) => void }) {
  return <label className="iw-recipient-language">Language<select aria-label={label} value={value} disabled={disabled} onChange={event => {
    const language = event.target.value
    if (isSigningLanguage(language)) onChange(language)
  }}><option value="en" lang="en">English</option><option value="es" lang="es">Español</option></select></label>
}

type ChestPage = { files: {id:string; name:string}[]; nextCursor:string|null }

function ChestSourcePicker({ busy, run, onPick }: {
  busy: boolean; run: (action: () => Promise<void>) => Promise<void>; onPick: (id: string) => Promise<void>
}) {
  const [page, setPage] = useState<ChestPage>()
  const [selected, setSelected] = useState('')
  const [previous, setPrevious] = useState<string[]>([])
  async function show(cursor?: string) {
    setPage(await request<ChestPage>('/api/inkwell/chest/sources' + (cursor ? '?' + new URLSearchParams({ cursor }) : '')))
    setSelected('')
  }
  return <fieldset className="iw-stack" disabled={busy}>
    <legend>Chest</legend>
    {!page ? <button type="button" className="iw-fit" onClick={() => void run(() => show())}>Browse Chest PDFs</button> : <>
      {page.files.length ? <label>Chest PDF<select aria-label="Chest PDF" value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="">Choose a PDF</option>
        {page.files.map(file => <option key={file.id} value={file.id}>{file.name}</option>)}
      </select></label> : <p role="status">No PDFs on this page.</p>}
      <div className="iw-actions">
        <button type="button" disabled={!selected} onClick={() => void run(() => onPick(selected))}>Use Chest PDF</button>
        {previous.length > 0 && <button type="button" onClick={() => void run(async () => {
          await show(previous.at(-2))
          setPrevious(previous.slice(0, -1))
        })}>Previous Chest page</button>}
        {page.nextCursor && <button type="button" onClick={() => {
          const cursor = page.nextCursor!
          void run(async () => { await show(cursor); setPrevious([...previous, cursor]) })
        }}>Next Chest page</button>}
      </div>
    </>}
  </fieldset>
}
