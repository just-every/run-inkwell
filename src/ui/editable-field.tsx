import { useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import type { Field } from './types'
import { colorClass, fit, nudge, plainField } from './field-layout'

/** PREP-005: what the prepare screen lets the page do with its fields. */
export type FieldEditing = {
  keyboardPosition?: [number, number]
  selected: string[]
  recipient: (signer: number) => string
  locked: (field: Field) => boolean
  hint: string
  select: (id: string, additive: boolean) => void
  change: (field: Field) => void
  remove: (id: string) => void
}

function pagePoint(target: HTMLElement, clientX: number, clientY: number) {
  // A thumbnail's button includes its border. Only the canvas represents the page.
  const canvas = target.querySelector('canvas')
  const rect = (canvas ?? target).getBoundingClientRect()
  return { page: Number(target.dataset.placePage), thumbnail: Boolean(canvas), x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height }
}

export function placementPoint(event: MouseEvent<HTMLElement>, keyboardPosition: [number, number]): [number, number] {
  if (!event.detail) return keyboardPosition
  const { x, y } = pagePoint(event.currentTarget, event.clientX, event.clientY)
  return [x, y]
}

/** The page under a point: a full page or a thumbnail, each marked with `data-place-page`. */
export function pageAt(clientX: number, clientY: number) {
  // Look through a field to its own page, never through the sticky strip to a page behind it.
  const hit = document.elementFromPoint(clientX, clientY)
  const target = hit?.closest<HTMLElement>('[data-place-page]') ?? hit?.closest('.iw-pdf-page')?.querySelector<HTMLElement>('[data-place-page]')
  if (!target) return undefined
  return pagePoint(target, clientX, clientY)
}

type Drag = {
  mode: 'move' | 'resize'; pointerId: number; rect: DOMRect; startX: number; startY: number
  start: Field; moved: boolean; additive: boolean
}

function dragged({ start, rect, mode, startX, startY }: Drag, event: PointerEvent<HTMLElement>) {
  const dx = (event.clientX - startX) / rect.width, dy = (event.clientY - startY) / rect.height
  return mode === 'move' ? fit(start, { x: start.x + dx, y: start.y + dy }) : fit(start, { width: start.width + dx, height: start.height + dy })
}

/** A placed field on the full page: drag to move it (onto another page or its thumbnail too), drag its corner to resize
 * it, click to select it (Shift, Ctrl or Command adds to the selection). Keyboard: arrows move, Shift+arrows resize,
 * Enter or Space selects (with Shift adds), Delete removes. */
export function EditableField({ field, editing, pageWidth, pageHeight }: { field: Field; editing: FieldEditing; pageWidth: number; pageHeight: number }) {
  const drag = useRef<Drag>(undefined)
  const [preview, setPreview] = useState<Field>()
  const selected = editing.selected.includes(field.id)
  function down(event: PointerEvent<HTMLElement>, mode: 'move' | 'resize') {
    const page = event.currentTarget.closest('.iw-pdf-page')
    if (event.button !== 0 || drag.current || !page) return
    event.preventDefault(); event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    const additive = event.shiftKey || event.ctrlKey || event.metaKey
    drag.current = { mode, pointerId: event.pointerId, rect: page.getBoundingClientRect(), startX: event.clientX, startY: event.clientY, start: field, moved: false, additive }
  }
  function move(event: PointerEvent<HTMLElement>) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    if (!current.moved && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < 3) return
    current.moved = true
    // Only the preview moves during a gesture. Cancellation or losing capture must leave the draft alone.
    setPreview(dragged(current, event))
  }
  function cancel(event: PointerEvent<HTMLElement>) {
    if (drag.current?.pointerId !== event.pointerId) return
    drag.current = undefined
    setPreview(undefined)
  }
  function up(event: PointerEvent<HTMLElement>) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    cancel(event)
    // Opening the inspector above the paper can move the entire sheet on a phone.
    // Resolve the drop before changing selection, even without browser scroll anchoring.
    if (!current.moved) {
      if (current.additive || !selected) editing.select(field.id, current.additive)
      return
    }
    const commit = (next: Field) => {
      if (!current.additive && !selected) editing.select(field.id, false)
      editing.change(next)
    }
    if (current.mode === 'resize') return commit(dragged(current, event))
    // Use the actual drop surface even when it is the original page's thumbnail.
    const target = pageAt(event.clientX, event.clientY)
    if (!target) return
    const { start, rect } = current
    if (!target.thumbnail && target.page === start.page) return commit(dragged(current, event))
    const grabX = (current.startX - rect.left) / rect.width - start.x, grabY = (current.startY - rect.top) / rect.height - start.y
    commit(fit(start, { page: target.page, x: target.x - grabX, y: target.y - grabY }))
  }
  function key(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); editing.select(field.id, event.shiftKey); return }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); editing.remove(field.id); return }
    const next = nudge(field, event.key, event.shiftKey)
    if (next) { event.preventDefault(); editing.change(next) }
  }
  const shown = preview ?? field
  const box = { left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${shown.width * 100}%`, height: `${shown.height * 100}%` }
  if (editing.locked(field)) return <div data-field-id={field.id} className={`iw-field iw-field-edit ${colorClass(field.signer)}`} style={box}><span>{field.signer + 1}: {field.label}</span></div>
  // Keep the entire 24px target on the sheet. A solid outline inside it marks the actual, smaller box.
  const width = shown.width * pageWidth, height = shown.height * pageHeight
  const compact = plainField(field.type) && pageWidth > 0 && (width < 24 || height < 24)
  const left = compact ? Math.max(0, 24 - (1 - shown.x) * pageWidth) : 0
  const top = compact ? Math.max(0, 24 - (1 - shown.y) * pageHeight) : 0
  return <div data-field-id={field.id} data-page={field.page} data-signer={field.signer} className={`iw-field iw-field-edit ${colorClass(field.signer)}${selected ? ' iw-field-selected' : ''}${compact ? ' iw-field-compact' : ''}`} style={{ ...box, marginLeft: -left, marginTop: -top }}
    aria-hidden="true" tabIndex={-1} aria-label={`${field.label}, ${field.type} field for ${editing.recipient(field.signer)}, page ${field.page + 1}`} aria-describedby={editing.hint}
    onPointerDown={event => down(event, 'move')} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={cancel} onKeyDown={key}>
    {compact && <span className="iw-field-bounds" style={{ left, top, width, height }} />}
    {(!compact || width >= 48) && <span>{field.signer + 1}: {field.label}</span>}
    <span className="iw-field-handle" aria-hidden="true" onPointerDown={event => down(event, 'resize')} />
  </div>
}
