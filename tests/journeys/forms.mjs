// FORM-001: publish from Templates, follow the share link through both signatures, and close it to new submissions.
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import jsQR from 'jsqr'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { PDFDocument } from 'pdf-lib'
import { startInkwellWithMail } from './mail-worker.mjs'
import { axe } from './a11y.mjs'
const app=await startInkwellWithMail({turnstile:true}),proof=process.env.INKWELL_FORMS_PROOF_DIR??'/tmp/inkwell-form-screens'
let embeddedMarkup=''
const publisherSite=createServer((_request,response)=>{
 response.setHeader('content-type','text/html')
 response.end(`<!doctype html><html lang="en"><head><title>Publisher website</title></head><body style="margin:0">${embeddedMarkup}</body></html>`)
})
try{
 await mkdir(proof,{recursive:true})
 await new Promise((resolve,reject)=>publisherSite.once('error',reject).listen(0,'127.0.0.1',resolve))
 const externalPage=`http://localhost:${publisherSite.address().port}/nda`
 const pdf=await PDFDocument.create();pdf.addPage([612,792]).drawText('Harbour Studio - Mutual nondisclosure agreement',{x:60,y:730})
 for(const width of [1440,390]){
  const title=`Harbour NDA ${width}`,companyEmail=`company.form.${width}@harbour.example`,visitorEmail=`visitor.form.${width}@clients.example`
  // Order in the form payload is the template role index, independent of the signing order.
  const template=await app.command('template.save',{title,filename:'nda.pdf',pdfBase64:Buffer.from(await pdf.save()).toString('base64'),roles:[{role:'Company',order:2},{role:'Visitor',order:1}],fields:[{id:'visitor',label:'Visitor signature',type:'signature',signer:1,page:0,x:.1,y:.25,width:.4,height:.05},{id:'company',label:'Company signature',type:'signature',signer:0,page:0,x:.1,y:.45,width:.4,height:.05}]})
  const viewport={width,height:width===390?844:1000},publisher=await app.browser.newContext({viewport,hasTouch:width===390})
  let grantPublisher
  if(width===390){
   const email='form.publisher@harbour.example'
   await app.call('/auth/invite',{cookie:app.owner,body:{email,displayName:'Form Publisher',role:'member'},status:202})
   const token=new URL(app.mail(email,'').text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
   const {cookie}=await app.call('/auth/confirm',{body:{token},status:303})
   const {actor}=(await app.call('/api/inkwell',{cookie})).value
   await app.command('member.role',{operatorId:actor.id,role:'sender'})
   await app.command('template.share',{id:template.id,email,access:'use'})
   const separator=cookie.indexOf('=')
   await publisher.addCookies([{name:cookie.slice(0,separator),value:cookie.slice(separator+1),url:app.origin}])
   grantPublisher=()=>app.call('/api/inkwell/web-form-permissions',{cookie:app.owner,body:{memberId:actor.id,enabled:true,expectedVersion:0,commandId:crypto.randomUUID()}})
  }else await publisher.addCookies([app.ownerCookie()])
  const review=await publisher.newPage();review.setDefaultTimeout(20000)
  const capture=async(name,page)=>{assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await axe(page,`FORM-001 ${name} ${width}`);await page.screenshot({path:`${proof}/${width}-${name}.png`})}
  const openTemplates=async()=>{
   await review.goto(app.origin+'/app')
   await review.getByRole('button',{name:'Templates',exact:true}).click()
  }
  const startPublish=review.getByRole('button',{name:`Publish signing form from ${title}`,exact:true})
  if(grantPublisher){
   const refused=review.waitForResponse(response=>new URL(response.url()).pathname==='/api/inkwell/forms')
   await openTemplates()
   assert.equal((await refused).status(),403)
   await review.getByRole('button',{name:`Use ${title}`,exact:true}).waitFor()
   await expect(startPublish).toHaveCount(0)
   await grantPublisher()
  }
  await openTemplates()
  const publications=review.getByRole('region',{name:'Published signing forms',exact:true})
  await publications.waitFor()
  if(grantPublisher)await expect(publications.getByRole('heading',{name:'Harbour NDA 1440',exact:true})).toHaveCount(0)
  await startPublish.click()
  const editor=review.getByRole('region',{name:'Publish signing form',exact:true})
  await expect(editor.getByRole('option',{name:'Company',exact:true})).toHaveCount(0)
  await editor.getByLabel('Visitor role',{exact:true}).selectOption({label:'Visitor'})
  await editor.getByLabel('Company name',{exact:true}).fill('Company signer')
  await editor.getByLabel('Company email',{exact:true}).fill(companyEmail)
  await editor.getByLabel('Total submissions',{exact:true}).fill('12')
  await editor.getByLabel('Daily submissions (UTC)',{exact:true}).fill('3')
  await editor.getByLabel('Link expiry in days',{exact:true}).fill('30')
  await capture('publish-nda',review)
  await editor.getByRole('button',{name:'Publish form',exact:true}).click()
  const publication=publications.getByRole('region',{name:title,exact:true}),shareLink=publication.getByLabel('Share link',{exact:true})
  await expect(shareLink).toBeFocused()
  const publicUrl=await shareLink.inputValue(),formId=new URL(publicUrl).pathname.split('/').at(-1)
  const listed=(await app.call('/api/inkwell/forms',{cookie:app.owner})).value.forms.find(form=>form.id===formId)
  assert.equal(listed.totalLimit,12);assert.equal(listed.dailyLimit,3)
  assert.ok(Math.abs(Date.parse(listed.expiresAt)-Date.parse(listed.createdAt)-30*86400000)<2000)
  assert.equal(await publication.getByRole('link',{name:'Open signing form',exact:true}).getAttribute('href'),publicUrl)
  const qrUrl=await publication.getByRole('link',{name:'Download QR code',exact:true}).getAttribute('href')
  await publication.getByText('Embed on a website',{exact:true}).click()
  const embedSnippet=await publication.getByLabel('Embed code',{exact:true}).inputValue()
  embeddedMarkup=embedSnippet
  await capture('published-nda',review)
  const policy=async mode=>{const p=(await app.call('/api/inkwell/send-policies',{cookie:app.owner})).value.policies.find(p=>p.source==='web_form');return app.command('account.send_policy',{source:'web_form',mode,templates:[template.id],expectedVersion:p.version})}
  const submit=async(email,name)=>{
   const challenge=(await app.call(`/api/forms/${formId}/code`,{body:{email,turnstileToken:'synthetic-inkwell-code'}})).value.challengeId
   const code=app.mail(email,'Your Inkwell web-form verification code').text.match(/\b\d{6}\b/)[0]
   const grant=(await app.call(`/api/forms/${formId}/verify`,{body:{challengeId:challenge,code,turnstileToken:'synthetic-inkwell-verify'}})).value.admissionToken
   return app.call(`/api/forms/${formId}/submit`,{body:{name,admissionToken:grant,turnstileToken:'synthetic-inkwell-submit',commandId:crypto.randomUUID()},headers:{'cf-connecting-ip':width===390?'192.0.2.39':'192.0.2.14'}})
  }
  await policy('autonomous')
  const signer=await app.browser.newContext({viewport,hasTouch:width===390})
  await signer.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',route=>route.fulfill({contentType:'application/javascript',body:"window.turnstile={render:(element,options)=>{element.textContent='Bot check complete';document.body.dataset.botRenders=Number(document.body.dataset.botRenders||0)+1;queueMicrotask(()=>options.callback('synthetic-inkwell-'+options.action.split('_').at(-1)));return 'synthetic-widget'},remove:()=>{}}"}))
  const embedPage=await signer.newPage();embedPage.setDefaultTimeout(20000)
  await signer.route(app.origin+'/synthetic-embed-proof',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="en"><head><title>Embedded signing form proof</title></head><body style="margin:0">${embedSnippet}</body></html>`}))
  await embedPage.goto(app.origin+'/synthetic-embed-proof');const frame=embedPage.frameLocator('iframe');await frame.getByLabel('Your name',{exact:true}).waitFor();assert.ok(await embedPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await embedPage.screenshot({path:`${proof}/${width}-embedded-entry.png`})
  await embedPage.goto(externalPage)
  await expect(frame.getByRole('heading',{name:title,exact:true})).toBeVisible()
  await expect(frame.getByLabel('Your email',{exact:true})).toHaveCount(0)
  const [page]=await Promise.all([embedPage.waitForEvent('popup'),frame.getByRole('link',{name:'Open signing form in a new tab',exact:true}).click()])
  page.setDefaultTimeout(20000)
  await page.waitForURL(publicUrl)
  await expect(page.getByText(/You sign as Visitor\./)).toBeVisible()
  const qr=await signer.request.get(qrUrl);assert.equal(qr.status(),200)
  const pixels=await page.evaluate(async svg=>{const image=new Image();image.src='data:image/svg+xml;base64,'+btoa(svg);await image.decode();const canvas=document.createElement('canvas');canvas.width=canvas.height=512;const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,512,512);context.drawImage(image,0,0,512,512);return [...context.getImageData(0,0,512,512).data]},await qr.text())
  assert.equal(jsQR(new Uint8ClampedArray(pixels),512,512)?.data,publicUrl,'the downloaded QR encodes the exact public form URL')
  await page.getByLabel('Your name',{exact:true}).fill('Mara Quinn');await page.getByLabel('Your email',{exact:true}).fill(visitorEmail);await capture('public-entry',page)
  await page.getByRole('button',{name:'Email me a code',exact:true}).click();await page.getByLabel('Email verification code',{exact:true}).waitFor();await capture('public-email-code',page)
  const visitorCode=app.mail(visitorEmail,'Your Inkwell web-form verification code').text.match(/\b\d{6}\b/)[0]
  const codeInput=page.getByLabel('Email verification code',{exact:true}),verifyEmail=page.getByRole('button',{name:'Verify email',exact:true})
  await codeInput.fill(String((Number(visitorCode)+1)%1000000).padStart(6,'0'))
  await verifyEmail.click()
  await expect(page.getByRole('alert')).toHaveText('The email verification code is incorrect.')
  await expect(page.locator('body')).toHaveAttribute('data-bot-renders','3')
  await codeInput.fill(visitorCode)
  await verifyEmail.click()
  await page.getByRole('button',{name:'Continue to agreement',exact:true}).waitFor();await capture('public-verified',page)
  await page.getByRole('button',{name:'Continue to agreement',exact:true}).click()
  await page.waitForURL('**/sign/*')
  const created=(await app.call('/api/inkwell/envelopes?q='+encodeURIComponent(title),{cookie:app.owner})).value.envelopes.find(envelope=>envelope.formSubmission?.id===formId)
  assert.ok(created);assert.equal(created.formSubmission.publicRole,1)
  await page.getByRole('heading',{name:'Electronic record and signature disclosure',exact:true}).waitFor();await capture('verified-disclosure',page)
  await page.getByRole('checkbox',{name:/I have read the electronic record/}).check();await page.getByRole('button',{name:'Agree and continue',exact:true}).click()
  await page.getByRole('radio',{name:'Type',exact:true}).waitFor();await capture('signing',page)
  await expect(page.getByRole('textbox',{name:/Company signature/})).toHaveCount(0)
  assert.ok(!app.mail(companyEmail,'Please sign:'),'the fixed countersigner is invited after the visitor signs')
  await page.getByRole('textbox',{name:/Visitor signature/}).fill('Mara Quinn');await page.getByRole('checkbox',{name:/I have reviewed this document/}).check();await page.getByRole('button',{name:'Sign document',exact:true}).click()
  await page.getByRole('heading',{name:'Your signature has been recorded.',exact:true}).waitFor();await page.reload();await page.getByRole('heading',{name:'Your signature has been recorded.',exact:true}).waitFor();await capture('signed',page)
  await expect.poll(()=>Boolean(app.mail(companyEmail,'Please sign:'))).toBe(true)
  const company=await app.browser.newContext({viewport,hasTouch:width===390}),companyPage=await company.newPage()
  await companyPage.goto(app.mail(companyEmail,'Please sign:').text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0])
  await companyPage.getByRole('button',{name:'Email me a code',exact:true}).click()
  await companyPage.getByText('Code sent. Check your email.',{exact:true}).waitFor()
  await companyPage.getByLabel('Email verification code',{exact:true}).fill(app.mail(companyEmail,'Your Inkwell verification code').text.match(/\b\d{6}\b/)[0])
  await companyPage.getByRole('button',{name:'Verify code',exact:true}).click()
  await companyPage.getByRole('checkbox',{name:/I have read the electronic record/}).check()
  await companyPage.getByRole('button',{name:'Agree and continue',exact:true}).click()
  await companyPage.getByRole('textbox',{name:/Company signature/}).fill('Company signer')
  await companyPage.getByRole('checkbox',{name:/I have reviewed this document/}).check()
  await companyPage.getByRole('button',{name:'Sign document',exact:true}).click()
  await companyPage.getByRole('heading',{name:'All signatures are complete.',exact:true}).waitFor()
  const completed=(await app.call('/api/inkwell/envelopes/'+created.id,{cookie:app.owner})).value.envelope
  assert.equal(completed.status,'completed')
  assert.deepEqual(completed.signers.map(signer=>signer.email),[companyEmail,visitorEmail])
  assert.ok(completed.signers.every(signer=>signer.signedAt))
  await company.close()
  await signer.close()
  await policy('off');const held=await submit(`held.form.${width}@clients.example`,'Held customer')
  await review.goto(app.origin+'/app');await review.getByRole('row',{name:new RegExp(title)}).first().click()
  await review.getByText('Sending held.',{exact:true}).waitFor();await capture('held-owner-review',review)
  const detail=review.getByRole('region',{name:title,exact:true}),close=detail.getByRole('button',{name:'Close',exact:true})
  await expect(detail.getByRole('button',{name:'Edit draft',exact:true})).toHaveCount(0)
  await close.hover();await review.getByRole('tooltip',{name:'Close details',exact:true}).waitFor();await review.mouse.move(0,0);await review.getByRole('tooltip').waitFor({state:'detached'});await close.focus();assert.ok(await review.getByRole('tooltip',{name:'Close details',exact:true}).isVisible());await review.keyboard.press('Escape')
  await detail.getByLabel(/confirm it is eligible for electronic signature/).check();await detail.getByRole('button',{name:'Approve and invite first recipient',exact:true}).click();await review.getByText('Sending held.',{exact:true}).waitFor({state:'detached'});await capture('owner-confirmed',review)
  assert.equal((await app.call('/api/inkwell/envelopes/'+held.value.result.id,{cookie:app.owner})).value.envelope.status,'awaiting_signature')
  await openTemplates()
  await expect(shareLink).toHaveValue(publicUrl)
  await publication.getByRole('button',{name:'Disable form',exact:true}).click()
  await expect(publication.getByRole('status')).toContainText('Disabled')
  await expect(shareLink).toHaveCount(0)
  await openTemplates()
  await expect(publication.getByRole('status')).toContainText('Disabled')
  const newcomer=await app.browser.newContext({viewport,hasTouch:width===390}),closed=await newcomer.newPage()
  await closed.goto(publicUrl)
  await expect(closed.getByRole('alert')).toHaveText('This web form is unavailable.')
  await expect(closed.getByRole('button',{name:'Email me a code',exact:true})).toHaveCount(0)
  await app.call(`/api/forms/${formId}/code`,{body:{email:'new.visitor@clients.example',turnstileToken:'synthetic-inkwell-code'},status:404})
  assert.ok(!app.mail('new.visitor@clients.example','Your Inkwell web-form verification code'))
  await newcomer.close();await publisher.close()
 }
 console.log('FORM-001/SEND-001: Templates publication and disablement, signed-out admission, both signatures, QR and embed, and unsigned publisher-reviewed hold passed at 1440/390.')
}finally{
 await app.close()
 if(publisherSite.listening)await new Promise(resolve=>publisherSite.close(resolve))
}
