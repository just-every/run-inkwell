import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { dispatcher, pinnedPackage } from '../../node_modules/@runeditrun/rer/global/checkout.mjs'

const root = process.argv[2] || process.cwd()
const version = process.argv[2] ? '0.2.163' : '0.2.245'
const pkg = realpathSync(join(root,'node_modules/@runeditrun/rer'))
const pin = pinnedPackage(root)
assert.deepEqual(pin, {declared:version, installed:version, ready:true})
const child = dispatcher(root)
assert.equal(child.entry,join(pkg,'bin/rer.mjs'))
const lock = readFileSync(join(root,'pnpm-lock.yaml'),'utf8')
assert.ok(lock.includes("'@runeditrun/rer':\n        specifier: "+version+"\n        version: "+version))
console.log('Installed child',version,child.mode,child.entry)
if (!process.argv[2]) {
  const integrity = 'sha512-ck55g/b0WVmWW7YaqO1n2sGiPzygVlymvU/EvsbEhDdEcS4hQZYAFDNLSKGd8IRhcyA7ppIijLBCrKNGmMMfZg=='
  assert.ok(lock.includes("'@runeditrun/rer@"+version+"':\n    resolution: {integrity: "+integrity+"}"))
  const files = {
  "bin/rer.mjs": "a6bb8e39cca7e0f5d967cdd1cceaa2b730855028c5e6db0a7cd1dcf0cf5a3df8",
  "cli/main.mjs": "72e01f4ba13ab862b08aecce446b5c6eb3a586fd0cc1bd178ef43611c868eb0f",
  "cli/native-owner-entry.mjs": "194242ef34f09950f135ab70ef8c3118c5d3ab87d70b7eff790b30a0f2744022",
  "cli/owner-entry-probe.mjs": "d01f138839108048fb13ea7e57a25e9d1c06e4a08879b30c0b6185e12be799fd",
  "modules/operator-auth/dev-gate-script.mjs": "9bc63203567a420e3d3754cfc043aa0f9d7976e6acbb52ef27084980a7ddf247",
  "modules/portability/bridge.mjs": "568b0ddc3ed32bcc90e752846a01a29272ac8c92eb44414f41a70e90d1b02a46"
}
  for (const [file,digest] of Object.entries(files)) {
    assert.equal(createHash('sha256').update(readFileSync(join(pkg,file))).digest('hex'),digest)
  }
  console.log('Installed child matches published dispatcher, native gate, probe and portability bytes and frozen lock')
}
