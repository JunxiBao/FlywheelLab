import { useState } from 'react'
import { Plus, CircleDot, Trash2, ArrowRight } from 'lucide-react'
import { Field } from './Fields'
import { fmt, partI, type Lab, type Update, type Part } from './model'
export function Theory({ lab, update, go }: { lab: Lab; update: Update; go: (i: number) => void }) {
  const { parts } = lab
  const total = parts.map(partI).reduce((a, b) => a + b)
  const [active, setActive] = useState(0)
  const index = Math.min(active, parts.length - 1)
  const part = parts[index]
  function edit(p: Partial<Part>) {
    update({ parts: parts.map((x, i) => (i === index ? { ...x, ...p } : x)) })
  }
  function prop(k: 'm' | 'ro' | 'ri' | 'd') {
    return { value: part[k], onChange: (v: number) => edit({ [k]: v }) }
  }
  const ratio = part.ro ? Math.min(1, part.ri / part.ro) : 0.32
  const offset = part.ro ? Math.min(100, (part.d / part.ro) * 120) : 0
  return (
    <>
      <div className="page-title">
        <h1>理论模型</h1>
        <button
          className="primary"
          onClick={() => {
            update({
              parts: [...parts, { name: '旋转件 ' + (parts.length + 1), m: 0, ro: 0, ri: 0, d: 0 }],
            })
            setActive(parts.length)
          }}
        >
          <Plus />
          添加组件
        </button>
      </div>
      <div className="components">
        {parts.map((p, i) => (
          <button key={i} aria-pressed={i === index} onClick={() => setActive(i)}>
            <CircleDot />
            {p.name || '未命名组件'}
            <span className="mono">{fmt(partI(p), 8)}</span>
          </button>
        ))}
      </div>
      <div className="workbench theory">
        <div className="diagram panel">
          <svg viewBox="0 0 520 330" role="img" aria-label="内外半径与转轴偏距示意图">
            <defs>
              <pattern id="grid" width="18" height="18" patternUnits="userSpaceOnUse">
                <path d="M 18 0 L 0 0 0 18" stroke="#eceef0" strokeWidth=".8" fill="none" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#grid)" />
            <g transform="translate(260 165)" fill="none" stroke="#0b57d0">
              <circle
                r={(1 + ratio) * 65}
                stroke="#9dd2ff"
                strokeOpacity=".45"
                strokeWidth={Math.max(1, (1 - ratio) * 130)}
              />
              <circle r="130" stroke="#0b57d0" strokeWidth="1.5" />
              <circle r={ratio * 130} stroke="#007b83" strokeWidth="1.5" />
              <path d="M-140 0H140 M0 -140V140" stroke="#727676" strokeDasharray="5 6" opacity=".55" />
              <circle r="3.5" fill="#1f1f1f" stroke="none" />
              <path d="M0 0L91.924 -91.924H160" stroke="#0b57d0" strokeWidth="2" />
              <text x="166" y="-87" fill="#0b57d0" stroke="none" fontWeight="500">
                Rₒ
              </text>
              <path
                d={'M0 0L' + -91.924 * ratio + ' ' + -91.924 * ratio + 'H-165'}
                stroke="#007b83"
                strokeWidth="2"
              />
              <text x="-190" y={-91.924 * ratio + 4} fill="#007b83" stroke="none" fontWeight="500">
                Rᵢ
              </text>
              <g transform={'translate(' + offset + ' 0)'} stroke="#c26401">
                <circle r="8" strokeWidth="1.8" />
                <path d="M0 -16V16M-16 0H16M0 10V95H174" strokeWidth="1.6" />
                <text x="115" y="88" fill="#c26401" stroke="none" fontWeight="500">
                  旋转轴
                </text>
              </g>
            </g>
          </svg>
          <div className="formula">I = ½ M (Rₒ² + Rᵢ²) + M d²</div>
        </div>
        <div className="panel inspector" key={index}>
          <div className="bar">
            <h2>组件参数</h2>
            <button
              title="移除此组件"
              className="icon ghost"
              disabled={parts.length === 1}
              onClick={() => {
                update({ parts: parts.filter((_, i) => i !== index) })
                setActive(0)
              }}
            >
              <Trash2 />
            </button>
          </div>
          <label className="field">
            名称
            <input type="text" value={part.name} onChange={(e) => edit({ name: e.target.value })} />
          </label>
          <div className="formgrid">
            <Field label="质量 M" unit="g" {...prop('m')} />
            <Field label="轴心偏距 d" optional unit="mm" {...prop('d')} />
            <Field label="外半径 Rₒ" unit="mm" {...prop('ro')} />
            <Field label="内半径 Rᵢ" optional unit="mm" {...prop('ri')} />
          </div>
          <p className="hint">实心圆盘 Rᵢ = 0，薄环 Rᵢ = Rₒ。同轴安装时 d = 0。</p>
          {part.ri > part.ro && <div className="warning">内半径不能超过外半径。</div>}
          <div className="rule" />
          <div className="bar">
            组件惯量 <b className="mono">{fmt(partI(part), 8)} kg·m²</b>
          </div>
        </div>
      </div>
      <div className="bar theory-total">
        <div>
          <h2>整机理论转动惯量</h2>
          <p className="hint">共 {parts.length} 项 · 仅含共同绕主轴转动的组件</p>
        </div>
        <strong className="mono">
          {Number.isFinite(total) ? fmt(total, 8) + ' kg·m²' : '参数待补全'}
        </strong>
        <button onClick={() => go(3)}>
          数据分析
          <ArrowRight />
        </button>
      </div>
    </>
  )
}
