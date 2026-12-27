import { localized, type SigningLanguage } from '../inkwell/signing-language'
import { displayFieldValue } from '../inkwell/business-fields'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import pdfModuleUrl from 'pdfjs-dist/build/pdf.min.mjs?url'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { Field } from './types'
import { ErrorNotice } from './feedback'
import { EditableField, placementPoint, type FieldEditing } from './editable-field'
import { PageThumbnails } from './page-thumbnails'

let pdfjsReady: Promise<typeof import('pdfjs-dist')> | undefined
export const pdfModulePreload = { rel: 'modulepreload', href: pdfModuleUrl }
/** SIGNX-001: start loading pdf.js and its worker before the document is needed (the signing page calls this while it
 * fetches the request), so the first page draws sooner on a slow phone. */
export async function preloadPdf() {
  if (!pdfjsReady) {
    const worker = new Worker(workerUrl, { type: 'module' })
    const module = import(/* @vite-ignore */ pdfModuleUrl) as Promise<typeof import('pdfjs-dist')>
    pdfjsReady = module.then(pdfjs => {
      if (pdfjs.GlobalWorkerOptions.workerPort) worker.terminate()
      else pdfjs.GlobalWorkerOptions.workerPort = worker
      return pdfjs
    }, error => {
      worker.terminate()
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
const keyboardPosition = (editing?: FieldEditing): [number, number] => editing?.keyboardPosition ?? [.38, .45]
type Props = { language?: SigningLanguage; source: string | Uint8Array; fields?: Field[]; values?: Record<string, string>; activeField?: string; onPlace?: (page: number, x: number, y: number) => void; editing?: FieldEditing; onPages?: (count: number) => void; onDocumentOpen?: (source: string | null) => void; onTextReader?: (reader: PdfTextReader | null) => void; toolbar?: ReactNode }
function Page({ language, page, index, fields, values, activeField, onPlace, editing, anchor }: { page: PDFPageProxy; index: number; anchor?: string } & Omit<Props, 'source' | 'onPages' | 'onTextReader' | 'toolbar'>) {
  const t = localized(language)
  const canvas = useRef<HTMLCanvasElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  const [rendered, setRendered] = useState(false)
  useEffect(() => { if (!container.current) return; const observer = new ResizeObserver(entries => setWidth(Math.max(100, entries[0].contentRect.width))); observer.observe(container.current); return () => observer.disconnect() }, [])
  useEffect(() => { if (!container.current) return; const observer = new IntersectionObserver(entries => setVisible(entries[0].isIntersecting), { rootMargin: '600px' }); observer.observe(container.current); return () => observer.disconnect() }, [])
  useEffect(() => {
    if (!canvas.current || !width) return
    if (!visible) { canvas.current.width = 1; canvas.current.height = 1; return }
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width })
    // SIGNX-001: drawn at the screen's pixel density (up to 3x) so text stays sharp on a phone.
    const ratio = Math.min(window.devicePixelRatio || 1, 3)
    const target = canvas.current; target.width = Math.ceil(viewport.width * ratio); target.height = Math.ceil(viewport.height * ratio)
    const task = page.render({ canvas: target, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
    // SIGNX-001: the first page drawn marks the signer's time to first page.
    task.promise.then(() => { setRendered(true); if (index === 0 && !performance.getEntriesByName('iw-first-page').length) performance.mark('iw-first-page') }, () => {})
    task.promise.catch((reason: Error) => { if (reason.name !== 'RenderingCancelledException') setError('Could not render this PDF page.') })
    return () => task.cancel()
  }, [page, index, width, visible])
  // SIGNX-001: the page holding the field the signer is on scrolls it into view, also when the page arrives after Next.
  useEffect(() => { if (activeField && fields?.some(field => field.id === activeField && field.page === index)) container.current?.querySelector(`[data-field-id="${CSS.escape(activeField)}"]`)?.scrollIntoView({ block: 'center' }) }, [activeField])
  const aspect = page.getViewport({ scale: 1 })
  // The page itself is the "Place field" button; placed fields sit beside it, above the drawing, so each can take focus.
  return <div className="iw-page-wrap" id={anchor} tabIndex={anchor ? -1 : undefined}><p className="iw-caption">{t('Page', 'Página')} {index + 1}</p><div ref={container} className="iw-pdf-page" role={onPlace ? undefined : 'group'} data-rendered={rendered || undefined} style={{ aspectRatio: `${aspect.width} / ${aspect.height}` }} aria-label={onPlace ? undefined : t(`Document page ${index + 1}`, `Página ${index + 1} del documento`)}>
    <canvas ref={canvas} />
    {onPlace && <div className="iw-page-hit iw-placeable" data-place-page={index} role="button" tabIndex={0} aria-label={`Place field on page ${index + 1}; press Enter to place at center`}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPlace(index, ...keyboardPosition(editing)) } }}
      onClick={event => onPlace(index, ...placementPoint(event, keyboardPosition(editing)))} />}
    {fields?.filter(field => field.page === index).map(field => editing ? <EditableField key={field.id} field={field} editing={editing} pageWidth={width} pageHeight={width * aspect.height / aspect.width} /> : <div key={field.id} data-field-id={field.id} className={`iw-field${field.id === activeField ? ' iw-field-active' : ''}`} style={{ left: `${field.x * 100}%`, top: `${field.y * 100}%`, width: `${field.width * 100}%`, height: `${field.height * 100}%` }}><span>{values?.[field.id] ? field.type === 'checkbox' ? values[field.id] === 'true' ? '☑' : '☐' : field.type === 'number' ? `$${values[field.id]}` : displayFieldValue(field, values[field.id]) : `${field.signer + 1}: ${field.label}`} </span></div>)}
  </div><ErrorNotice error={error && t(error, 'No se pudo mostrar esta página del PDF.')} /></div>
}
// In the read-only preview, keep the visible label or the point being read on a blank sheet.
function keepPreviewPosition(viewer: HTMLDivElement | null) {
  if (!viewer?.closest('.iw-editor-preview')) return
  let width = viewer.clientWidth, viewport = window.innerWidth, lastScroll = window.scrollY
  let anchor: { element: Element; screenY: number; pageY?: number } | undefined
  const resized = () => width !== viewer.clientWidth || viewport !== window.innerWidth
  const remember = () => {
    // Narrowing can clamp the scroll position before the resize notification.
    if (lastScroll === window.scrollY || resized()) return
    lastScroll = window.scrollY
    anchor = undefined
    if (!lastScroll) return
    const height = window.innerHeight, middle = height / 2
    let pageDistance = Infinity, labelDistance = Infinity
    for (const sheet of viewer.querySelectorAll('.iw-pdf-page')) {
      const box = sheet.getBoundingClientRect()
      if (box.top >= height) break
      if (!box.height || box.bottom <= 0) continue
      // A short sheet in the middle can show less paper than either neighbour.
      const y = Math.max(box.top, Math.min(middle, box.bottom))
      if (labelDistance === Infinity && Math.abs(y - middle) < pageDistance) {
        pageDistance = Math.abs(y - middle)
        anchor = { element: sheet, screenY: y / height, pageY: (y - box.top) / box.height }
      }
      for (const label of sheet.querySelectorAll('.iw-field')) {
        const rect = label.getBoundingClientRect()
        const centre = rect.top + rect.height / 2
        const distance = Math.abs(centre - middle)
        if (!rect.height || distance > middle || distance >= labelDistance) continue
        labelDistance = distance
        // Keep the same share of the space above and below a growing label.
        const room = height - rect.height
        anchor = { element: label, screenY: room > 0 ? rect.top / room : .5 }
      }
    }
  }
  const restore = () => {
    if (!resized()) return
    width = viewer.clientWidth
    viewport = window.innerWidth
    if (!anchor || !viewer.contains(anchor.element)) return
    const box = anchor.element.getBoundingClientRect()
    let delta
    if (anchor.pageY !== undefined) {
      delta = box.top + anchor.pageY * box.height - anchor.screenY * window.innerHeight
    } else {
      const room = window.innerHeight - box.height
      // Round inwards so the whole label fits, including its far border.
      delta = room <= 0 ? box.top - room / 2
        : Math.max(Math.ceil(box.top - room), Math.min(Math.floor(box.top), box.top - room * anchor.screenY))
    }
    window.scrollBy({ top: delta, behavior: 'instant' })
    lastScroll = window.scrollY
  }
  const observer = new ResizeObserver(restore)
  observer.observe(viewer)
  window.addEventListener('resize', restore)
  window.addEventListener('scroll', remember, { passive: true })
  return () => {
    observer.disconnect()
    window.removeEventListener('resize', restore)
    window.removeEventListener('scroll', remember)
  }
}

export function PdfViewer(props: Props) {
  const t = localized(props.language)
  const { source, onDocumentOpen, onTextReader } = props
  const destroying = useRef<Promise<void>>(Promise.resolve())
  const [pages, setPages] = useState<PDFPageProxy[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    let loadingTask: PDFDocumentLoadingTask | undefined
    setPages([]); setError('')
    void (async () => {
      // Inkwell's PDF endpoints return complete files. Start that request while the renderer initializes.
      const bytes = typeof source === 'string' ? fetch(source, { credentials: 'include', signal: controller.signal }).then(response => {
        if (!response.ok) throw new Error(`PDF request failed (${response.status})`)
        if (!controller.signal.aborted) onDocumentOpen?.(source)
        return response.arrayBuffer()
      }).then(buffer => new Uint8Array(buffer)) : source.slice()
      // A source replacement must finish releasing the shared worker before reusing its port.
      const [pdfjs, data] = await Promise.all([preloadPdf(), bytes, destroying.current])
      if (controller.signal.aborted) return
      loadingTask = pdfjs.getDocument({ data })
      const document = await loadingTask.promise
      if (controller.signal.aborted) return
      // Search the same recipient-scoped PDF being drawn, on demand, without a second document request.
      let passages: Promise<PdfPassage[]> | undefined
      onTextReader?.({ source, read: () => passages ??= readPdfPassages(document).catch(error => { passages = undefined; throw error }) })
      // SIGNX-001: each page shows as soon as it loads; Page draws only those near the screen.
      props.onPages?.(document.numPages)
      for (let index = 1; index <= document.numPages; index++) { const page = await document.getPage(index); if (controller.signal.aborted) return; setPages(current => [...current, page]) }
    })().catch(() => { if (!controller.signal.aborted) setError('Could not load this PDF. Check that it is a readable, unencrypted PDF.') })
    return () => { controller.abort(); onDocumentOpen?.(null); onTextReader?.(null); if (loadingTask) destroying.current = loadingTask.destroy().catch(() => {}) }
  }, [source, onDocumentOpen, onTextReader])
  return <div className="iw-pdf-viewer" ref={keepPreviewPosition}><ErrorNotice error={error && t(error, 'No se pudo cargar el PDF. Compruebe que sea legible y que no esté cifrado.')} />{!pages.length && !error && <p role="status">{t('Loading PDF…', 'Cargando PDF…')}</p>}{props.onPlace && pages.length > 0 && <PageThumbnails keyboardPosition={keyboardPosition(props.editing)} pages={pages} fields={props.fields ?? []} onPlace={props.onPlace}>{props.toolbar}</PageThumbnails>}{pages.map((page, index) => <Page language={props.language} key={index} page={page} index={index} anchor={onTextReader ? pdfPageAnchor(index) : undefined} fields={props.fields} values={props.values} activeField={props.activeField} onPlace={props.onPlace} editing={props.editing} />)}</div>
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
