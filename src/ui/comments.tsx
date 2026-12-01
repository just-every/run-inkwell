import { localized, type SigningLanguage } from '../inkwell/signing-language'
import { useEffect, useState, type ReactNode } from 'react'
import { dateTime, request } from './types'
import { ErrorNotice, useAction } from './feedback'

type Party = {key:string;name:string;self:boolean}
type Thread = {id:string;page:number;canShare:boolean;messages:{name:string;at:string;text:string}[];audience:{kind:string;signer?:number;member?:number;email?:string}[]}
type View = {threads:Thread[];parties:Party[];canWrite:boolean;pages:number}
export type ShareQuestion = (text: string, page: number, commandId: string) => Promise<void>
/** SIGNX-009 extends the existing stacked document controls; no new visual system. */
export function Comments({ base, language, children }: {base:string;language?:SigningLanguage;children?: (shareQuestion?: ShareQuestion) => ReactNode}) {
 const t = localized(language)
 const [view,setView]=useState<View>(),[body,setBody]=useState(''),[page,setPage]=useState(1),[audience,setAudience]=useState<string[]>([]),action=useAction()
 const refresh=async()=>setView(await request<View>(`${base}/comments`))
 useEffect(()=>{let live=true;void request<View>(`${base}/comments`).then(v=>{if(live)setView(v)}).catch(()=>{});return()=>{live=false}},[base])
 const write=(input:object,commandId:string=crypto.randomUUID())=>request(`${base}/comments`,{...input,commandId})
 const post=async(input:object)=>{await write(input);await refresh()}
 const self=view?.parties.find(p=>p.self&&p.key!=='sender')
 const shareQuestion: ShareQuestion | undefined=view?.canWrite&&self ? async(text,page,commandId)=>{
  await write({action:'create',page,text,audience:['sender',self.key]},commandId)
  void refresh().catch(()=>{})
 } : undefined
 return <>{view&&<section className="iw-stack iw-callout" aria-label={t('Document comments', 'Comentarios del documento')}><details className="iw-audit-trail"><summary>{t('Document comments', 'Comentarios del documento')}</summary><div className="iw-stack"><p>{t('Only the parties explicitly selected by a thread’s author can read it. Replies keep the same audience.', 'Solo las personas que elija quien inicia la conversación pueden leerla. Las respuestas se comparten con las mismas personas.')}</p>
 {view.threads.length===0&&<p>{t('No comments shared with you.', 'No se han compartido comentarios con usted.')}</p>}
 {view.threads.map(thread=><CommentThread language={language} key={thread.id} thread={thread} parties={view.parties} canWrite={view.canWrite} post={post}/>)}
 {view.canWrite&&<form className="iw-stack" onSubmit={e=>{e.preventDefault();void action.run(async()=>{await post({action:'create',page:page-1,text:body,audience});setBody('');setAudience([])})}}><h3>{t('Start a thread', 'Iniciar una conversación')}</h3><label>{t('Comment page', 'Página del comentario')}<input type="number" required min={1} max={view.pages} value={page} onChange={e=>setPage(Number(e.target.value))}/></label><label>{t('New comment', 'Nuevo comentario')}<textarea required maxLength={4000} value={body} onChange={e=>setBody(e.target.value)}/></label><Audience language={language} parties={view.parties} selected={audience} setSelected={setAudience}/><button className="iw-fit" disabled={action.busy||!audience.length}>{t('Post comment', 'Publicar comentario')}</button></form>}
 {!view.canWrite&&<p>{t('Comments are read-only for this session.', 'Los comentarios son de solo lectura en esta sesión.')}</p>}<ErrorNotice error={action.error}/></div></details></section>}{children?.(shareQuestion)}</>
}
function Audience({language,parties,selected,setSelected}:{language?:SigningLanguage;parties:Party[];selected:string[];setSelected:(values:string[])=>void}) {
 const t = localized(language)
 return <fieldset className="iw-stack"><legend>{t('Who can read this thread?', '¿Quién puede leer esta conversación?')}</legend>{parties.map(p=><label className="iw-check" key={p.key}><input type="checkbox" checked={selected.includes(p.key)} onChange={e=>setSelected(e.target.checked?[...selected,p.key]:selected.filter(k=>k!==p.key))}/>{p.name}{p.self?t(' (you)', ' (usted)'):''}</label>)}</fieldset>
}
function CommentThread({language,thread,parties,canWrite,post}:{language?:SigningLanguage;thread:Thread;parties:Party[];canWrite:boolean;post:(input:object)=>Promise<void>}) {
 const t = localized(language)
 const [reply,setReply]=useState(''),[sharing,setSharing]=useState(false),[audience,setAudience]=useState<string[]>([]),action=useAction()
 return <article className="iw-stack" aria-label={t(`Thread on page ${thread.page+1}`, `Conversación en la página ${thread.page+1}`)}><h3>{t('Page', 'Página')} {thread.page+1}</h3><p>{t('Audience:', 'Quién puede leer:')} {thread.audience.map(a=>a.kind==='sender'?t('Sender', 'Remitente'):a.email).join(', ')}</p>
 <ol className="iw-stack">{thread.messages.map((m,i)=><li key={i}><strong>{m.name}</strong> · <time dateTime={m.at}>{dateTime(m.at, language)}</time><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{m.text}</p></li>)}</ol>
 {canWrite&&<><form className="iw-stack" onSubmit={e=>{e.preventDefault();void action.run(async()=>{await post({action:'reply',thread:thread.id,text:reply});setReply('')})}}><label>{t('Reply on page', 'Responder en la página')} {thread.page+1}<textarea required maxLength={4000} value={reply} onChange={e=>setReply(e.target.value)}/></label><button className="iw-fit" disabled={action.busy}>{t('Post reply', 'Publicar respuesta')}</button></form>
 {thread.canShare&&<><button className="iw-fit" disabled={action.busy} onClick={()=>{setSharing(v=>!v);setAudience([])}}>{t('Change thread audience', 'Cambiar quién puede leer la conversación')}</button>{sharing&&<form className="iw-stack" onSubmit={e=>{e.preventDefault();void action.run(async()=>{await post({action:'audience',thread:thread.id,audience});setSharing(false)})}}><p>{t('Select every current identity who should read the full thread. A replacement recipient does not inherit earlier access.', 'Seleccione a cada persona actual que deba leer toda la conversación. Los destinatarios que sustituyan a otra persona no heredan su acceso.')}</p><Audience language={language} parties={parties} selected={audience} setSelected={setAudience}/><button className="iw-fit" disabled={action.busy||!audience.length}>{t('Save thread audience', 'Guardar quién puede leer la conversación')}</button></form>}</>}
 </>}<ErrorNotice error={action.error}/></article>
}
