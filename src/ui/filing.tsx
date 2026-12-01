import { useEffect, useState } from 'react'
import { request, dateTime } from './types'
import { ErrorNotice, useAction } from './feedback'

import type { FilingProvider as Provider } from '../inkwell/filing-provider'
type Rule = { template_id:string; provider:Provider; folder:string; enabled:number; version:number; at:string }
type Job = { envelope_id:string; title:string; provider:Provider; folder:string; kind:string; state:string; remote_id:string|null; filed_at:string|null; folder_ref:string|null;resolved_folder:string|null;folder_repair_json:string|null }
type View = { owner:boolean;providers:Record<Provider,boolean>; rules:Rule[]; jobs:Job[]; consent:string }
const providerNames: Record<Provider, string> = { box:'Box', dropbox:'Dropbox', google:'Google Drive', sharepoint:'SharePoint', chest:'Chest' }
const folderLabels: Record<Provider, string> = { box:'Box folder ID', dropbox:'Dropbox folder path', google:'Google Drive folder ID', sharepoint:'SharePoint drive and folder IDs', chest:'Chest folder ID' }

export function FilingSettings({ templates }: { templates:{id:string;title:string}[] }) {
 const [view,setView] = useState<View>(), [templateId,setTemplateId] = useState(''), [provider,setProvider] = useState<Provider>('box')
 const [folder,setFolder] = useState(''), [enabled,setEnabled] = useState(false), [consent,setConsent] = useState(false), [saved,setSaved] = useState(false)
 const action = useAction()
 const load = async () => { setView(await request<View>('/api/inkwell/filing')) }
 useEffect(()=>{ void action.run(load) },[])
 const rule = view?.rules.find(row=>row.template_id===templateId && row.provider===provider)
 useEffect(()=>{ setFolder(rule?.folder??'');setEnabled(Boolean(rule?.enabled));setConsent(false) },[templateId,provider,rule?.version])
 return <section className="iw-panel iw-stack" aria-label="Automatic filing">
  <h2>Automatic filing</h2>
  <p>File completed PDFs and certificates to a provider folder for each template. Provider folders must already exist. Existing remote files are verified before a retry is accepted.</p>
  <ErrorNotice error={action.error}/>
  {view && <form className="iw-stack" onSubmit={event=>{event.preventDefault();void action.run(async()=>{
   await request('/api/inkwell/filing',{commandId:crypto.randomUUID(),templateId,provider,folder,enabled,consent,expectedVersion:rule?.version??0})
   await load();setSaved(true)
  })}}>
   <label>Filing template<select aria-label="Filing template" required value={templateId} onChange={event=>{setTemplateId(event.target.value);setSaved(false)}}><option value="">Choose a template</option>{templates.map(template=><option key={template.id} value={template.id}>{template.title}</option>)}</select></label>
   <label>Filing provider<select aria-label="Filing provider" value={provider} onChange={event=>{setProvider(event.target.value as Provider);setSaved(false)}}><option value="box">Box</option><option value="dropbox">Dropbox</option><option value="google">Google Drive</option><option value="sharepoint">SharePoint</option><option value="chest">Chest</option></select></label>
   <p role="status">{providerNames[provider]} credential {view.providers[provider]?'configured':'not configured; ask your installation administrator to connect this provider'}.</p>
   <label>{folderLabels[provider]}<input required={provider!=='dropbox'} value={folder} onChange={event=>{setFolder(event.target.value);setConsent(false);setSaved(false)}} maxLength={1000} placeholder={provider==='box'?'123456789':provider==='dropbox'?'/Completed agreements':undefined}/></label>
   <label className="iw-check"><input type="checkbox" checked={enabled} onChange={event=>{setEnabled(event.target.checked);setConsent(false)}}/>Enable automatic filing for this template and provider</label>
   {enabled && <label className="iw-check"><input type="checkbox" required checked={consent} onChange={event=>setConsent(event.target.checked)}/>{view.consent}</label>}
   <button className="iw-fit" type="submit" disabled={action.busy || !templateId || enabled && (!consent || !view.providers[provider])}>Save filing rule</button>
  </form>}
  {saved && <p role="status">Filing rule saved.</p>}
  {view && <><h3>Saved filing rules</h3>{view.rules.length?<ul className="iw-contact-results">{view.rules.map(row=><li key={row.template_id+row.provider}><span><strong>{templates.find(t=>t.id===row.template_id)?.title??'Removed template'}</strong><small style={{fontSize:13}}>{providerNames[row.provider]} · {row.folder||'Root folder'} · {row.enabled?'Enabled':'Disabled'}</small></span></li>)}</ul>:<p>No filing rules yet.</p>}
   <h3>Recent filing</h3>{view.jobs.length?<ul className="iw-contact-results" aria-label="Filing receipts">{view.jobs.map(job=><li key={JSON.stringify([job.envelope_id,job.provider,job.folder,job.kind])} style={{flexWrap:'wrap'}}><span style={{minWidth:0,overflowWrap:'anywhere'}}><strong>{job.title}</strong><small style={{fontSize:13}}>{providerNames[job.provider]} · {job.kind==='signed'?'Completed PDF':'Certificate'} · {job.folder||'Root folder'}</small><small style={{fontSize:13}}>{job.state==='filed'?`Filed · ${dateTime(job.filed_at!)} · reference ${job.remote_id}`:job.state==='uncertain'?'Unconfirmed; retry verifies the existing remote file before accepting it.':job.state==='sending'?'Filing in progress. A retry becomes available if this attempt is interrupted.':job.state==='cancelled'?'Cancelled because the filing rule was disabled.':'Waiting to file'}</small>{job.folder_repair_json&&<><p>{job.folder_ref?'Folder moved:':'Proposed legacy destination:'} {JSON.parse(job.folder_repair_json).from} → {JSON.parse(job.folder_repair_json).to}. {job.folder_ref?'The destination identity is unchanged; owner approval is required.':'The selected folder contains the exact existing artifact. Owner approval is required; inspection grants no replay authority.'}</p>{view.owner&&<button type="button" disabled={action.busy} onClick={()=>void action.run(async()=>{await request('/api/inkwell/filing/retry',{id:job.envelope_id,folder:job.folder,kind:job.kind,approveFolderRepair:true,proposal:JSON.parse(job.folder_repair_json!)});await load()})}>Approve folder repair</button>}</>}{view.owner&&job.provider==='dropbox'&&job.state==='uncertain'&&!job.folder_ref&&!job.folder_repair_json&&<LegacyFolderRepair job={job} done={load}/>}</span>{['uncertain','sending','pending'].includes(job.state)&&<button type="button" disabled={action.busy} onClick={()=>void action.run(async()=>{await request('/api/inkwell/filing/retry',{id:job.envelope_id});await load()})}>Retry filing</button>}</li>)}</ul>:<p>No completed envelopes have been filed yet.</p>}
   <button type="button" className="iw-fit" disabled={action.busy} onClick={()=>void action.run(load)}>Refresh filing status</button>
  </>}
 </section>
}


function LegacyFolderRepair({job,done}:{job:Job;done:()=>Promise<void>}){
 const [folder,setFolder]=useState(''),action=useAction()
 return <form className="iw-stack" onSubmit={event=>{event.preventDefault();void action.run(async()=>{
  await request('/api/inkwell/filing/retry',{id:job.envelope_id,folder:job.folder,kind:job.kind,inspectLegacyFolder:true,replacementFolder:folder});await done()
 })}}>
  <p>This older job has no saved folder identity. Inspection verifies an existing exact artifact and never uploads it.</p>
  <ErrorNotice error={action.error}/>
  <label>Inspect legacy Dropbox folder<input required value={folder} onChange={event=>setFolder(event.target.value)} placeholder="/Completed agreements"/></label>
  <button type="submit" disabled={action.busy}>Inspect existing artifact</button>
 </form>
}
