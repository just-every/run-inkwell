import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFile, rm } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { chromium } from '@playwright/test'

const mode = process.argv[2]
assert.ok(['preview','demo'].includes(mode))

function rer(...args) {
  const child = spawn(process.execPath, ['node_modules/@runeditrun/rer/global/rer.mjs',...args,'--json'],
    { stdio:['ignore','pipe','pipe'] })
  const ready=Promise.withResolvers()
  let issues=''
  child.stderr.on('data', chunk=>{issues+=chunk})
  createInterface({input:child.stdout}).on('line', line=>{
    try {
      const event=JSON.parse(line)
      if (event.event==='ready') ready.resolve(event)
      if (event.event==='error') issues+=line
    } catch {}
  })
  const done=new Promise(resolve=>child.once('close',code=>{
    if (code!==0) console.log(args[0],code,issues.match(/migration|build|setup|refused|install|pnpm|timeout|owner entry|lockfile|missing|ENOENT|ERR_\w+/ig))
    ready.resolve(null)
    resolve(code)
  }))
  return {ready:ready.promise,done}
}

async function visit(browser, entry, width, replay, initialize) {
  const {origin,pathname}=entry
  assert.equal(entry.hostname,'127.0.0.1')
  assert.equal(pathname,'/__dev/key')
  assert.equal(entry.search,mode==='demo'?'?owner':'')
  const context=await browser.newContext({viewport:{width,height:960}})
  try {
    const page=await context.newPage()
    const documents=[], fragments=[]
    page.on('response', response=>{
      if(response.request().isNavigationRequest()) documents.push([new URL(response.url()).pathname,response.status()])
    })
    await context.route('**/*', async route=>{
      const request=route.request()
      if (new URL(request.url()).origin!==origin) return route.abort()
      if (request.method()==='POST' && request.url()===origin+pathname)
        fragments.push(await page.evaluate(()=>location.hash.length))
      return route.continue()
    })
    const session=()=>context.request.get(origin+'/auth/session',{maxRedirects:0})
    assert.equal((await context.cookies()).length,0)
    if (!replay) {
      const key=new URLSearchParams(entry.hash.slice(1)).get('rer-dev')
      assert.ok(key)
      const denied=await context.request.post(origin+pathname,{headers:{origin:'http://127.0.0.2','sec-fetch-site':'cross-site'},data:{key},maxRedirects:0})
      assert.equal(denied.status(),403)
      assert.equal((await context.cookies()).length,0)
      assert.equal((await session()).status(),401)
    }
    const [exchange]=await Promise.all([
      page.waitForResponse(r=>r.url()===origin+pathname&&r.request().method()==='POST'),
      page.goto(entry.href,{waitUntil:'commit'})
    ])
    console.log(width,'key exchange',exchange.status(),replay?'replay':'after foreign request refused')
    assert.equal(exchange.status(),replay ? 403 : 204)
    assert.deepEqual(fragments,[0])
    console.log(mode,width,'fragment removed before exchange')
    if (replay) {
      assert.equal((await session()).status(),401)
      assert.equal((await context.cookies()).length,0)
      console.log('Replay session refused, no cookie')
      return
    }
    assert.equal(exchange.headers().location,'/app')
    await page.waitForURL(url=>url.pathname!==pathname,{waitUntil:'load'})
    assert.equal(new URL(page.url()).hash,'')
    const response=await session()
    assert.equal(response.status(),200)
    const {kind,operator:owner}=await response.json()
    assert.equal(kind,'native')
    assert.equal(owner.role,'owner')
    assert.equal(owner.status,'active')
    const path=new URL(page.url()).pathname
    console.log(mode,width,'Active native owner 200, automatic landing',path,documents)
    if (initialize) {
      assert.ok(['/app','/setup'].includes(path))
      if (path==='/setup') {
        const confirmed=await context.request.post(origin+'/setup',{headers:{origin},form:{displayName:'Harbour Owner',confirm:'yes'},maxRedirects:0})
        assert.equal(confirmed.status(),303)
        assert.equal(confirmed.headers().location,'/app')
        console.log('First run confirmed',confirmed.status())
      }
    } else {
      assert.equal(path,'/app')
      await page.locator('main.iw-main h1').first().waitFor({state:'visible'})
      await page.evaluate(()=>document.fonts.ready)
      assert.equal(page.url(),origin+'/app')
      assert.deepEqual(documents,[[pathname,200],['/app',200]])
      assert.equal(await page.locator('a[href^="/signin"]:visible').count(),0)
      assert.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width])
      await page.screenshot({path:process.env.RUNNER_TEMP+'/workspace-'+mode+'-'+width+'.png'})
      console.log(mode,width,'automatic workspace /app 200, visible, no sign-in, no overflow')
    }
  } finally { await context.close() }
}

async function run() {
  const answers=process.env.RUNNER_TEMP+'/inkwell-answers.json'
  await writeFile(answers,JSON.stringify({MAIL_PROVIDER:'none'}),{mode:0o600})
  try {
    assert.equal(await rer('setup','--owner-email','owner@harbour.example','--answers',answers,'--non-interactive').done,0)
  } finally { await rm(answers) }
  const browser=await chromium.launch()
  const server=rer(mode,'--foreground')
  try {
    const initial=await server.ready
    assert.ok(initial)
    await visit(browser,new URL(initial.ownerOpenUrl),1440,false,true)
    for (const width of [1440,390]) {
      const next=rer(mode,'--foreground')
      const ready=await next.ready
      assert.ok(ready)
      assert.equal(await next.done,0)
      const entry=new URL(ready.ownerOpenUrl)
      await visit(browser,entry,width,false,false)
      await visit(browser,entry,width,true,false)
    }
  } finally {
    await browser.close()
    assert.equal(await rer(mode,'--stop').done,0)
    assert.equal(await server.done,0)
    console.log('Stopped',mode)
  }
}
await run().catch(e=>{
  console.log('Open failed',e.name,String(e.stack).match(/fixtures\/open\.mjs:\d+:\d+/g))
  process.exitCode=1
})
