import { readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

export async function apiTestFiles() {
 return (await readdir(new URL('.', import.meta.url)))
  .filter(file => file.endsWith('.test.mjs')).sort()
  .map(file => fileURLToPath(new URL(file, import.meta.url)))
}

if (process.argv[1] === import.meta.filename) {
 // CI owns disjoint file partitions. A local run executes the complete suite.
 const selector = process.env.INKWELL_JOURNEY_SHARD
 if (selector && !/^[1234]\/4$/.test(selector)) throw new Error('Choose one of the four verification shards.')
 const files = await apiTestFiles()
 console.log(`API tests ${selector ?? 'all'}`)
 const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...(selector ? ['--test-shard=' + selector] : []), ...process.argv.slice(2), ...files], { stdio: 'inherit', env: process.env })
 if (result.error) throw result.error
 if (result.signal) throw new Error(`API tests ended with signal ${result.signal}`)
 process.exitCode = result.status ?? 1
}
