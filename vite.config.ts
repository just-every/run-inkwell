import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { healthcareGuide } from './src/inkwell/compliance/guide-build'
import { demoSockets } from './src/modules/demo/vite.mjs'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, normalizePath, type Plugin } from 'vite'
import { legacyMigrationEvidence } from '@runeditrun/rer/portability-evidence'
import { archiveOutputGuard } from '@runeditrun/rer/archive-output'

// Only `vite dev` loads the local-only entry and the checkout's dev key; a build
// keeps src/server.ts and never sees either (rer build checks its output).
const local = (name: string) => process.env[name] ? { [name]: process.env[name] } : {}
const serve = { main: './src/server.dev.ts', vars: { ...local('RER_DEV_ORIGIN'), ...local('RER_DEV_KEY'), ...local('RER_DEV_IDENTITY'), ...local('RER_DEMO'), ...local('RER_DEMO_EXPIRES'), ...local('RER_MODELS_SERVICE'), ...local('RER_MODELS_KEY') } }

// `vite dev` serves only the folders the app is built from (and what they
// import, plus the public run site declaration its identity reads), never the rest of the checkout: not rer's private folders (the dev
// key, installer state), export archives, settings or the raw company setup content.
const server = { fs: { allow: ['src', 'public', 'node_modules', 'deploy-site.json'], deny: ['**/.rer/**', '**/.seed/**', '**/exports/**', '**/*.rer', '**/src/first-run.json'] } }

// Vite's deny list also applies to module loading in the Cloudflare dev
// environment. Read the denied file only for the Worker.
const firstRunPath = normalizePath(fileURLToPath(new URL('./src/first-run.json', import.meta.url)))
const firstRunContent: Plugin = {
  name: 'inkwell-first-run-content',
  apply: 'serve',
  applyToEnvironment: environment => environment.name === 'ssr',
  load(id) {
    if (id === firstRunPath) return readFile(firstRunPath, 'utf8')
  },
}

export default defineConfig(({ command, isPreview }) => ({ server, plugins: [firstRunContent, healthcareGuide(), demoSockets(), cloudflare({ inspectorPort: false, viteEnvironment: { name: 'ssr' }, persistState: { path: process.env.RER_STATE_DIR ?? '.wrangler/state' }, ...(command === 'serve' && !isPreview ? { config: serve } : process.env.RER_DEV_ORIGIN ? { config: { vars: local('RER_DEV_ORIGIN') } } : {}) }), tanstackStart(), react(), legacyMigrationEvidence(), archiveOutputGuard()] }))
