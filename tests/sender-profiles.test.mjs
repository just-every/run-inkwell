import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'

const scopesPath = '/api/inkwell/send-policy-scopes'
const bulkPath = '/api/inkwell/bulk'
const field = { id: 'sig', type: 'signature', label: 'Signature', signer: 0, page: 0, x: .1, y: .3, width: .4, height: .06 }
const signer = email => ({ name: 'Mara Quinn', email })

test('ADMIN-008: assigned profiles enforce preparation, explicit bulk approval and deferred release through HTTP', async () => {
  const h = await harness()
  try {
    const senderEmail = 'field.sender@harbour.example'
    const sender = await h.invite(senderEmail,'member')
    const plain = await h.invite('office.sender@harbour.example','member')
    const reviewer = await h.invite('finance@harbour.example','admin')
    const actor = async cookie => (await h.send('/api/inkwell',undefined,cookie)).value.actor
    const {id:senderId} = await actor(sender), {id:plainId} = await actor(plain), {id:ownerId} = await actor(h.owner)
    for (const operatorId of [senderId,plainId]) await h.command('member.role',{operatorId,role:'sender'})
    const pdf = await PDFDocument.create()
    pdf.addPage([612,792]).drawText('Harbour approved agreement')
    const doc = {filename:'agreement.pdf',pdfBase64:Buffer.from(await pdf.save()).toString('base64'),fields:[field]}
    const definition = {...doc,title:'Approved agreement',roles:[{role:'Client',order:1}]}
    const template = (await h.command('template.save',definition)).result.id
    const secondTemplate = (await h.command('template.save',{...definition,title:'Second approved agreement'})).result.id
    for (const email of [senderEmail,'office.sender@harbour.example']) await h.command('template.share',{id:template,email,access:'use'})
    await h.command('template.share',{id:secondTemplate,email:senderEmail,access:'use'})

    const draft = email => ({...doc,title:'Ad hoc agreement',signers:[signer(email)]})
    const upload = {filename:doc.filename,bytes:Buffer.from(doc.pdfBase64,'base64').length}
    const {value:{id:uploadId}} = await h.post('/api/inkwell/documents/uploads',upload,sender)
    const compose = {ids:[template,secondTemplate],recipients:[signer('combined@clients.example')]}
    const editedEmail = 'edited@clients.example'
    const edited = (await h.command('template.use',{id:template,recipients:[signer(editedEmail)]},sender)).result.id
    await h.command('envelope.update',{id:edited,...draft(editedEmail)},sender)
    const scheduledEmail = 'schedule@clients.example'
    const scheduled = (await h.command('envelope.prepare',draft(scheduledEmail),sender)).result.id
    const day = new Date(Date.now()+2*86_400_000).toISOString().slice(0,10)
    await h.command('envelope.approve',{id:scheduled,eligible:true,sendAt:{at:day+'T12:00',timeZone:'America/New_York'}},sender)

    const save = async (input,cookie=h.owner,status=200) => (await h.post(scopesPath,{commandId:crypto.randomUUID(),members:[],expectedVersion:0,...input},cookie,status)).value
    const mint = async () => (await h.post('/api/inkwell/api-keys',{
      commandId:crypto.randomUUID(),name:'Field client',memberId:senderId,scopes:['envelopes:prepare'],
    })).value.token
    const client = (token,email) => h.send('/api/v1/envelopes',{...draft(email),commandId:crypto.randomUUID()},'',{authorization:'Bearer '+token})
    const existingKey = await mint()
    assert.equal((await client(existingKey,'before-profile@clients.example')).status,200)
    const profile = {kind:'profile',name:'Templates-only',permissions:{templatesOnly:true,bulkSend:false}}
    await save(profile,sender,403)
    const restricted = (await save(profile)).scope
    await save({kind:'group',name:'Unknown profile',profileId:'missing'},h.owner,400)
    const team = (await save({kind:'group',name:'Field',members:[senderId],profileId:restricted.id})).scope
    assert.deepEqual((await actor(sender)).senderPermissions,{templatesOnly:true,bulkSend:false})
    assert.deepEqual((await actor(plain)).senderPermissions,{templatesOnly:false,bulkSend:false})
    assert.equal((await h.command('envelope.prepare',draft('blocked@clients.example'),sender,403)).code,'templates_only')
    assert.equal((await h.post('/api/inkwell/documents/uploads',upload,sender,403)).value.code,'templates_only')
    assert.equal((await h.command('template.combine',{...compose,documents:[{uploadId,mode:'view'}]},sender,403)).code,'templates_only')
    assert.equal((await h.command('envelope.approve',{id:edited,eligible:true},sender,403)).code,'templates_only')
    assert.equal(await h.mail(editedEmail,'Please sign:'),undefined)
    assert.equal((await h.command('template.save',definition,sender,403)).code,'templates_only')
    assert.equal((await client(existingKey,'suspended-key@clients.example')).status,401)
    const restrictedKey = await mint()
    assert.equal((await client(restrictedKey,'restricted-key@clients.example')).value.code,'templates_only')
    assert.ok((await h.command('envelope.prepare',draft('office@clients.example'),plain)).result.id)

    const policyEmail = 'template@clients.example'
    const used = (await h.command('template.use',{id:template,recipients:[signer(policyEmail)]},sender)).result.id
    assert.equal((await h.command('envelope.supplement',{id:used,...doc,label:'Sender upload',requirement:'view'},sender,403)).code,'templates_only')
    await h.command('envelope.approve',{id:used,eligible:true},sender)
    assert.ok(await h.mail(policyEmail,'Please sign:'))
    assert.equal((await h.command('envelope.copy',{id:used},sender,403)).code,'templates_only')
    const composed = (await h.command('template.combine',compose,sender)).result.id
    await h.command('envelope.approve',{id:composed,eligible:true},sender)
    assert.ok(await h.mail('combined@clients.example','Please sign:'))
    const envelope = async id => (await h.send('/api/inkwell/envelopes/'+id,undefined,h.owner)).value.envelope
    const sent = await envelope(used)
    assert.ok(sent.events.find(e=>e.action==='envelope.approved').detail.sendPolicy.policies.some(p=>p.scopeId===restricted.id))
    await h.scheduled(day+'T20:00:00Z')
    const heldScheduled = await envelope(scheduled)
    assert.equal(heldScheduled.status,'prepared')
    assert.equal(heldScheduled.events.findLast(e=>e.action==='envelope.send_held').detail.code,'templates_only')
    assert.equal(await h.mail(scheduledEmail,'Please sign:'),undefined)

    const preview = async (cookie,name,emails) => {
      const response = await h.mf.dispatchFetch(h.origin+bulkPath+'?'+new URLSearchParams({templateId:template,name}),{
        method:'POST', headers:{cookie,origin:h.origin,'content-type':'text/csv'},
        body:['name,email',...emails.map((email,i)=>`Client ${i},${email}`)].join('\n'),
      })
      assert.equal(response.status,200)
      return (await response.json()).id
    }
    const approve = async (id,cookie=sender,status=200) => {
      const {value:{revision}} = await h.send(`${bulkPath}/${id}`,undefined,cookie)
      return h.post(`${bulkPath}/${id}/approve`,{eligible:true,revision},cookie,status)
    }
    const process = async id => (await h.post(`${bulkPath}/${id}/process`,{},sender)).value
    const batch = async id => (await h.send(`${bulkPath}/${id}`,undefined,sender)).value
    const partial = await preview(sender,'Field batch',Array.from({length:7},(_,i)=>`partial.${i}@clients.example`))
    const denied = await preview(plain,'Office batch',['no-grant@clients.example'])
    assert.equal((await h.send(`${bulkPath}/${partial}`,undefined,plain)).status,404)
    assert.equal((await approve(denied,plain,403)).value.code,'bulk_permission')
    assert.equal((await approve(partial,sender,403)).value.code,'bulk_permission')

    const grant = (await save({kind:'profile',name:'Bulk sender',members:[senderId],permissions:{templatesOnly:false,bulkSend:true}})).scope
    await approve(partial)
    const first = await process(partial)
    assert.equal(first.rows.filter(r=>r.status==='awaiting_signature').length,5)
    const oldRecord = await envelope(first.rows[0].envelopeId)
    await h.command('account.internal_approval',{rule:{approverEmail:'finance@harbour.example'}})
    const waiting = await preview(sender,'Finance approval',['waiting@clients.example'])
    await approve(waiting)
    const pending = (await process(waiting)).rows[0]
    assert.equal(pending.status,'internal approval')
    assert.equal(await h.mail('waiting@clients.example','Please sign:'),undefined)

    const secondGrant = (await save({kind:'profile',name:'Team bulk sender',permissions:{templatesOnly:false,bulkSend:true}})).scope
    const bulkTeam = (await save({kind:'group',name:'Bulk team',members:[senderId],profileId:secondGrant.id})).scope
    await save({...bulkTeam,expectedVersion:bulkTeam.version,profileId:null})
    assert.equal((await batch(partial)).state,'approved','removing one of two grants leaves the batch approved')
    await h.command('member.role',{operatorId:senderId,role:'viewer'})
    const revoked = (await save({...grant,expectedVersion:grant.version,permissions:{templatesOnly:false,bulkSend:false}})).scope
    await h.command('member.role',{operatorId:senderId,role:'sender'})
    assert.equal((await batch(partial)).state,'held')
    assert.deepEqual((await batch(partial)).rows.slice(5).map(r=>r.status),['held','held'])
    assert.equal((await batch(waiting)).rows[0].status,'held')
    assert.deepEqual(await envelope(oldRecord.id),oldRecord)
    await save({...grant,expectedVersion:revoked.version})
    await h.post(`${bulkPath}/${partial}/process`,{},sender,409)
    await h.command('envelope.internal_decide',{id:pending.envelopeId,decision:'approve'},reviewer)
    const held = await envelope(pending.envelopeId)
    assert.equal(held.events.findLast(e=>e.action==='envelope.send_held').detail.code,'bulk_held')
    assert.equal(await h.mail('waiting@clients.example','Please sign:'),undefined)
    assert.equal(await h.mail('partial.6@clients.example','Please sign:'),undefined)

    const audit = (await h.send('/api/inkwell/audit?action=send_policy_scope.changed',undefined,h.owner)).value.entries
    const revokedEntry = audit.find(e=>e.target==='send-policy-scope:'+grant.id && e.after.version===revoked.version)
    assert.equal(revokedEntry.actorId,ownerId)
    assert.equal(revokedEntry.before.permissions.bulkSend,true)
    assert.equal(revokedEntry.after.permissions.bulkSend,false)
    assert.equal(audit.find(e=>e.target==='send-policy-scope:'+team.id).after.profileId,restricted.id)
    assert.equal((await h.send('/api/inkwell/audit',undefined,sender)).status,403)
    const currentKey = await mint()
    await save({...team,expectedVersion:team.version,profileId:null})
    assert.equal((await client(existingKey,'still-suspended@clients.example')).status,401)
    assert.equal((await client(currentKey,'profile-removed@clients.example')).status,200)

    const restored = await harness()
    try {
      const {value:archive} = await h.send('/api/inkwell/archive',undefined,h.owner)
      await restored.post('/api/inkwell/archive/restore',{archive})
      assert.deepEqual((await restored.send(scopesPath,undefined,restored.owner)).value.scopes,[])
      assert.equal((await restored.send('/api/inkwell/audit?action=send_policy_scope.changed',undefined,restored.owner)).value.entries.length,0)
      const received = (await restored.send('/api/inkwell/envelopes/'+oldRecord.id,undefined,restored.owner)).value.envelope
      assert.deepEqual(received.bulkBatch,oldRecord.bulkBatch)
      assert.deepEqual(received.events,oldRecord.events)
    } finally { await restored.close() }
  } finally { await h.close() }
})
