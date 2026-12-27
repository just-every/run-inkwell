import { context } from 'esbuild'
import { PDFDocument } from 'pdf-lib'

// Mount the read-only editor on blank cards in a fresh browser context. esbuild
// serves the component and PDF worker from memory alongside the real styles.
export async function previewOutlines(browser, viewport) {
  const cards = await PDFDocument.create()
  cards.addPage([612, 816])
  cards.addPage([612, 432])
  const pdf = await cards.saveAsBase64()
  const fixture = await context({
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { FieldEditor } from './src/ui/field-editor'
      const fields = [
        { type: 'text', page: 0, label: 'Sun prints', x: 0, y: 0, width: .4, height: .08 },
        { type: 'checkbox', page: 0, label: 'Show', x: .97, y: .98, width: .03, height: .02 },
        { type: 'text', page: 1, label: 'Sun prints', x: 0, y: .98, width: .4, height: .02 },
        { type: 'checkbox', page: 1, label: 'Display'.repeat(50), x: .97, y: 0, width: .03, height: .02 },
        { type: 'checkbox', page: 1, label: 'Show', x: 0, y: 0, width: .1, height: .12 },
      ].map((field, id) => Object.freeze({ ...field, id: String(id), signer: 0 }))
      const pdf = Uint8Array.from(atob('${pdf}'), ch => ch.charCodeAt(0))
      createRoot(document.querySelector('main')).render(<FieldEditor pdf={pdf} fields={Object.freeze(fields)} readOnly />)
    ` },
    bundle: true, jsx: 'automatic', format: 'esm', loader: { '.mjs': 'file' }, write: false, outdir: 'public',
  })
  let page
  try {
    const { port } = await fixture.serve({ host: '127.0.0.1', port: 0, servedir: 'public' })
    page = await browser.newPage({ viewport })
    await page.goto(`http://127.0.0.1:${port}/`)
    // At 390px the viewer's border and padding leave a 342px sheet.
    await page.setContent(`<!doctype html><link rel="stylesheet" href="/fonts/fonts.css"><link rel="stylesheet" href="/rer-theme.css">
      <link rel="stylesheet" href="/app/controls.css"><link rel="stylesheet" href="/app/editor.css">
      <main class="iw-app" style="margin:0 13px"></main><script type="module" src="/stdin.js"></script>`)
    await page.locator('.iw-pdf-page[data-rendered]').nth(1).waitFor()
    await page.evaluate(() => document.fonts.ready)
    return await page.locator('.iw-pdf-page').evaluateAll(sheets => sheets.map(sheet => {
      const { x, y, width, height } = sheet.getBoundingClientRect()
      return [...sheet.querySelectorAll('[data-field-id]')].map(field => {
        const box = field.getBoundingClientRect()
        return [(box.left - x) / width, (box.top - y) / height, (box.right - x) / width, (box.bottom - y) / height]
      })
    }))
  } finally {
    await Promise.all([page?.close(), fixture.dispose()])
  }
}
