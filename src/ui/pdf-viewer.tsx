import { localized, type SigningLanguage } from '../inkwell/signing-language'
import { displayFieldValue } from '../inkwell/business-fields'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import pdfModuleUrl from 'pdfjs-dist/build/pdf.min.mjs?url'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { Field } from './types'
import { ErrorNotice } from './feedback'
import { EditableField, type FieldEditing } from './editable-field'
import { PageThumbnails } from './page-thumbnails'

let pdfjsReady: Promise<typeof import('pdfjs-dist')> | undefined
export const pdfModulePreload = { rel: 'modulepreload', href: pdfModuleUrl }
declare global {
  interface Window { inkwellPdfWorker?: Worker }
}

// The signing document starts the worker while the route's JavaScript loads.
export const startPdfWorkerEarly = `try { window.inkwellPdfWorker ??= new Worker(${JSON.stringify(workerUrl)}, { type: 'module' }); } catch {}`
/** SIGNX-001: start loading pdf.js and its worker before the document is needed (the signing page calls this while it
 * fetches the request), so the first page draws sooner on a slow phone. */
export async function preloadPdf() {
  if (!pdfjsReady) {
    const worker = window.inkwellPdfWorker ??= new Worker(workerUrl, { type: 'module' })
    const module = import(/* @vite-ignore */ pdfModuleUrl) as Promise<typeof import('pdfjs-dist')>
    pdfjsReady = module.then(pdfjs => {
      if (pdfjs.GlobalWorkerOptions.workerPort) worker.terminate()
      else pdfjs.GlobalWorkerOptions.workerPort = worker
      return pdfjs
    }, error => {
      worker.terminate()
      delete window.inkwellPdfWorker
      pdfjsReady = undefined
      throw error
    })
  }
  return pdfjsReady
}
// PREP-005: with `editing` the prepare screen's fields can be selected, moved, resized and removed on the page, and
// `onPlace` adds page thumbnails that place a field where they are clicked.
export type PdfPassage = { page: number; text: string; heading?: string }
export type PdfTextReader = { source: string | Uint8Array; read: () => Promise<PdfPassage[]> }
export const pdfPageAnchor = (page: number) => `iw-document-page-${page + 1}`
type Props = { language?: SigningLanguage; source: string | Uint8Array; fields?: Field[]; values?: Record<string, string>; activeField?: string; onPlace?: (page: number, x: number, y: number) => void; editing?: FieldEditing; onPages?: (count: number) => void; onTextReader?: (reader: PdfTextReader | null) => void; toolbar?: ReactNode }
function Page({ language, page, index, fields, values, activeField, onPlace, editing, anchor, enabled, onFirstDraw }: { page: PDFPageProxy; index: number; anchor?: string; enabled: boolean; onFirstDraw?: (ready: boolean) => void } & Omit<Props, 'source' | 'onPages' | 'onTextReader' | 'toolbar'>) {
  const t = localized(language)
  const canvas = useRef<HTMLCanvasElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  const [rendered, setRendered] = useState(false)
  const shouldDraw = enabled && (index === 0 || visible)
  useEffect(() => { if (!container.current) return; const observer = new ResizeObserver(entries => setWidth(Math.max(100, entries[0].contentRect.width))); observer.observe(container.current); return () => observer.disconnect() }, [])
  useEffect(() => { if (!container.current) return; const observer = new IntersectionObserver(entries => setVisible(entries[0].isIntersecting), { rootMargin: '600px' }); observer.observe(container.current); return () => observer.disconnect() }, [])
  useEffect(() => {
    if (!canvas.current || !width) return
    if (!shouldDraw) { canvas.current.width = 1; canvas.current.height = 1; return }
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width })
    // SIGNX-001: drawn at the screen's pixel density (up to 3x) so text stays sharp on a phone.
    const ratio = Math.min(window.devicePixelRatio || 1, 3)
    const target = canvas.current; target.width = Math.ceil(viewport.width * ratio); target.height = Math.ceil(viewport.height * ratio)
    const task = page.render({ canvas: target, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
    // SIGNX-001: the first page drawn marks the signer's time to first page.
    task.promise.then(() => {
      setRendered(true)
      if (!performance.getEntriesByName('iw-first-page').length) performance.mark('iw-first-page')
      onFirstDraw?.(true)
    }, (reason: Error) => {
      if (reason.name === 'RenderingCancelledException') return
      setError('Could not render this PDF page.')
      onFirstDraw?.(true)
    })
    return () => task.cancel()
  }, [page, width, shouldDraw, onFirstDraw])
  // SIGNX-001: the page holding the field the signer is on scrolls it into view, also when the page arrives after Next.
  useEffect(() => { if (activeField && fields?.some(field => field.id === activeField && field.page === index)) container.current?.querySelector(`[data-field-id="${CSS.escape(activeField)}"]`)?.scrollIntoView({ block: 'center' }) }, [activeField])
  const aspect = page.getViewport({ scale: 1 })
  // The page itself is the "Place field" button; placed fields sit beside it, above the drawing, so each can take focus.
  return <div className="iw-page-wrap" id={anchor} tabIndex={anchor ? -1 : undefined}><p className="iw-caption">{t('Page', 'Página')} {index + 1}</p><div ref={container} className="iw-pdf-page" role={onPlace ? undefined : 'group'} data-rendered={rendered || undefined} style={{ aspectRatio: `${aspect.width} / ${aspect.height}` }} aria-label={onPlace ? undefined : t(`Document page ${index + 1}`, `Página ${index + 1} del documento`)}>
    <canvas ref={canvas} />
    {onPlace && <div className="iw-page-hit iw-placeable" data-place-page={index} role="button" tabIndex={0} aria-label={`Place field on page ${index + 1}; press Enter to place at center`} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPlace(index, .38, .45) } }} onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); onPlace(index, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height) }} />}
    {fields?.filter(field => field.page === index).map(field => editing ? <EditableField key={field.id} field={field} editing={editing} /> : <div key={field.id} data-field-id={field.id} className={`iw-field${field.id === activeField ? ' iw-field-active' : ''}`} style={{ left: `${field.x * 100}%`, top: `${field.y * 100}%`, width: `${field.width * 100}%`, height: `${field.height * 100}%` }}><span>{values?.[field.id] ? field.type === 'checkbox' ? values[field.id] === 'true' ? '☑' : '☐' : field.type === 'number' ? `$${values[field.id]}` : displayFieldValue(field, values[field.id]) : `${field.signer + 1}: ${field.label}`} </span></div>)}
  </div><ErrorNotice error={error && t(error, 'No se pudo mostrar esta página del PDF.')} /></div>
}
export function PdfViewer(props: Props) {
  const t = localized(props.language)
  const { source, onTextReader } = props
  const destroying = useRef<Promise<void>>(Promise.resolve())
  const [pages, setPages] = useState<PDFPageProxy[]>([])
  const [firstDraw, setFirstDraw] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let disposed = false; let loadingTask: PDFDocumentLoadingTask | undefined
    setPages([]); setError(''); setFirstDraw(false)
    void (async () => {
      // A source replacement must finish releasing the shared worker before reusing its port.
      await destroying.current
      const pdfjs = await preloadPdf()
      if (disposed) return
      loadingTask = pdfjs.getDocument(typeof source === 'string' ? { url: source, withCredentials: true } : { data: source.slice() })
      const document = await loadingTask.promise
      if (disposed) return
      // Search the same recipient-scoped PDF being drawn, on demand, without a second document request.
      let passages: Promise<PdfPassage[]> | undefined
      onTextReader?.({ source, read: () => passages ??= readPdfPassages(document).catch(error => { passages = undefined; throw error }) })
      // SIGNX-001: each page shows as soon as it loads; Page draws only those near the screen.
      props.onPages?.(document.numPages)
      for (let index = 1; index <= document.numPages; index++) { const page = await document.getPage(index); if (disposed) return; setPages(current => [...current, page]) }
    })().catch(() => { if (!disposed) setError('Could not load this PDF. Check that it is a readable, unencrypted PDF.') })
    return () => { disposed = true; onTextReader?.(null); if (loadingTask) destroying.current = loadingTask.destroy().catch(() => {}) }
  }, [source, onTextReader])
  // Finish page one before other nearby pages can compete for the renderer.
  return <div className="iw-pdf-viewer"><ErrorNotice error={error && t(error, 'No se pudo cargar el PDF. Compruebe que sea legible y que no esté cifrado.')} />{!pages.length && !error && <p role="status">{t('Loading PDF…', 'Cargando PDF…')}</p>}{props.onPlace && pages.length > 0 && <PageThumbnails pages={pages} fields={props.fields ?? []} onPlace={props.onPlace}>{props.toolbar}</PageThumbnails>}{pages.map((page, index) => <Page language={props.language} key={index} page={page} index={index} enabled={index === 0 || firstDraw} onFirstDraw={index === 0 ? setFirstDraw : undefined} anchor={onTextReader ? pdfPageAnchor(index) : undefined} fields={props.fields} values={props.values} activeField={props.activeField} onPlace={props.onPlace} editing={props.editing} />)}</div>
}

const sectionHeading = /^(?:\d+(?:\.\d+)*[.)]?\s+)?\p{Lu}[\p{L}\p{M}-]*(?:\s+[\p{L}\p{M}-]+){0,3}[.:]?$/u

async function readPdfPassages(document: PDFDocumentProxy): Promise<PdfPassage[]> {
  const passages: PdfPassage[] = []
  const sentences = new Intl.Segmenter(['en', 'es'], { granularity: 'sentence' })
  for (let page = 0; page < document.numPages; page++) {
    const { items } = await (await document.getPage(page + 1)).getTextContent()
    const lines = items.flatMap(item => 'str' in item ? [item.str + (item.hasEOL ? '\n' : ' ')] : []).join('').split('\n')
    let heading: string | undefined
    let paragraph: string[] = []
    const flushParagraph = () => {
      for (const { segment } of sentences.segment(paragraph.join(' '))) {
        // Keep quotes readable, including PDFs whose text has very little punctuation.
        for (const excerpt of segment.match(/\S+(?:\s+\S+){0,69}/g) ?? []) {
          passages.push({ page, text: excerpt, heading })
        }
      }
      paragraph = []
    }
    for (const raw of lines) {
      const line = raw.replace(/\s+/g, ' ').trim()
      if (sectionHeading.test(line)) {
        flushParagraph()
        heading = line
        passages.push({ page, text: line })
      } else if (line) {
        paragraph.push(line)
      }
    }
    flushParagraph()
  }
  return passages
}
