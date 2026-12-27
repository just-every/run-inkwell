import { useState } from 'react'

/** A hundredth of a percent is one unit of saved page geometry. Keep incomplete input local so
 * clearing the control or typing the first digit of a width doesn't move the field. */
export function FieldPercent({ name, value, min, max, selected, change }: {
  name: string; value: number; min: number; max: number; selected?: boolean; change: (fraction: number) => void
}) {
  const [entry, setEntry] = useState<string>()
  const displayed = Math.round(value * 10_000) / 100
  function apply(percent: number) {
    if (Number.isFinite(percent) && percent !== displayed) change(Math.round(Math.min(max, Math.max(min, percent)) * 100) / 10_000)
  }
  function finish(input: HTMLInputElement) {
    if (entry !== undefined && !input.validity.valid) apply(input.valueAsNumber)
    setEntry(undefined)
  }
  return <label>{name} (%)<input type="number" aria-label={selected ? `${name} (%) of the selected field` : undefined}
    min={Math.min(min, displayed)} max={max} step={.01} value={entry ?? displayed}
    onChange={({ currentTarget }) => {
      setEntry(currentTarget.value)
      if (currentTarget.validity.valid) apply(currentTarget.valueAsNumber)
    }}
    onBlur={event => finish(event.currentTarget)}
    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); finish(event.currentTarget) } }} /></label>
}
