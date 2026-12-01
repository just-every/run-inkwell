// DELIV-008: the signed-in person's activity feed (every notice about envelopes they sent or may edit) and their choice
// of where each kind of notice also goes: email, Slack, Microsoft Teams or Nook.
import { useEffect, useState, type FormEvent } from 'react'
import { dateTime, request } from './types'
import { ErrorNotice, useAction } from './feedback'
import type { OnboardingActivity, OnboardingReceipt } from '../inkwell/onboarding-tasks'

type Notice = { id: string; envelopeId: string; event: string; at: string; title: string; recipient: string; posts: { channel: string; state: string; result: string }[] }
type Settings = { canReconcile:boolean; events: string[]; channels: string[]; choices: Record<string, Record<string, boolean>>; connected: Record<string, string | null>; examples: Record<string, string> }
const eventNames: Record<string, string> = { identity_locked: 'Verification locked', followup: 'Signer follow-up', viewed: 'Viewed', signed: 'Signed', declined: 'Declined', completed: 'Completed', bounced: 'Bounced', expiring: 'Expiring', retention: 'Retention', send_held: 'Sending held', usage_cap: 'SMS usage', approval: 'Internal approval' }
const channelNames: Record<string, string> = { email: 'Email', slack: 'Slack', teams: 'Microsoft Teams', nook: 'Nook' }
const line = (notice: Notice) => ({ identity_locked: notice.recipient, followup: notice.recipient, viewed: `${notice.recipient} viewed it`, signed: `${notice.recipient} signed`, declined: `${notice.recipient} declined`, completed: 'Everyone has signed', bounced: `The invitation to ${notice.recipient} bounced`, expiring: 'Expires soon', retention: 'Will be purged under the retention rule', approval: notice.recipient, send_held: notice.recipient, usage_cap: notice.recipient } as Record<string, string>)[notice.event] ?? notice.event

export function Activity({ onOpen, onImport, onUsage }: { onOpen: (id: string) => void; onImport?: () => void; onUsage?: () => void }) {
  const [notices, setNotices] = useState<Notice[]>()
  const action = useAction()
  useEffect(() => { void action.run(async () => setNotices((await request<{ notices: Notice[] }>('/api/inkwell/notices')).notices)) }, [])
  return <><OnboardingTasks onOpen={onOpen} /><section className="iw-panel iw-stack" aria-label="Activity feed"><ErrorNotice error={action.error} />
    {notices && !notices.length && <p className="iw-muted">Nothing yet. Views, signatures, declines, completions, bounces and expiry warnings on envelopes you send show here.</p>}
    {notices && notices.length > 0 && <ul className="iw-activity">{notices.map(notice => <li key={notice.id}>
      <div><strong>{eventNames[notice.event] ?? notice.event}</strong> · {notice.event === 'usage_cap' ? onUsage ? <button type="button" className="iw-text-button" onClick={onUsage}>{notice.title}</button> : <span>{notice.title}</span> : notice.envelopeId.startsWith('import:') ? onImport ? <button type="button" className="iw-text-button" onClick={onImport}>{notice.title}</button> : <span>{notice.title} · Imported archive; the owner manages it in Move in.</span> : <button type="button" className="iw-text-button" onClick={() => onOpen(notice.envelopeId)}>{notice.title}</button>}</div>
      <p>{line(notice)} · <time dateTime={notice.at}>{dateTime(notice.at)}</time></p>
      {notice.posts.length > 0 && <p className="iw-muted">{notice.posts.map(post => `${channelNames[post.channel]}: ${post.state === 'sent' ? 'delivered' : post.result || 'sending'}`).join(' · ')}</p>}
    </li>)}</ul>}
  </section></>
}

const dueDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
const onboardingReasons = {
  rule_revoked: 'The onboarding rule was revoked or replaced before completion.',
  member_inactive: 'The assignee was no longer an active workspace member at completion.',
}

function OnboardingTasks({ onOpen }: { onOpen: (id: string) => void }) {
  const [receipts, setReceipts] = useState<OnboardingReceipt[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const action = useAction()
  const load = async (before?: string) => {
    const page = await request<OnboardingActivity>('/api/inkwell/onboarding-tasks' + (before ? '?before=' + encodeURIComponent(before) : ''))
    setReceipts(current => before ? [...current, ...page.receipts] : page.receipts)
    setNextCursor(page.nextCursor)
  }
  useEffect(() => { void action.run(() => load()) }, [])
  if (!receipts.length && !action.error) return null
  return <section className="iw-panel iw-stack" aria-labelledby="iw-onboarding-tasks">
    <h2 id="iw-onboarding-tasks">Onboarding tasks</h2>
    <ErrorNotice error={action.error} />
    <ul className="iw-activity">{receipts.map(receipt => <li key={receipt.id}>
      <div style={{ overflowWrap: 'anywhere' }}>
        <strong>{receipt.taskTitle ?? 'Onboarding task not assigned'}</strong>
        {receipt.envelopeId && <>{' · '}<button type="button" className="iw-text-button" onClick={() => onOpen(receipt.envelopeId!)}>{receipt.envelopeTitle}</button></>}
      </div>
      {receipt.state === 'assigned' && receipt.dueDate
        ? <p>Assigned to {receipt.assigneeName || 'a former workspace member'} · Due <time dateTime={receipt.dueDate}>{dueDay.format(new Date(receipt.dueDate))}</time></p>
        : receipt.state !== 'assigned' && <p>{onboardingReasons[receipt.state]}</p>}
      <p className="iw-muted" style={{ overflowWrap: 'anywhere' }}>Receipt {receipt.id} · <time dateTime={receipt.at}>{dateTime(receipt.at)}</time></p>
    </li>)}</ul>
    {nextCursor && <button type="button" className="iw-fit" disabled={action.busy} onClick={() => void action.run(() => load(nextCursor))}>Load older onboarding receipts</button>}
  </section>
}

export function NoticeSettings() {
  const [settings, setSettings] = useState<Settings>()
  const [urls, setUrls] = useState<Record<string, string>>({})
  const action = useAction()
  const save = (body: unknown) => action.run(async () => setSettings((await request<{ result: Settings }>('/api/inkwell/notices/settings', body)).result))
  useEffect(() => { void action.run(async () => setSettings(await request<Settings>('/api/inkwell/notices/settings'))) }, [])
  function connect(event: FormEvent, channel: string) { event.preventDefault(); void save({ connect: { channel, url: urls[channel] ?? '' } }).then(() => setUrls(current => ({ ...current, [channel]: '' }))) }
  return <section className="iw-panel iw-stack" aria-labelledby="iw-notices-heading"><h2 id="iw-notices-heading">Notifications</h2>
    <p className="iw-muted">Every notice shows in Activity. Choose where else each kind reaches you. You are never notified of your own action.</p>
    <ErrorNotice error={action.error} />
    {settings && <>
      <div className="iw-table" role="table" aria-label="Where notices reach you">
        <div className="iw-table-head iw-notice-row" role="row"><span role="columnheader">Notice</span>{settings.channels.map(channel => <span key={channel} role="columnheader">{channelNames[channel]}</span>)}</div>
        {settings.events.map(event => <div key={event} className="iw-notice-row" role="row"><span role="rowheader">{eventNames[event]}</span>{settings.channels.map(channel => <span key={channel} role="cell"><input type="checkbox" aria-label={`${eventNames[event]} by ${channelNames[channel]}`} disabled={action.busy || (channel !== 'email' && !settings.connected[channel])} checked={settings.choices[event][channel]} onChange={change => void save({ choices: { [event]: { [channel]: change.target.checked } } })} /></span>)}</div>)}
      </div>
      {settings.canReconcile&&<NoticeRepairs/>}
      {['slack', 'teams', 'nook'].map(channel => settings.connected[channel]
        ? <div key={channel} className="iw-actions"><span>{channelNames[channel]}: connected to {settings.connected[channel]}</span><button type="button" disabled={action.busy} onClick={() => void save({ connect: { channel, url: null } })}>Disconnect {channelNames[channel]}</button></div>
        : <form key={channel} className="iw-actions" onSubmit={event => connect(event, channel)}><label>{channelNames[channel]} incoming webhook URL<input type="url" required placeholder={settings.examples[channel]} value={urls[channel] ?? ''} onChange={event => setUrls(current => ({ ...current, [channel]: event.target.value }))} /></label><button disabled={action.busy}>Connect {channelNames[channel]}</button></form>)}
    </>}
  </section>
}


type Repair={id:string;channel:string;state:string;result:string;attempts:number;destination:string|null;canReplay:boolean;proposal:string}
function NoticeRepairs(){
 const [jobs,setJobs]=useState<Repair[]>(),[nextCursor,setNextCursor]=useState<string|null>(null)
 const action=useAction()
 const load=async(before?:string)=>{
  const page=await request<{jobs:Repair[];nextCursor:string|null}>('/api/inkwell/notices/reconciliation'+(before?'?before='+encodeURIComponent(before):''))
  setJobs(current=>before?[...(current??[]),...page.jobs]:page.jobs);setNextCursor(page.nextCursor)
 }
 useEffect(()=>{void action.run(()=>load())},[])
 return <div className="iw-stack" aria-label="Notification repairs"><h3>Notification repairs</h3>
  <p>Replace an expired connection below, refresh, then approve each confirmed refusal. Unconfirmed provider effects remain unresolved to prevent duplicates.</p>
  <ErrorNotice error={action.error}/>
  {jobs?.map(job=><div key={job.id} className="iw-stack"><strong>{channelNames[job.channel]} · {job.state}</strong><p>{job.result}</p>{job.destination&&<p>Current destination: {job.destination}</p>}{job.canReplay&&<button className="iw-fit" disabled={action.busy} onClick={()=>void action.run(async()=>{await request('/api/inkwell/notices/reconciliation',{id:job.id,proposal:job.proposal,approve:true});await load()})}>Approve {channelNames[job.channel]} replay</button>}</div>)}
  {jobs?.length===0&&<p>No notification repairs pending.</p>}
  {nextCursor&&<button type="button" className="iw-fit" disabled={action.busy} onClick={()=>void action.run(()=>load(nextCursor))}>Load older notification repairs</button>}
  <button type="button" className="iw-fit" disabled={action.busy} onClick={()=>void action.run(()=>load())}>Refresh notification repairs</button>
 </div>
}
