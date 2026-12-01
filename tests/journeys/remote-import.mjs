import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { startInkwellWithMail } from './mail-worker.mjs'
import { remoteImportFake } from '../fixtures/remote-import.mjs'
const address=(name,domain='example.test')=>[name,domain].join('@')

export async function remoteImportJourney() {
 const images=process.env.INKWELL_REMOTE_IMPORT_IMAGES??'/tmp/inkwell-remote-import-screens'
 await mkdir(images,{recursive:true})
 // Assertions use one desktop viewport. The phone run records the same changed states once.
 for(const width of [1440,390]) {
  const acrobat=await remoteImportFake('acrobat'),dropbox=await remoteImportFake('dropbox')
  dropbox.paginate()
  const app=await startInkwellWithMail({networkEdge:async request=>await acrobat.edge(request)??await dropbox.edge(request)})
  try {
   const senders=[]
   for(const email of [address('first'),address('second')]) {
    await app.call('/auth/invite',{cookie:app.owner,body:{email,role:'member',displayName:email.split('@')[0]},status:202})
    const message=app.mail(email,''),token=new URL(message.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
    const cookie=(await app.call('/auth/confirm',{body:{token},status:303})).cookie
    const actor=(await app.call('/api/inkwell',{cookie})).value.actor
    await app.command('member.role',{operatorId:actor.id,role:'sender'})
    senders.push(cookie)
   }
   const context=await app.browser.newContext({viewport:{width,height:900}})
   await context.addCookies([app.ownerCookie()]);const page=await context.newPage()
   await page.goto(app.origin+'/app');await page.getByRole('button',{name:'Move in',exact:true}).click()
   const screen=page.getByRole('region',{name:'API move-in'})
   await screen.waitFor()

   const capture=async name=>{if(width===1440)assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scroll');await page.screenshot({path:`${images}/${width}-${name}.png`,fullPage:true})}
   await screen.getByRole('combobox',{name:/Signing provider/}).selectOption('dropbox')
   await screen.getByLabel('Fallback administrator email',{exact:true}).fill(address('owner','harbour.example'))
   await screen.getByRole('button',{name:'Start account review',exact:true}).click()
   await screen.getByRole('status').filter({hasText:'Account review: reviewing.'}).waitFor()
   await capture('account-reviewing')
   await screen.getByLabel('Dropbox Sign API key',{exact:true}).fill('synthetic-inkwell-99')
   await screen.getByRole('button',{name:'Review account pages',exact:true}).click()
   await screen.getByRole('status').filter({hasText:'Account review: ready.'}).waitFor()
   if(width===1440){assert.match(await screen.getByRole('status').innerText(),/2 pages reviewed.*3 agreements.*1 templates/);assert.equal(await screen.getByText('declined: 1 record',{exact:true}).count(),1);assert.equal(await screen.getByRole('button',{name:'Approve account import',exact:true}).isDisabled(),true)}
   await capture('account-ready')
   await screen.getByRole('button',{name:'Pause account job',exact:true}).focus();await page.keyboard.press('Enter')
   await screen.getByRole('status').filter({hasText:'Account review: paused.'}).waitFor();await capture('account-paused')
   await page.reload();await page.getByRole('button',{name:'Move in',exact:true}).click()
   await screen.getByRole('button',{name:/Open saved review/}).click()
   await screen.getByRole('status').filter({hasText:'Account review: paused.'}).waitFor()
   if(width===1440){assert.equal(await screen.getByRole('combobox',{name:/Signing provider/}).inputValue(),'dropbox');assert.equal(await screen.getByLabel('Dropbox Sign API key',{exact:true}).inputValue(),'')}
   await screen.getByRole('button',{name:'Resume account job',exact:true}).click()
   await screen.getByRole('status').filter({hasText:'Account review: ready.'}).waitFor()
   await screen.getByRole('button',{name:'Cancel account job',exact:true}).click()
   await screen.getByRole('status').filter({hasText:'Account review: cancelled.'}).waitFor();await capture('account-cancelled')
   for(const provider of ['acrobat','dropbox']) {
    await screen.getByRole('combobox',{name:/Signing provider/}).selectOption(provider)
    await screen.getByLabel(provider==='acrobat'?'Acrobat access token':'Dropbox Sign API key',{exact:true}).fill('synthetic-inkwell-99')
    await screen.getByLabel('Fallback administrator email',{exact:true}).fill(address('owner','harbour.example'))
    await screen.getByRole('button',{name:'Preview provider import',exact:true}).click()
    await screen.getByRole('heading',{name:'Provider import preview'}).waitFor()
    if(width===1440){assert.equal(await screen.getByText('2 agreements · 1 templates',{exact:true}).count(),1);assert.equal(await screen.getByLabel(provider==='acrobat'?'Acrobat access token':'Dropbox Sign API key',{exact:true}).inputValue(),'')}
    await capture(provider+'-preview')
    await screen.getByRole('checkbox',{name:'I reviewed the source owners, skipped items and batch fingerprint.'}).focus()
    await page.keyboard.press('Space')
    await screen.getByRole('button',{name:'Import reviewed batch',exact:true}).focus();await page.keyboard.press('Enter')
    await screen.getByRole('status').filter({hasText:'Import complete.'}).waitFor();await capture(provider+'-complete')
    if(width===1440){
     const axe=await readFile('node_modules/axe-core/axe.min.js','utf8');await page.addScriptTag({content:axe})
     const violations=await page.evaluate(async()=> (await window.axe.run(document.querySelector('[aria-label="API move-in"]'),{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}})).violations)
     assert.deepEqual(violations.map(v=>v.id),[],'import controls meet accessibility checks')
    }
   }
   await screen.getByRole('button',{name:'Start account review',exact:true}).click()
   await screen.getByLabel('Dropbox Sign API key',{exact:true}).fill('synthetic-inkwell-99')
   await screen.getByRole('button',{name:'Review account pages',exact:true}).click()
   await screen.getByRole('status').filter({hasText:'Account review: ready.'}).waitFor()
   await screen.getByRole('checkbox',{name:'I reviewed all account counts, owners and skipped items.'}).focus();await page.keyboard.press('Space')
   await screen.getByRole('button',{name:'Approve account import',exact:true}).focus();await page.keyboard.press('Enter')
   await screen.getByRole('status').filter({hasText:'Account review: importing.'}).waitFor();await capture('account-importing')
   await app.scheduled(Date.now(),'* * * * *')
   await app.scheduled(Date.now(),'* * * * *')
   await screen.getByRole('button',{name:'Refresh account progress',exact:true}).click()
   await screen.getByRole('status').filter({hasText:'Account review: complete.'}).waitFor();await capture('account-complete')
   const report=page.getByRole('region',{name:'Move in from Docusign'})
   await report.getByLabel('Envelope Recipient Report CSV').setInputFiles('tests/fixtures/docusign/envelope-recipient-report.csv')
   await report.getByLabel('Docusign sender account ID').fill('842617593')
   await report.getByLabel('Docusign fallback administrator email').fill(address('owner','harbour.example'))
   await report.getByRole('button',{name:'Preview Docusign report'}).click()
   await report.getByText('7 envelopes ready to import.').waitFor()
   await report.getByText('5 completed · 1 declined · 1 voided', {exact:true}).waitFor()
   await report.getByText('Recipient Company Name', {exact:true}).waitFor()
   await report.getByText(/Duplicate recipient row skipped/).waitFor()
   if(width===390)await page.addScriptTag({content:await readFile('node_modules/axe-core/axe.min.js','utf8')})
   const reportViolations=await report.evaluate(async element=>(await window.axe.run(element,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}})).violations)
   assert.deepEqual(reportViolations.map(v=>v.id),[],'Docusign preview meets accessibility checks')
   const applyReport=report.getByRole('button',{name:'Import reviewed Docusign report'})
   assert.equal(await applyReport.isDisabled(),true)
   await report.getByRole('checkbox').focus();await page.keyboard.press('Space')
   await applyReport.focus();await page.keyboard.press('Enter')
   await report.getByRole('status').filter({hasText:'Import complete.'}).waitFor()
   await page.getByRole('button',{name:'Envelopes',exact:true}).click()
   await page.getByRole('group',{name:'Filter envelopes'}).getByRole('button',{name:/^Imported/}).click()
   const title='Renewal, plan "Café"'
   await page.getByRole('table',{name:'Envelopes'}).getByText(title,{exact:true}).click()
   const detail=page.getByRole('region',{name:'Docusign report details'})
   await detail.getByText('王 小明',{exact:true}).waitFor()
   await detail.getByText('01:02:49',{exact:true}).waitFor()
   assert.equal(await page.getByRole('link',{name:'Original PDF',exact:true}).count(),0)
   await capture('docusign-record')
   await context.close()
   if(width===1440)for(const [i,cookie] of senders.entries()) {
    const senderContext=await app.browser.newContext({viewport:{width,height:900}})
    await senderContext.addCookies([{name:cookie.split('=')[0],value:cookie.slice(cookie.indexOf('=')+1),url:app.origin}])
    const senderPage=await senderContext.newPage();await senderPage.goto(app.origin+'/app')
    await senderPage.getByText(`acrobat ${i===0?'first':'second'} agreement`,{exact:true}).waitFor()
    assert.equal(await senderPage.getByText(`acrobat ${i===0?'second':'first'} agreement`,{exact:true}).count(),0,'other sender records stay private in the UI')
    await senderPage.getByText(i===0?title:'Freight renewal',{exact:true}).waitFor()
    assert.equal(await senderPage.getByText(i===0?'Freight renewal':title,{exact:true}).count(),0,'Docusign histories stay private to the mapped sender')
    await senderContext.close()
   }
  }finally{await app.close()}
 }
 console.log('Remote import screens passed: provider preview, keyboard approval, sender privacy, accessibility; proof at 1440 and 390')
}

if(process.argv[1]===fileURLToPath(import.meta.url))await remoteImportJourney()
