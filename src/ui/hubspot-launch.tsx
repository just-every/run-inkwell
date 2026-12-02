import { useState } from 'react'
import { request } from './types'
import { ErrorNotice, useAction } from './feedback'
import type { Template } from './templates'
import { mergeValues } from './word-merge'
type Mapping={field:string;property:string;readOnly:boolean;merge?:boolean}
export type CrmTemplate = Pick<Template, 'id' | 'title' | 'word'>
export function HubspotLaunch({provider="hubspot",configured,templates,onPrepared}:{provider?:"hubspot"|"salesforce";configured:boolean;templates:CrmTemplate[];onPrepared:(id:string)=>Promise<void>}) {
 const salesforce=provider==='salesforce',label=salesforce?'Salesforce':'HubSpot'
 const [recordType,setRecordType]=useState<string>(salesforce?'Opportunity':'deals'),[recordId,setRecordId]=useState(''),[templateId,setTemplateId]=useState(''),[name,setName]=useState(''),[email,setEmail]=useState(''),[consent,setConsent]=useState(false),[send,setSend]=useState(false),[mappings,setMappings]=useState<Mapping[]>([])
 const [contactId, setContactId] = useState('')
 const linkedContactId = !salesforce && recordType === 'deals' ? contactId.trim() : ''
 const needsRecipient = !['contacts','Contact'].includes(recordType) && !linkedContactId
 const action=useAction()
 const [merge, setMerge] = useState('{}')
 const word = !salesforce && Boolean(templates.find(t => t.id === templateId)?.word)
 const sendAfterPrepare = !word && send
 function updateMapping(index: number, change: Partial<Mapping>) {
   setMappings(values => values.map((mapping, i) => i === index ? { ...mapping, ...change } : mapping))
   setConsent(false)
 }
 return <section className="iw-stack" aria-label={`Prepare from ${label}`}>
  <h3>Prepare from a CRM record</h3><p>Choose the exact record and template. Imported fields record their native source. Follow-up always needs a separate per-envelope grant; a CRM owner receives no new document access.</p><ErrorNotice error={action.error}/>
  <form className="iw-stack" onSubmit={e=>{e.preventDefault();void action.run(async()=>{
    const object = recordType
    const wordInput = word ? {
      merge: mergeValues(merge),
      mergeMappings: mappings.filter(mapping => mapping.merge).map(({ field, property }) => ({ field, object, property })),
    } : {}
    const fields = mappings.filter(mapping => !mapping.merge).map(({ field, property, readOnly }) => ({ field, object, property, readOnly }))
    const result = await request<{ id: string }>(`/api/inkwell/${provider}/prepare`, {
      commandId: crypto.randomUUID(), consent, recordType, recordId,
      ...(linkedContactId ? { contactId: linkedContactId } : {}), templateId, recipients: email ? [{ name, email }] : undefined,
      mappings: fields, send: sendAfterPrepare, ...wordInput,
    })
    await onPrepared(result.id)
  })}}>
   <label>CRM record type<select value={recordType} onChange={e=>{setRecordType(e.target.value as typeof recordType);setConsent(false)}}>{salesforce?<><option>Opportunity</option><option>Account</option><option>Contact</option></>:<><option value="deals">Deal</option><option value="contacts">Contact</option></>}</select></label>
   <label>CRM record ID<input required value={recordId} onChange={e=>{setRecordId(e.target.value);setConsent(false)}} maxLength={100}/></label>
   {!salesforce && recordType === 'deals' && <label>HubSpot contact ID (optional)<input value={contactId} maxLength={100}
     onChange={event => { setContactId(event.target.value); setConsent(false) }} /></label>}
   <label>CRM agreement template<select required value={templateId} onChange={e=>{setTemplateId(e.target.value);setMappings([]);setSend(false);setMerge('{}');setConsent(false)}}><option value="">Choose a template</option>{templates.filter(t=>!salesforce||!t.word).map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
   {word && <label>Word merge values (JSON)<textarea rows={5} value={merge} onChange={e=>{setMerge(e.target.value);setConsent(false)}} /></label>}
   <label>CRM recipient name<input value={name} onChange={e=>{setName(e.target.value);setConsent(false)}} required={needsRecipient} maxLength={200}/></label>
   <label>CRM recipient email<input type="email" value={email} onChange={e=>{setEmail(e.target.value);setConsent(false)}} required={needsRecipient} maxLength={254}/></label>
   <p>For a selected contact, leave the recipient blank to use the contact’s native name and email. Choose a template with one recipient role.</p>
   {mappings.map((mapping,index)=><fieldset key={index} className="iw-stack"><legend>CRM field mapping {index+1}</legend>{word && <label className="iw-check"><input type="checkbox" checked={Boolean(mapping.merge)} onChange={e=>updateMapping(index,{merge:e.target.checked})}/>Merge into the Word document</label>}<label>{mapping.merge ? 'Word merge tag name' : 'Template field ID'}<input required value={mapping.field} onChange={e=>updateMapping(index,{field:e.target.value})}/></label><label>{salesforce?'Salesforce field':'HubSpot property'}<input required value={mapping.property} onChange={e=>updateMapping(index,{property:e.target.value})}/></label>{!mapping.merge && <label className="iw-check"><input type="checkbox" checked={mapping.readOnly} onChange={e=>updateMapping(index,{readOnly:e.target.checked})}/>Read-only value</label>}<button type="button" onClick={()=>{setMappings(v=>v.filter((_,i)=>i!==index));setConsent(false)}}>Remove mapping {index+1}</button></fieldset>)}
   <button className="iw-fit" type="button" onClick={()=>{setMappings(v=>[...v,{field:'',property:'',readOnly:true,merge:word}]);setConsent(false)}}>Add CRM field mapping</button>
   {!word && <label className="iw-check"><input type="checkbox" checked={send} onChange={e=>{setSend(e.target.checked);setConsent(false)}}/>Send under the integration sending policy after preparation</label>}
   <label className="iw-check"><input type="checkbox" required checked={consent} onChange={e=>setConsent(e.target.checked)}/>{salesforce?'I authorize Inkwell to read this selected Salesforce record, merge the listed fields into this template, and return completion status, executed fields and one executed PDF to the same record. This grants no additional envelope access, sending consent or follow-up authority.':'I authorize Inkwell to read these selected HubSpot records, merge the listed properties into this template, and write completion status, executed key fields, custom metadata and one private executed PDF with one timeline note back to this record. This grants no additional envelope access, sending consent or follow-up authority.'}</label>
   <button className="iw-fit" disabled={action.busy||!configured||!templateId||!consent}>{sendAfterPrepare?'Prepare and request integration send':'Prepare CRM draft'}</button>
  </form>
 </section>
}
