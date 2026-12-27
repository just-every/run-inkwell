import { FieldChoicesEditor } from './field-choices-editor'
import { FieldValidationEditor } from './field-validation-editor'
import { choiceField, fieldTypes, generatedField } from '../inkwell/business-fields'
import type { Field } from './types'
import type { Alignment } from './field-layout'
import { fit, onPage, plainField } from './field-layout'
import { FieldPercent } from './field-percent'
import { FieldRulesEditor } from './field-rules-editor'
import { FieldPrefillEditor } from './field-prefill-editor'
import type { EditorRecipient } from './field-editor'

type Actions = { duplicate: () => void; everyPage: () => void; align: (to: Alignment) => void; reassign: (to: number) => void; change: (field: Field) => void; remove: () => void; clear: () => void }
const alignments: [Alignment, string][] = [['left', 'Align left edges'], ['center', 'Align centers'], ['right', 'Align right edges'], ['top', 'Align top edges'], ['middle', 'Align middles'], ['bottom', 'Align bottom edges']]
const percent = (value: number) => Math.round(value * 1000) / 10

/** PREP-005: the selected fields' properties and actions, each a plain control so the keyboard reaches every one: move
 * them to another recipient, duplicate them, copy them to every page, align two or more, remove them; one selected field
 * also takes its label, type, page, place and size. */
export function FieldInspector({ selection, recipients, who, pages, fields, actions, freeForm = false }: { freeForm?: boolean; selection: Field[]; recipients: EditorRecipient[]; who: string; pages: number; fields: Field[]; actions: Actions }) {
  const [only] = selection.length === 1 ? selection : []
  const signers = new Set(selection.map(field => field.signer))
  const change = (field: Field) => {
    if (field.type !== 'number') { const { calculation: _calculation, ...plain } = field; field = plain }
    if (generatedField(field) || field.calculation) { const { prefill: _prefill, readOnly: _readOnly, ...plain } = field; field = plain }
    if (!choiceField(field)) { const { options: _options, minimum: _minimum, maximum: _maximum, ...plain } = field; field = plain }
    else if (!field.options) field = { ...field, options: ['Option 1', 'Option 2'] }
    if (field.type !== 'checkbox_group') { const { minimum: _minimum, maximum: _maximum, ...plain } = field; field = plain }
    if (generatedField(field) || choiceField(field) || field.type === 'checkbox') { const { pattern: _pattern, masked: _masked, ...plain } = field; field = plain }
    if (['number', 'date', 'email', 'stamp'].includes(field.type)) { const { pattern: _pattern, ...plain } = field; field = plain }
    actions.change(field)
  }
  const layoutFirst = only && !freeForm && plainField(only.type)
  const details = only && !freeForm && <>
    <FieldChoicesEditor field={only} change={change} />
    <FieldPrefillEditor field={only} change={change} />
    <FieldValidationEditor field={only} change={change} />
    <FieldRulesEditor field={only} fields={fields} change={change} />
  </>
  const number = (key: 'x' | 'y' | 'width' | 'height', name: string) => {
    if (!only) return null
    const update = (value: number) => actions.change(fit(only, { [key]: value }))
    if (layoutFirst) return <FieldPercent key={`${only.id}-${key}`} selected name={name} value={only[key]}
      min={key === 'width' ? 3 : key === 'height' ? 2 : 0} max={100} change={update} />
    return <label>{name} (%)<input aria-label={`${name} (%) of the selected field`} type="number" min={0} max={100} step={.5} value={percent(only[key])} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value)) update(value / 100) }} /></label>
  }
  return <section className="iw-inspector iw-stack" aria-label="Selected fields">
    <h4 role="status">{selection.length === 1 ? '1 field selected' : `${selection.length} fields selected`}</h4>
    {!freeForm && <label>Move selected fields to {who.toLowerCase()}<select value={signers.size === 1 ? String([...signers][0]) : ''} onChange={event => { if (event.target.value !== '') actions.reassign(Number(event.target.value)) }}>{signers.size > 1 && <option value="">Several</option>}{recipients.map((recipient, index) => recipient.locked ? null : <option key={index} value={index}>{index + 1}. {recipient.name || who}</option>)}</select></label>}
    {only && <>
      <label>Label<input aria-label="Label of the selected field" maxLength={80} value={only.label} onChange={event => actions.change({ ...only, label: event.target.value })} /></label>
      <div className="iw-two"><label>Type<select aria-label="Type of the selected field" value={only.type} onChange={event => change({ ...only, type: event.target.value as Field['type'] })}>{fieldTypes.filter(([type]) => !freeForm || ['signature', 'initials', 'date_signed', 'full_name', 'text'].includes(type)).map(([type, name]) => <option key={type} value={type}>{name}</option>)}</select></label>
        <label>Page<select aria-label="Page of the selected field" value={only.page} onChange={event => actions.change(onPage(only, Number(event.target.value)))}>{Array.from({ length: Math.max(pages, only.page + 1) }, (_, page) => <option key={page} value={page}>{page + 1}</option>)}</select></label></div>
      {!layoutFirst && details}
      <div className="iw-two">{number('x', 'Left')}{number('y', 'Top')}</div>
      <div className="iw-two">{number('width', 'Width')}{number('height', 'Height')}</div>
    </>}
    <div className="iw-inspector-actions">
      <button type="button" onClick={actions.duplicate}>Duplicate</button>
      <button type="button" disabled={pages < 2} onClick={actions.everyPage}>Duplicate to every page</button>
      {selection.length > 1 && alignments.map(([to, name]) => <button key={to} type="button" onClick={() => actions.align(to)}>{name}</button>)}
      <button type="button" onClick={actions.remove}>Remove selected</button>
      <button type="button" onClick={actions.clear}>Clear selection</button>
    </div>
    {layoutFirst && details}
  </section>
}
