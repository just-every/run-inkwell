import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { deflateRawSync } from 'node:zlib'
import { harness, testVariants } from './harness.mjs'

export async function template(h){const pdf=await PDFDocument.create();pdf.addPage([612,792]).drawText('synthetic-inkwell-1');return (await h.command('template.save',{title:'synthetic-inkwell-1',filename:'batch.pdf',pdfBase64:Buffer.from(await pdf.save()).toString('base64'),roles:[{role:'Customer',order:1,linkOnly:true}],fields:[{id:'sig',label:'Signature',type:'signature',signer:0,page:0,x:.1,y:.3,width:.4,height:.05},{id:'company',label:'Company',type:'company',signer:0,page:0,x:.1,y:.4,width:.4,height:.05}]})).result.id}
export async function preview(h,templateId,source,name='synthetic-inkwell-2',cookie=h.owner,listId){const q=new URLSearchParams({templateId,name,...(listId?{listId}:{})}),r=await h.mf.dispatchFetch(h.origin+'/api/inkwell/bulk?'+q,{method:'POST',headers:{origin:h.origin,cookie,'content-type':'text/csv'},body:source});const value=await r.json();assert.equal(r.status,200,JSON.stringify(value));return value}
export async function process(h,batch){let current=batch;while(current.rows.some(r=>r.valid&&r.status==='ready')){current=(await h.post(`/api/inkwell/bulk/${current.id}/process`,{})).value;if(current.state==='held')break}return current}
export function workbook(formula=false){const entries=[['xl/worksheets/sheet1.xml','<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>name</t></is></c><c r="B1" t="inlineStr"><is><t>email</t></is></c></row><row><c r="A2" t="inlineStr"><is><t>Synthetic Person</t></is></c><c r="B2" t="s"><v>0</v></c></row></sheetData></worksheet>'],['xl/sharedStrings.xml','<sst><si><t>synthetic.xlsx@clients.example</t></si></sst>']],locals=[],central=[];let offset=0;for(const [path,value]of entries){const name=Buffer.from(path),data=Buffer.from(formula?value.replace('<c r="A2" t="inlineStr">','<c r="A2" t="inlineStr"><f>1+1</f>'):value),packed=deflateRawSync(data),local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(8,8);local.writeUInt32LE(packed.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);locals.push(local,name,packed);const directory=Buffer.alloc(46);directory.writeUInt32LE(0x02014b50);directory.writeUInt16LE(8,10);directory.writeUInt32LE(packed.length,20);directory.writeUInt32LE(data.length,24);directory.writeUInt16LE(name.length,28);directory.writeUInt32LE(offset,42);central.push(directory,name);offset+=30+name.length+packed.length}const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...locals,directory,end])}

async function grantBulkSend(h, operatorId) {
  await h.post('/api/inkwell/send-policy-scopes', {
    commandId: crypto.randomUUID(), kind: 'profile', name: 'Bulk sender', members: [operatorId],
    expectedVersion: 0, permissions: { templatesOnly: false, bulkSend: true },
  })
}

const bulkBatch = testVariants(test, 'BULK-001: preview, release and custody of bulk batches')
bulkBatch('BULK-001: preview validates every row, one approval sends once, records name the batch, status follows completion and lists are reusable',async()=>{const h=await harness();try{const key=await template(h),source='name,email,company\nSynthetic One,synthetic.one@clients.example,Harbour\nSynthetic Bad,bad,Harbour\nSynthetic Two,synthetic.two@clients.example,Harbour',batch=await preview(h,key,source);assert.deepEqual(batch.rows.map(r=>r.valid),[true,false,true]);assert.equal(h.sent(),0);await h.post(`/api/inkwell/bulk/${batch.id}/process`,{},h.owner,409);await h.post(`/api/inkwell/bulk/${batch.id}/approve`,{eligible:false,revision:batch.revision},h.owner,400);const approved=(await h.post(`/api/inkwell/bulk/${batch.id}/approve`,{eligible:true,revision:batch.revision})).value,done=await process(h,approved);assert.equal(done.rows.filter(r=>r.status==='awaiting_signature').length,2);assert.equal(h.sent(),2);assert.equal((await h.send(`/api/inkwell/envelopes/${done.rows[0].envelopeId}/verify`,undefined,h.owner)).value.ok,true);await h.post(`/api/inkwell/bulk/${batch.id}/process`,{});assert.equal(h.sent(),2)
 const first=done.rows[0],envelope=(await h.send(`/api/inkwell/envelopes/${first.envelopeId}`,undefined,h.owner)).value.envelope;assert.equal(envelope.bulkBatch.id,batch.id);assert.equal(envelope.bulkBatch.approvedAt,approved.approvedAt);const authority=envelope.events.find(e=>e.action==='envelope.approved').detail;assert.equal(authority.sendPolicy.source,'bulk');assert.equal(authority.sendPolicy.principal,envelope.createdBy);assert.ok(authority.sendPolicy.fingerprint);assert.deepEqual(authority.sendPolicy.policies,[{scope:'account',version:0}]);assert.match(authority.sendPolicy.fingerprint,/^[a-f0-9]{64}$/);assert.equal(envelope.fields.find(f=>f.id==='company').prefill.value,'Harbour')
 const message=await h.mail('synthetic.one@clients.example'),token=message.text.match(/\/sign\/([a-f0-9]+)/)[1],path='/api/sign/'+token,opened=await h.post(path+'/open',{},''),cookie=opened.cookie;await h.agree(path,cookie);await h.post(path+'/sign',{commandId:crypto.randomUUID(),consent:true,values:{sig:'Synthetic One',company:'Harbour'},adoption:{method:'typed',style:'sans'}},cookie);assert.equal((await h.send(`/api/inkwell/bulk/${batch.id}`,undefined,h.owner)).value.rows[0].status,'completed')
 const remaining=done.rows[2].envelopeId;const beforeResend=h.attempted().length;await h.command('envelope.resend',{id:remaining,signer:0});assert.equal(h.attempted().length,beforeResend+1);assert.ok((await h.mail('synthetic.two@clients.example')).subject.includes('Please sign:'));assert.equal((await h.send(`/api/inkwell/envelopes/${remaining}`,undefined,h.owner)).value.envelope.events.filter(e=>e.action==='signer.resent').length,1);await h.command('envelope.correct',{id:remaining,signers:[{name:'Synthetic Two',email:'synthetic.corrected@clients.example',linkOnly:true}]});assert.equal((await h.send(`/api/inkwell/envelopes/${remaining}`,undefined,h.owner)).value.envelope.signers[0].email,'synthetic.corrected@clients.example');await h.command('envelope.void',{id:remaining,reason:'synthetic-inkwell-void'});assert.equal((await h.send(`/api/inkwell/bulk/${batch.id}`,undefined,h.owner)).value.rows[2].status,'voided');const beforeReuse=h.sent();
 const saved=(await h.post(`/api/inkwell/bulk/${batch.id}/save-list`,{name:'synthetic-inkwell-list'})).value,second=await preview(h,key,'','synthetic-inkwell-second',h.owner,saved.id);assert.deepEqual(second.rows.map(r=>r.cells),batch.rows.map(r=>r.cells));assert.notEqual(second.id,batch.id);assert.equal(second.state,'preview');assert.equal(h.sent(),beforeReuse)
 }finally{await h.close()}})

bulkBatch('BULK-001: native ownership, role, origin and live policy fences refuse unsafe releases without duplicate rows',async()=>{const h=await harness();try{const key=await template(h),other=await h.invite('synthetic.other@harbour.example','admin'),viewer=await h.invite('synthetic.viewer@harbour.example','member'),batch=await preview(h,key,'name,email\nSynthetic Person,synthetic.person@clients.example');await h.post(`/api/inkwell/bulk/${batch.id}/approve`,{eligible:true,revision:batch.revision},other,404);await h.post(`/api/inkwell/bulk/${batch.id}/approve`,{eligible:true,revision:batch.revision},viewer,403);await h.post(`/api/inkwell/bulk/${batch.id}/approve`,{eligible:true,revision:batch.revision},h.owner,403,{origin:'https://foreign.example'});await h.post(`/api/inkwell/bulk/${batch.id}/approve`,{eligible:true,revision:batch.revision},h.owner);await h.command('account.send_policy',{source:'bulk',mode:'off',expectedVersion:0});const held=(await h.post(`/api/inkwell/bulk/${batch.id}/process`,{})).value;assert.equal(held.state,'held');assert.equal(h.sent(),2);assert.equal(held.rows[0].envelopeId,undefined);await h.command('account.send_policy',{source:'bulk',mode:'person',expectedVersion:1});await h.post(`/api/inkwell/bulk/${batch.id}/process`,{},h.owner,409);assert.equal((await h.send('/api/inkwell/envelopes',undefined,h.owner)).value.total,0)
 await h.command('account.send_policy',{source:'bulk',mode:'off',expectedVersion:2});const refused=await preview(h,key,'name,email\nSynthetic Person,synthetic.off@clients.example');await h.post(`/api/inkwell/bulk/${refused.id}/approve`,{eligible:true,revision:refused.revision},h.owner,403);assert.equal((await h.send(`/api/inkwell/bulk/${refused.id}`,undefined,h.owner)).value.state,'preview');await h.command('account.send_policy',{source:'bulk',mode:'person',expectedVersion:3});
 const partial=await preview(h,key,['name,email',...Array.from({length:7},(_,i)=>`Synthetic ${i},synthetic.partial${i}@clients.example`)].join('\n'));await h.post(`/api/inkwell/bulk/${partial.id}/approve`,{eligible:true,revision:partial.revision});const firstPass=(await h.post(`/api/inkwell/bulk/${partial.id}/process`,{})).value;assert.equal(firstPass.rows.filter(r=>r.envelopeId).length,5);const beforeChange=h.sent(),firstRecord=(await h.send(`/api/inkwell/envelopes/${firstPass.rows[0].envelopeId}`,undefined,h.owner)).value.envelope,oldBytes=(await h.send(`/api/inkwell/envelopes/${firstRecord.id}/artifacts/original`,undefined,h.owner)).bytes;const current=(await h.send('/api/inkwell/templates',undefined,h.owner)).value.templates.find(t=>t.id===key);await h.command('template.update',{...current,id:key,message:'synthetic-inkwell-new-revision',pdfBase64:Buffer.from(oldBytes).toString('base64')});const templateHeld=(await h.post(`/api/inkwell/bulk/${partial.id}/process`,{})).value;assert.equal(templateHeld.state,'held');assert.equal(templateHeld.rows.filter(r=>r.envelopeId).length,5);assert.equal(h.sent(),beforeChange);assert.deepEqual((await h.send(`/api/inkwell/envelopes/${firstRecord.id}/artifacts/original`,undefined,h.owner)).bytes,oldBytes);assert.equal((await h.send(`/api/inkwell/envelopes/${firstRecord.id}`,undefined,h.owner)).value.envelope.message,undefined);
 const approver=await h.invite('synthetic.approver@harbour.example','admin');await h.command('account.internal_approval',{rule:{approverEmail:'synthetic.approver@harbour.example'}});const review=await preview(h,key,'name,email\nSynthetic Person,synthetic.review@clients.example');const pending=await process(h,(await h.post(`/api/inkwell/bulk/${review.id}/approve`,{eligible:true,revision:review.revision})).value);assert.equal(pending.rows[0].status,'internal approval');assert.equal(await h.mail('synthetic.review@clients.example','Please sign:'),undefined);await h.command('envelope.internal_decide',{id:pending.rows[0].envelopeId,decision:'approve'},approver);assert.ok(await h.mail('synthetic.review@clients.example','Please sign:'));assert.equal((await h.send(`/api/inkwell/bulk/${review.id}`,undefined,h.owner)).value.rows[0].status,'awaiting_signature');
 const sender=await h.invite('synthetic.sender@harbour.example','member'),senderId=(await h.send('/api/inkwell',undefined,sender)).value.actor.id;await h.command('member.role',{operatorId:senderId,role:'sender'});await grantBulkSend(h,senderId);await h.command('template.share',{id:key,email:'synthetic.sender@harbour.example',access:'use'});const owned=await preview(h,key,'name,email\nSynthetic Person,synthetic.loss@clients.example','synthetic-inkwell-loss',sender);await h.post(`/api/inkwell/bulk/${owned.id}/approve`,{eligible:true,revision:owned.revision},sender);await h.command('member.role',{operatorId:senderId,role:'viewer'});const beforeLoss=h.sent();await h.post(`/api/inkwell/bulk/${owned.id}/process`,{},sender,403);assert.equal(await h.mail('synthetic.loss@clients.example','Please sign:'),undefined);assert.equal(h.sent(),beforeLoss)

 }finally{await h.close()}})

bulkBatch('BULK-001: compressed XLSX values and shared strings produce the same preview without executing formulas',async()=>{const h=await harness();try{const key=await template(h),batch=await preview(h,key,workbook());assert.equal(batch.rows.length,1);assert.equal(batch.rows[0].valid,true);assert.equal(batch.rows[0].cells.email,'synthetic.xlsx@clients.example');const result=await process(h,(await h.post(`/api/inkwell/bulk/${batch.id}/approve`,{eligible:true,revision:batch.revision})).value);assert.equal(result.rows[0].status,'awaiting_signature');assert.equal(h.sent(),1);const refused=await h.mf.dispatchFetch(h.origin+'/api/inkwell/bulk?'+new URLSearchParams({templateId:key,name:'synthetic-formula'}),{method:'POST',headers:{origin:h.origin,cookie:h.owner},body:workbook(true)});assert.equal(refused.status,400);assert.equal(h.sent(),1)}finally{await h.close()}})

bulkBatch('BULK-001: named roles and numeric prefill validate up to a full recipient list before any invitation',async()=>{const h=await harness();try{const pdf=await PDFDocument.create();pdf.addPage([612,792]).drawText('synthetic-inkwell-roles');const fields=[{id:'sig',label:'Signature',type:'signature',signer:0,page:0,x:.1,y:.2,width:.3,height:.05},{id:'sig2',label:'Second signature',type:'signature',signer:1,page:0,x:.1,y:.3,width:.3,height:.05},{id:'amount',label:'Amount',type:'number',signer:0,page:0,x:.1,y:.4,width:.3,height:.05}],key=(await h.command('template.save',{title:'synthetic-inkwell-roles',filename:'roles.pdf',pdfBase64:Buffer.from(await pdf.save()).toString('base64'),roles:[{role:'Customer',order:1},{role:'Manager',order:2}],fields})).result.id;const header='Customer.name,Customer.email,Manager.name,Manager.email,amount',line='Synthetic Customer,synthetic.customer@clients.example,Synthetic Manager,synthetic.manager@clients.example,25.50',batch=await preview(h,key,header+'\n'+line+'\n'+line.replace('25.50','not a number'));assert.deepEqual(batch.rows.map(r=>r.valid),[true,false]);assert.equal(h.sent(),0);const done=await process(h,(await h.post(`/api/inkwell/bulk/${batch.id}/approve`,{eligible:true,revision:batch.revision})).value),envelope=(await h.send(`/api/inkwell/envelopes/${done.rows[0].envelopeId}`,undefined,h.owner)).value.envelope;assert.deepEqual(envelope.signers.map(s=>s.email),['synthetic.customer@clients.example','synthetic.manager@clients.example']);assert.equal(envelope.fields.find(f=>f.id==='amount').prefill.value,'25.50');assert.equal(h.sent(),1);const full=await preview(h,key,[header,...Array.from({length:1000},()=>line)].join('\n'));assert.equal(full.rows.length,1000);assert.equal(full.rows.filter(r=>r.valid).length,1000);const refused=await h.mf.dispatchFetch(h.origin+'/api/inkwell/bulk?'+new URLSearchParams({templateId:key,name:'synthetic-over-limit'}),{method:'POST',headers:{origin:h.origin,cookie:h.owner},body:[header,...Array.from({length:1001},()=>line)].join('\n')});assert.equal(refused.status,400);assert.equal(h.sent(),1)}finally{await h.close()}})

bulkBatch('BULK-001: pending access codes are sealed and masked, reused lists retain the code and released envelopes use the ordinary access gate',async()=>{const h=await harness();try{const pdf=await PDFDocument.create();pdf.addPage([612,792]);const key=(await h.command('template.save',{title:'synthetic-inkwell-codes',filename:'codes.pdf',pdfBase64:Buffer.from(await pdf.save()).toString('base64'),roles:[{role:'Customer',order:1,accessCode:true,linkOnly:true}],fields:[{id:'sig',label:'Signature',type:'signature',signer:0,page:0,x:.1,y:.2,width:.4,height:.05}]})).result.id,code='synthetic-inkwell-3',batch=await preview(h,key,`name,email,accessCode\nSynthetic Person,synthetic.code@clients.example,${code}`);assert.equal(batch.rows[0].valid,true);assert.equal(batch.rows[0].cells.accessCode,'••••');assert.ok(!(await h.db.prepare('SELECT rows_json FROM iw_bulk_batches WHERE id=?').bind(batch.id).first()).rows_json.includes(code));const list=(await h.post(`/api/inkwell/bulk/${batch.id}/save-list`,{name:'synthetic-code-list'})).value;assert.ok(!(await h.db.prepare('SELECT rows_json FROM iw_bulk_lists WHERE id=?').bind(list.id).first()).rows_json.includes(code));const reused=await preview(h,key,'','synthetic-code-reuse',h.owner,list.id);assert.equal(reused.rows[0].valid,true);const done=await process(h,(await h.post(`/api/inkwell/bulk/${reused.id}/approve`,{eligible:true,revision:reused.revision})).value);const mail=await h.mail('synthetic.code@clients.example'),path='/api/sign/'+mail.text.match(/\/sign\/([a-f0-9]+)/)[1];await h.post(path+'/access',{accessCode:'synthetic-inkwell-4'},'',401);await h.post(path+'/access',{accessCode:code},'');assert.ok(!JSON.stringify((await h.send(`/api/inkwell/envelopes/${done.rows[0].envelopeId}`,undefined,h.owner)).value).includes(code))}finally{await h.close()}})

bulkBatch('BULK-001: archive restore keeps envelope provenance without batch authority and erasure removes the source row without recreating its envelope',async()=>{const h=await harness(),restored=await harness();try{const key=await template(h),batch=await preview(h,key,'name,email\nSynthetic Person,synthetic.custody@clients.example'),done=await process(h,(await h.post(`/api/inkwell/bulk/${batch.id}/approve`,{eligible:true,revision:batch.revision})).value),record=done.rows[0].envelopeId;await h.post(`/api/inkwell/bulk/${batch.id}/save-list`,{name:'synthetic-custody-list'});const archive=(await h.send('/api/inkwell/archive',undefined,h.owner)).value;await restored.post('/api/inkwell/archive/restore',{archive});assert.deepEqual((await restored.send('/api/inkwell/bulk',undefined,restored.owner)).value,{batches:[],lists:[]});assert.equal((await restored.send(`/api/inkwell/envelopes/${record}`,undefined,restored.owner)).value.envelope.bulkBatch.id,batch.id);await h.command('envelope.void',{id:record,reason:'synthetic-inkwell-erasure'});await h.post('/api/inkwell/erase',{id:record,confirmation:'ERASE'});const after=(await h.send(`/api/inkwell/bulk/${batch.id}`,undefined,h.owner)).value;assert.deepEqual(after.rows[0].cells,{});assert.equal(after.state,'held');await h.post(`/api/inkwell/bulk/${batch.id}/process`,{},h.owner,409);assert.equal((await h.send(`/api/inkwell/envelopes/${record}`,undefined,h.owner)).status,404);assert.equal(h.sent(),1)}finally{await h.close();await restored.close()}})

bulkBatch('BULK-001: recipient corrections are saved and revalidated under the preview revision', async () => {
  const h = await harness()
  try {
    const other = await h.invite('synthetic.preview-admin@harbour.example', 'admin')
    const initialMailCount = h.sent()
    const key = await template(h)
    const batch = await preview(h, key, 'name,email,company\nSynthetic One,bad,Harbour\nSynthetic Two,,Harbour')
    const path = '/api/inkwell/bulk/' + batch.id
    const correction = { revision: batch.revision, row: 1, cells: { email: 'synthetic.one@clients.example' } }
    await h.post(path + '/correct-row', correction, '', 401)
    await h.post(path + '/correct-row', correction, other, 404)
    await h.post(path + '/correct-row', correction, h.owner, 403, { origin: 'https://foreign.example' })
    await h.post(path + '/correct-row', { ...correction, row: 3 }, h.owner, 400)
    await h.post(path + '/correct-row', { ...correction, cells: { company: 'Unreviewed prefill' } }, h.owner, 400)

    const stillInvalid = (await h.post(path + '/correct-row', { ...correction, cells: { email: 'still-bad' } })).value
    assert.equal(stillInvalid.rows[0].valid, false)
    assert.match(stillInvalid.rows[0].error, /Invalid email/)
    assert.equal(stillInvalid.revision, batch.revision + 1)

    const contenders = [
      { ...correction, revision: stillInvalid.revision },
      { revision: stillInvalid.revision, row: 2, cells: { email: 'synthetic.two@clients.example' } },
    ]
    const results = await Promise.all(contenders.map(edit => h.send(path + '/correct-row', edit, h.owner)))
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
    const winner = results.find(r => r.status === 200).value
    const remaining = contenders[results.findIndex(r => r.status === 409)]
    const corrected = (await h.post(path + '/correct-row', { ...remaining, revision: winner.revision })).value
    assert.equal(corrected.id, batch.id)
    assert.equal(corrected.approvedAt, null)
    assert.deepEqual(corrected.rows.map(r => r.valid), [true, true])
    assert.deepEqual(corrected.rows.map(r => r.cells.company), ['Harbour', 'Harbour'])
    assert.deepEqual((await h.send(path, undefined, h.owner)).value, corrected)
    const list = (await h.post(path + '/save-list', { name: 'Corrected recipients' })).value
    const reused = await preview(h, key, '', 'Reused corrections', h.owner, list.id)
    assert.deepEqual(reused.rows.map(r => r.cells), corrected.rows.map(r => r.cells))
    await h.post(path + '/approve', { eligible: true }, h.owner, 409)
    await h.post(path + '/approve', { eligible: true, revision: winner.revision }, h.owner, 409)
    await h.post(path + '/process', {}, h.owner, 409)
    assert.equal((await h.send('/api/inkwell/envelopes', undefined, h.owner)).value.total, 0)
    assert.equal(h.sent(), initialMailCount)

    const approved = (await h.post(path + '/approve', { eligible: true, revision: corrected.revision })).value
    assert.equal(approved.revision, corrected.revision)
    await h.post(path + '/correct-row', { ...correction, revision: approved.revision }, h.owner, 409)
    const done = await process(h, approved)
    assert.equal(new Set(done.rows.map(r => r.envelopeId)).size, 2)
    assert.ok(await h.mail('synthetic.one@clients.example', 'Please sign:'))
    assert.ok(await h.mail('synthetic.two@clients.example', 'Please sign:'))
    assert.equal(h.sent(), initialMailCount + 2)
  } finally {
    await h.close()
  }
})

bulkBatch('BULK-001: correction and approval of the same preview cannot both commit', async () => {
  const h = await harness()
  try {
    const key = await template(h)
    const email = 'synthetic.bulk-sender@harbour.example'
    const sender = await h.invite(email, 'member')
    const operatorId = (await h.send('/api/inkwell', undefined, sender)).value.actor.id
    await h.command('member.role', { operatorId, role: 'sender' })
    await grantBulkSend(h, operatorId)
    await h.command('template.share', { id: key, email, access: 'use' })
    const batch = await preview(h, key, 'name,email\nExisting Recipient,existing@clients.example\nCorrected Recipient,bad', 'Concurrent approval', sender)
    const path = '/api/inkwell/bulk/' + batch.id
    const correction = { revision: batch.revision, row: 2, cells: { email: 'corrected@clients.example' } }
    const approval = { eligible: true, revision: batch.revision }
    await h.command('template.unshare', { id: key, operatorId })
    await h.post(path + '/correct-row', correction, sender, 404)
    await h.post(path + '/approve', approval, sender, 404)
    await h.command('template.share', { id: key, email, access: 'use' })
    const initialMailCount = h.sent()
    const [saved, approved] = await Promise.all([
      h.send(path + '/correct-row', correction, sender),
      h.send(path + '/approve', approval, sender),
    ])
    assert.deepEqual([saved.status, approved.status].sort(), [200, 409])
    assert.equal(h.sent(), initialMailCount)

    if (saved.status === 200) {
      await h.post(path + '/approve', { ...approval, revision: saved.value.revision }, sender)
    }
    const expected = saved.status === 200 ? 2 : 1
    const done = (await h.post(path + '/process', {}, sender)).value
    await h.post(path + '/process', {}, sender)
    assert.equal(done.rows.filter(r => r.envelopeId).length, expected)
    assert.equal(h.sent(), initialMailCount + expected)
    assert.equal(Boolean(await h.mail(correction.cells.email, 'Please sign:')), saved.status === 200)
  } finally {
    await h.close()
  }
})
