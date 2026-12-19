import { useState, type ReactNode, useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import type { Setup } from './model'
const scales: Record<string, number> = { kg: 1, g: 0.001, mm: 0.001, cm: 0.01, m: 1 }
export function Field({
  label,
  value,
  onChange,
  unit,
  optional = false,
  signed = false,
}: {
  label: string
  value: number
  onChange: (v: number) => void
  unit: string
  optional?: boolean
  signed?: boolean
}) {
  const [u, setU] = useState(unit)
  const opts = u === 'kg' || u === 'g' ? ['g', 'kg'] : u in scales ? ['mm', 'cm', 'm'] : [u]
  const scale = scales[u] ?? 1
  const el = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (el.current && Number(el.current.value) !== +(value / scale).toPrecision(12))
      el.current.value = value ? String(+(value / scale).toPrecision(12)) : ''
  }, [value, scale])
  return (
    <div className="field">
      <span>{label}</span>
      <div className="input">
        <input
          aria-label={label}
          placeholder={optional ? '0' : '请输入'}
          ref={el}
          type="number"
          min={signed ? undefined : 0}
          step="any"
          defaultValue={value ? +(value / scale).toPrecision(12) : ''}
          onChange={(e) => {
            let num = e.target.valueAsNumber
            if (num < 0 && !signed) {
              e.target.value = ''
              num = 0
            }
            onChange(Number.isFinite(num * scale) ? num * scale : 0)
          }}
        />
        {opts.length > 1 ? (
          <select aria-label={label + '单位'} value={u} onChange={(e) => setU(e.target.value)}>
            {opts.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        ) : (
          <small>{u}</small>
        )}
      </div>
    </div>
  )
}
export function Parameters({ s, change }: { s: Setup; change: (s: Setup) => void }) {
  const prop = (k: keyof Setup) => ({ value: s[k], onChange: (v: number) => change({ ...s, [k]: v }) })
  return (
    <>
      <div className="formgrid">
        <Field label="悬挂质量 m" unit="g" {...prop('m')} />
        <Field label="绕线半径 r" unit="mm" {...prop('r')} />
      </div>
      <details open={s.ip > 0 || undefined}>
        <summary>
          重力与导向滑轮<span className="mono">{s.g} m/s²</span>
        </summary>
        <Field label="重力加速度 g" unit="m/s²" {...prop('g')} />
        <Field label="导向滑轮惯量 Iₚ" unit="kg·m²" optional {...prop('ip')} />
        <Field label="滑轮有效半径 Rₚ" unit="mm" optional={!s.ip} {...prop('rp')} />
        <p className="hint">忽略导向滑轮时 Iₚ 留空。修正时驱动端张力 T = m(g − a) − Iₚ a / Rₚ²。</p>
      </details>
    </>
  )
}
export function Modal({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <section>
        <div className="bar">
          <h2>{title}</h2>
          <button className="icon" title="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </dialog>
  )
}
export function Metric({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <div>
        {value} <small>{unit}</small>
      </div>
    </div>
  )
}
