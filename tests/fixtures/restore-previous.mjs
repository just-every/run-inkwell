import { strict as assert } from 'node:assert'
import { mkdtemp, readFile, writeFile, rm, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { getPlatformProxy } from 'wrangler'
import { harness } from '../harness.mjs'

const [label, previous] = process.argv.slice(2)
const { archive, id, original } = JSON.parse(gunzipSync(await readFile('tests/fixtures/' + label + '.json.gz')))
const dir = await mkdtemp(join(tmpdir(), 'inkwell-custody-'))
const input = join(dir,'source.rer')
const gap = label === 'hubspot'
const run = (cwd, args, status = 0) => {
  const result = spawnSync('pnpm', args, { cwd, encoding:'utf8', timeout: 120_000 })
  const report = result.stdout + result.stderr
  console.log(args.join(' '), result.status, report.match(/schema_mismatch[:\w.]+|target_not_empty[:\w.]*/g))
  if (result.status !== status) console.log('Failure class', result.error?.code, report.match(/(?:[a-z_]+_failed|[a-z_]+_refused|[a-z_]+_missing|ERR_\w+|Error: [^\n]{1,150})/g))
  assert.equal(result.status,status)
  return report
}
const inspect = async (root, empty) => {
  const proxy = await getPlatformProxy({configPath:join(root,'wrangler.jsonc'),persist:{path:join(root,'.wrangler/state/v3')},remoteBindings:false})
  try {
    const db = proxy.env.DB
    const {results} = await db.prepare("SELECT data FROM iw_blobs WHERE envelope_id=? AND kind='original' ORDER BY part").bind(id).all()
    if (empty) {
      assert.equal(results.length,0)
      assert.equal(await db.prepare('SELECT COUNT(*) n FROM iw_envelopes').first('n'),0)
    } else assert.equal(Buffer.concat(results.map(row => Buffer.from(row.data))).toString('base64'),original)
    const log = (await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all()).results.map(row=>row.name)
    console.log('Native ledger',log.length,log.slice(88,93),'PDF',empty?'absent':'identical')
    return log
  } finally {await proxy.dispose()}
}
async function worker(archive, status) {
  const app = await harness({migrationLedger:true,mailProvider:null})
  try {
    const reply = await app.send('/api/inkwell/archive/restore',{archive},app.owner)
    console.log('Worker',reply.status,reply.value.error)
    assert.equal(reply.status,status)
    if (status === 409) {
      assert.match(reply.value.error,/migration_history:0090_bulk_preview_revision.sql/)
      assert.equal(await app.db.prepare('SELECT COUNT(*) n FROM iw_envelopes').first('n'),0)
    } else {
      const pdf = await app.send('/api/inkwell/envelopes/'+id+'/artifacts/original',undefined,app.owner)
      assert.equal(pdf.status,200)
      assert.equal(Buffer.from(pdf.bytes).toString('base64'),original)
    }
    assert.equal((await app.send('/auth/session',undefined,app.owner)).status,200)
  } finally {await app.close()}
}
try {
  await writeFile(input,archive.ndjson)
  await worker(archive, gap ? 409 : 200)
  const args = ['exec','rer','import','--input',input,'--yes','--json']
  // A disposable destination, independent of the Worker and the test checkout.
  const root = join(dir,'target')
  await cp(process.cwd(),root,{recursive:true,filter:file=>!['.git','.wrangler','node_modules','dist','.rer','.cache','.tanstack','.output'].includes(file.split('/').at(-1))})
  run(root,['install','--frozen-lockfile'])
  run(root,['run','deps'])
  const result = run(root,args,gap?4:0)
  const ledger = await inspect(root,gap)
  if (gap) {
    assert.match(result,/migration_history:0090_bulk_preview_revision.sql/)
    run(previous,args)
    const before = await inspect(previous,false)
    const upgrade=join(dir,'upgrade')
    await cp(root,upgrade,{recursive:true,filter:file=>!['.wrangler','node_modules','.rer'].includes(file.split('/').at(-1))})
    await cp(join(previous,'.wrangler/state'),join(upgrade,'.wrangler/state'),{recursive:true})
    run(upgrade,['install','--frozen-lockfile'])
    run(upgrade,['run','deps'])
    const updated=join(dir,'upgraded.rer')
    run(upgrade,['exec','rer','export','--output',updated,'--json'])
    const after=await inspect(upgrade,false)
    assert.deepEqual(after.slice(0,before.length),before)
    assert.deepEqual(after.slice().sort(),ledger.slice().sort())
    await worker({format:'inkwell-archive',ndjson:await readFile(updated,'utf8')},200)
    run(root,['exec','rer','import','--input',updated,'--yes','--json'])
    await inspect(root,false)
  }
  assert.match(run(root,args,4),/target_not_empty|already contains/)
  await inspect(root,false)
  console.log('Verified',label,'PDF custody, ledger and occupied refusal')
} finally { await rm(dir,{recursive:true,force:true}) }
