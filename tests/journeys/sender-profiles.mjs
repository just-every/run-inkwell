import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { startInkwellWithMail } from './mail-worker.mjs'
import { axe } from './a11y.mjs'

const app = await startInkwellWithMail()
try {
  const pdf = await PDFDocument.create()
  pdf.addPage([612,792]).drawText('Harbour approved agreement')
  const pdfBase64 = Buffer.from(await pdf.save()).toString('base64')
  for (const width of [1440,390]) {
    const email = `field.${width}@harbour.example`
    await app.call('/auth/invite',{body:{email,displayName:'Field Sender',role:'member'},cookie:app.owner,status:202})
    const invitation = app.mail(email,'').text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]
    const token = new URL(invitation).searchParams.get('token')
    const {cookie} = await app.call('/auth/confirm',{body:{token},status:303})
    const {value:{actor}} = await app.call('/api/inkwell',{cookie})
    await app.command('member.role',{operatorId:actor.id,role:'sender'})
    const title = `Approved field agreement ${width}`
    const document = {title,filename:'agreement.pdf',pdfBase64,fields:[{id:'sig',label:'Signature',type:'signature',signer:0,page:0,x:.1,y:.3,width:.4,height:.06}]}
    const {id:templateId} = await app.command('template.save',{...document,roles:[{role:'Client',order:1}]})
    await app.command('template.share',{id:templateId,email,access:'use'})

    const viewport = {width,height:width===390?844:1000}
    const ownerContext = await app.browser.newContext({viewport,hasTouch:width===390})
    const senderContext = await app.browser.newContext({viewport,hasTouch:width===390})
    await ownerContext.addCookies([app.ownerCookie()])
    await senderContext.addCookies([{name:cookie.slice(0,cookie.indexOf('=')),value:cookie.slice(cookie.indexOf('=')+1),url:app.origin}])
    const admin = await ownerContext.newPage(), sender = await senderContext.newPage()
    await admin.goto(app.origin+'/app')
    await admin.getByRole('button',{name:'Settings',exact:true}).click()
    const settings = admin.getByRole('region',{name:'Sender profiles and teams'})
    const selector = settings.getByLabel('Profile or team')
    const profileName = `Templates-only ${width}`, team = `Field ${width}`
    await settings.getByLabel('Profile name').fill(profileName)
    await settings.getByLabel('Send from existing templates only').check()
    await settings.getByLabel('Allow bulk sending').check()
    await settings.getByRole('button',{name:'Save profile'}).press('Enter')
    await settings.getByText(profileName+' saved · version 1').waitFor()
    const profileId = await selector.inputValue()
    await selector.selectOption('new-group')
    await settings.getByLabel('Team name').fill(team)
    await settings.getByLabel('Assigned profile').selectOption(profileId)
    await settings.getByRole('checkbox',{name:new RegExp(email)}).check()
    await settings.getByRole('button',{name:'Save team'}).press('Enter')
    await settings.getByText(team+' saved · version 1').waitFor()

    await sender.goto(app.origin+'/app')
    await sender.getByRole('button',{name:'Browse templates'}).waitFor()
    assert.equal(await sender.getByRole('button',{name:'New envelope',exact:true}).count(),0)
    await sender.getByRole('button',{name:'Browse templates'}).click()
    const bulk = sender.getByRole('region',{name:'Bulk send',exact:true})
    await bulk.getByRole('button',{name:'Preview batch'}).waitFor()
    assert.equal(await sender.getByRole('button',{name:'New template',exact:true}).count(),0)
    const rejected = await sender.evaluate(async draft=>{
      const response = await fetch('/api/inkwell/commands',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
        command:'envelope.prepare',commandId:crypto.randomUUID(),input:draft,
      })})
      return {status:response.status,code:(await response.json()).code}
    },{...document,signers:[{name:'Blocked Client',email:`blocked.${width}@clients.example`}]})
    assert.deepEqual(rejected,{status:403,code:'templates_only'})

    await sender.getByRole('button',{name:'Use '+title,exact:true}).click()
    const recipient = `client.${width}@clients.example`
    await sender.getByLabel('Client name',{exact:true}).fill('Mara Quinn')
    await sender.getByLabel('Client email',{exact:true}).fill(recipient)
    await sender.getByRole('button',{name:'Prepare to send'}).click()
    const detail = sender.getByRole('region',{name:title,exact:true})
    await detail.getByLabel(/confirm it is eligible for electronic signature/).check()
    await detail.getByRole('button',{name:'Approve and invite first recipient'}).click()
    await detail.getByLabel(/confirm it is eligible for electronic signature/).waitFor({state:'detached'})
    assert.ok(app.mail(recipient,'Please sign:'))

    await sender.getByRole('button',{name:'Templates',exact:true}).click()
    const batchName = `Field batch ${width}`
    const rows = ['name,email',...Array.from({length:6},(_,i)=>`Client ${i},batch.${width}.${i}@clients.example`)]
    await bulk.getByLabel('Batch name').fill(batchName)
    await bulk.getByLabel('Bulk template').selectOption(templateId)
    await bulk.getByLabel('Bulk spreadsheet').setInputFiles({name:'clients.csv',mimeType:'text/csv',buffer:Buffer.from(rows.join('\n'))})
    await bulk.getByRole('button',{name:'Preview batch'}).click()
    const preview = sender.getByRole('region',{name:'Batch preview'})
    await preview.getByRole('heading',{name:batchName}).waitFor()
    // Pause between the two processing requests, then revoke through Settings in another session.
    let requestCount = 0, resume
    const resumed = new Promise(resolve=>{resume=resolve})
    await sender.route('**/api/inkwell/bulk/*/process',async route=>{
      if (++requestCount === 2) await resumed
      await route.continue()
    })
    await preview.getByLabel(/authorize every valid row/).check()
    await preview.getByRole('button',{name:'Approve batch once'}).click()
    try {
      await preview.getByRole('status').filter({hasText:'5 prepared'}).waitFor()
      assert.ok(app.mail(`batch.${width}.0@clients.example`,'Please sign:'))
      await selector.selectOption(profileId)
      await settings.getByLabel('Allow bulk sending').uncheck()
      await settings.getByRole('button',{name:'Save profile'}).press('Enter')
      await settings.getByText(profileName+' saved · version 2').waitFor()
    } finally { resume() }
    await preview.getByText('6 rows · 0 invalid · 5 prepared · held').waitFor()
    assert.equal(app.mail(`batch.${width}.5@clients.example`,'Please sign:'),undefined)
    await sender.reload()
    await sender.getByRole('button',{name:'Templates',exact:true}).click()
    await bulk.getByText('Bulk sending requires a grant from an owner or admin.').waitFor()
    assert.equal(await bulk.getByRole('button',{name:'Preview batch'}).count(),0)
    await axe(sender,`ADMIN-008 sender ${width}`)

    const audit = admin.getByRole('region',{name:'Account audit log'})
    await audit.getByRole('searchbox',{name:'Search account changes'}).fill(profileName)
    await audit.getByRole('button',{name:'Search audit log'}).click()
    const change = audit.getByRole('article',{name:'send_policy_scope.changed · send-policy-scope:'+profileId}).first()
    await change.getByText('Before and after',{exact:true}).click()
    assert.equal(JSON.parse(await change.getByLabel('Before change').innerText()).permissions.bulkSend,true)
    assert.equal(JSON.parse(await change.getByLabel('After change').innerText()).permissions.bulkSend,false)
    assert.ok(await admin.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await axe(admin,`ADMIN-008 Settings ${width}`)
    await senderContext.close()
    await ownerContext.close()
  }
  console.log('ADMIN-008 Settings, template sending, bulk hold and audit passed at 1440 and 390')
} finally { await app.close() }
