import { embedFetch } from './embed-client'
import { useState } from 'react'
import type { EnvelopeDocument } from '../inkwell/documents'
import { request } from './types'
export const documentFileTypes='.pdf,application/pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export type DocumentFile={key:string;file:File;mode:EnvelopeDocument['mode'];pages:number;visibleTo?:EnvelopeDocument['visibleTo'];uploadId?:string;existing?:number}

export async function convertWord(file:File) {
 const response=await embedFetch('/api/inkwell/documents/word',{
  method:'POST',credentials:'same-origin',headers:{'x-inkwell-filename':encodeURIComponent(file.name)},body:file,
 })
 if(!response.ok) {
  const result=await response.json().catch(()=>null)
  const message=result&&typeof result==='object'&&'error' in result&&typeof result.error==='string'?result.error:undefined
  throw new Error(message??'Could not convert this Word document. Try again or upload a PDF.')
 }
 const uploadId=response.headers.get('x-inkwell-upload-id')
 if(!uploadId)throw new Error('Could not stage the converted PDF. Upload the Word document again.')
 return {file:new File([await response.blob()],file.name.trim().replace(/\.docx$/i,'.pdf'),{type:'application/pdf'}),uploadId}
}
export async function uploadDocument(file:File) {
 const upload=await request<{id:string;chunkBytes:number}>('/api/inkwell/documents/uploads',{filename:file.name,bytes:file.size})
 for(let offset=0,part=0;offset<file.size;offset+=upload.chunkBytes,part++){
  const response=await embedFetch(`/api/inkwell/documents/uploads/${upload.id}/parts/${part}`,{method:'PUT',credentials:'same-origin',headers:{'content-type':'application/octet-stream'},body:file.slice(offset,offset+upload.chunkBytes)})
  if(!response.ok)throw new Error('Document upload interrupted. Save again to retry.')
 }
 return upload.id
}
export function OrderedDocuments({documents,busy,onChange,onAdd,signers,copies}:{documents:DocumentFile[];signers:{name:string}[];copies:{name:string}[];busy:boolean;onChange:(docs:DocumentFile[])=>void;onAdd:(file:File)=>void}) {
 const [uploadFocused,setUploadFocused]=useState(false)
 return <section className="iw-stack" aria-label="Envelope documents"><h2>Documents in this envelope</h2><p>Up to 20 PDF or Word documents, 25 MB each and 100 MiB in total. Visible recipients sign required documents in one session; view-only documents have no fields.</p><ol className="iw-stack">{documents.map((d,i)=><li className="iw-stack" key={d.key}><strong>{d.file.name}</strong><label>Document {i+1} signing requirement<select aria-label={`Document ${i+1} signing requirement`} disabled={busy} value={d.mode} onChange={e=>onChange(documents.map((v,k)=>k===i?{...v,mode:e.target.value as DocumentFile['mode']}:v))}><option value="sign">Required to sign</option><option value="optional">Optional to sign</option><option value="view">View only</option></select></label><fieldset className="iw-stack"><legend>Document {i+1} visible to</legend><p>Hidden documents are excluded from signing, downloads and completed copies. Remove a recipient’s fields before hiding their document.</p>{(['signers','copies'] as const).map(kind=>(kind==='signers'?signers:copies).map((person,k)=><label className="iw-check" key={`${kind}-${k}`}><input type="checkbox" disabled={busy} checked={!d.visibleTo||d.visibleTo[kind].includes(k)} onChange={e=>{const audience=d.visibleTo??{signers:signers.map((_,n)=>n),copies:copies.map((_,n)=>n)};onChange(documents.map((v,n)=>n===i?{...v,visibleTo:{...audience,[kind]:e.target.checked?[...audience[kind],k]:audience[kind].filter(n=>n!==k)}}:v))}}/>{kind==='signers'?'Recipient':'Copy recipient'} {k+1}: {person.name||'unnamed'}</label>))}</fieldset><div className="iw-actions"><button type="button" disabled={busy||i===0} onClick={()=>{const next=[...documents];[next[i-1],next[i]]=[next[i],next[i-1]];onChange(next)}}>Move {d.file.name} up</button><button type="button" disabled={busy||i===documents.length-1} onClick={()=>{const next=[...documents];[next[i+1],next[i]]=[next[i],next[i+1]];onChange(next)}}>Move {d.file.name} down</button><button type="button" disabled={busy||documents.length===1} onClick={()=>onChange(documents.filter((_,k)=>k!==i))}>Remove {d.file.name}</button></div></li>)}</ol><label>Additional PDF or Word document<input type="file" accept={documentFileTypes} onFocus={()=>setUploadFocused(true)} onBlur={()=>setUploadFocused(false)} style={uploadFocused?{outline:'2px solid var(--rer-focus)',outlineOffset:2}:undefined} disabled={busy||documents.length>=20} onChange={e=>{const file=e.target.files?.[0];if(file)onAdd(file);e.target.value=''}}/></label></section>
}
