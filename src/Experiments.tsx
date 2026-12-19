import { useState } from 'react'
import {
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronRight,
  ClipboardList,
  Download,
  FileSpreadsheet,
  Plus,
  Printer,
  Trash2,
} from 'lucide-react'
import { Field, Metric, Modal, Parameters } from './Fields'
import {
  calc,
  fmt,
  partI,
  saveTrace,
  saveTrials,
  summarize,
  type Lab,
  type Trial,
  type Update,
} from './model'
import { Plot } from './Plot'
import './experiments.css'

type Props = {
  lab: Lab
  update: Update
  go: (tab: number) => void
}
const grams = (r: Trial) => Number((1000 * r.m).toFixed(6))
const valid = (r: Trial) => !r.excluded && !!calc(r, r.alpha)

function AddTrial({ lab, update, close }: { lab: Lab; update: Update; close: () => void }) {
  const [setup, setSetup] = useState(lab.setup)
  const [alpha, setAlpha] = useState(0)
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const f = alpha !== 0 ? calc(setup, alpha) : null
  function save() {
    if (!f) return
    const row: Trial = {
      ...setup,
      id: crypto.randomUUID(),
      date: new Date().toISOString(),
      name: name.trim() || '试次 ' + (lab.rows.length + 1),
      alpha,
      method: '录入',
      note: note.trim(),
      excluded: '',
    }
    update({ rows: [...lab.rows, row], setup })
    close()
  }
  return (
    <Modal title="录入实验" close={close}>
      <div className="xp-editor">
        <div className="formgrid">
          <label className="field">
            <span>试次名称</span>
            <div className="input">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={'试次 ' + (lab.rows.length + 1)}
              />
            </div>
          </label>
          <Field label="角加速度 α" value={alpha} onChange={setAlpha} unit="rad/s²" signed />
        </div>
        <Parameters s={setup} change={setSetup} />
        <label className="field">
          <span>备注</span>
          <textarea
            value={note}
            placeholder="释放条件、原视频名或观察记录"
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        {f ? (
          <div className="xp-preview mono">
            a = {fmt(f.a)} m/s² · T = {fmt(f.T)} N · τ = {fmt(f.tau, 7)} N·m
          </div>
        ) : (
          <div className="hint">
            {!alpha
              ? '请输入下落驱动阶段的非零角加速度。计算时取绝对值。'
              : !setup.m || !setup.r || !setup.g
                ? '悬挂质量、绕线半径与重力加速度必须为正。'
                : setup.ip > 0 && !setup.rp
                  ? '修正导向滑轮时需要填写滑轮有效半径。'
                  : '计算张力须大于零，请核对加速度和单位。'}
          </div>
        )}
        <div className="actions xp-end">
          <button onClick={close}>取消</button>
          <button className="primary" disabled={!f} onClick={save}>
            保存记录
          </button>
        </div>
      </div>
    </Modal>
  )
}

function TrialInfo({
  row,
  save,
  remove,
  close,
}: {
  row: Trial
  save: (t: Trial) => void
  remove: () => void
  close: () => void
}) {
  const [note, setNote] = useState(row.note)
  const [excluded, setExcluded] = useState(!!row.excluded)
  const [why, setWhy] = useState(row.excluded)
  const f = calc(row, row.alpha)
  return (
    <Modal title="试次详情" close={close}>
      <div className="xp-editor">
        <strong className="xp-name">{row.name}</strong>
        <div className="hint">
          {row.date.slice(0, 10)} · {row.method} · {fmt(grams(row))} g · r = {fmt(row.r * 1000)} mm · g ={' '}
          {fmt(row.g)} m/s²
        </div>
        {row.ip > 0 && (
          <div className="hint">
            Iₚ = {fmt(row.ip, 8)} kg·m² · Rₚ = {fmt(row.rp * 1000)} mm
          </div>
        )}
        <div className="metrics">
          <Metric label="角加速度 α" value={fmt(row.alpha)} unit="rad/s²" />
          <Metric label="线加速度 a" value={fmt(f?.a)} unit="m/s²" />
          <Metric label="驱动端张力 T" value={fmt(f?.T)} unit="N" />
          <Metric label="力矩 τ" value={fmt(f?.tau, 7)} unit="N·m" />
        </div>
        {row.trace && (
          <button onClick={() => saveTrace(row.name, row.trace!)}>
            <Download />
            逐帧 CSV
          </button>
        )}
        <label className="field">
          <span>实验备注</span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="记录释放条件或异常现象"
          />
        </label>
        <label className="xp-check">
          <input type="checkbox" checked={excluded} onChange={(e) => setExcluded(e.target.checked)} />
          从拟合中排除本次记录
        </label>
        {excluded && (
          <label className="field">
            <span>排除理由（必填）</span>
            <textarea
              value={why}
              onChange={(e) => setWhy(e.target.value)}
              placeholder="例如砝码撞到支架"
            />
          </label>
        )}
        <div className="bar">
          <button className="ghost xp-danger" onClick={remove}>
            <Trash2 />
            删除记录
          </button>
          <div className="actions xp-end">
            <button onClick={close}>取消</button>
            <button
              className="primary"
              disabled={excluded && !why.trim()}
              onClick={() => save({ ...row, note: note.trim(), excluded: excluded ? why.trim() : '' })}
            >
              {row.excluded && !excluded ? '恢复并保存' : '保存修改'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

export function Records({ lab, update, go }: Props) {
  const rows = lab.rows
  const { pts, done, fit } = summarize(rows)
  const [group, setGroup] = useState<number | null>(null)
  const [active, setActive] = useState<Trial | 'new' | null>(null)
  const [removing, setRemoving] = useState<Trial | null>(null)
  const groups = new Map<number, number>()
  for (const r of rows) groups.set(grams(r), (groups.get(grams(r)) ?? 0) + (valid(r) ? 1 : 0))
  const masses = Array.from(groups).sort(([a], [b]) => a - b)
  const filter = group !== null && groups.has(group) ? group : null
  const visible = filter === null ? rows : rows.filter((r) => grams(r) === filter)
  const close = () => setActive(null)
  function removeRow(id: string) {
    update({ rows: lab.rows.filter((row) => row.id !== id) })
    setRemoving(null)
    setActive(null)
  }
  return (
    <div className="xp-wrap">
      {rows.length > 0 && (
        <div className="bar xp-toolbar">
          <span className="xp-stats">
            共 <b>{rows.length}</b> 条 · <b>{pts.length}</b> 有效 · <b>{done}</b> / 5 档
          </span>
          <div className="actions">
            {fit && (
              <button onClick={() => go(3)}>
                <ChartNoAxesCombined />
                数据分析
                <ChevronRight />
              </button>
            )}
            <button onClick={() => saveTrials(rows)}>
              <FileSpreadsheet />
              导出 CSV
            </button>
            <button className="primary" onClick={() => setActive('new')}>
              <Plus />
              手动录入
            </button>
          </div>
        </div>
      )}
      <div className="panel xp-records">
        {masses.length > 1 && (
          <div className="bar xp-head">
            <div className="actions xp-filters">
              <button
                className="compact-btn"
                aria-pressed={filter === null}
                onClick={() => setGroup(null)}
              >
                全部 {rows.length}
              </button>
              {masses.map(([m, count]) => (
                <button
                  key={m}
                  className="compact-btn"
                  aria-pressed={filter === m}
                  onClick={() => setGroup(filter === m ? null : m)}
                >
                  {m} g <span className="mono">{count}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {rows.length ? (
          <div className="xp-scroll">
            <table>
              <thead>
                <tr>
                  <th>试次 / 来源</th>
                  <th>m (g)</th>
                  <th>r (mm)</th>
                  <th>α (rad/s²)</th>
                  <th>a (m/s²)</th>
                  <th>T (N)</th>
                  <th>τ (N·m)</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const f = calc(r, r.alpha)
                  return (
                    <tr key={r.id} className={valid(r) ? '' : 'xp-omitted'}>
                      <td>
                        <div className="xp-trial" title={r.name}>
                          {r.name}
                        </div>
                        <small title={r.note}>{[r.method, r.note].filter(Boolean).join(' · ')}</small>
                      </td>
                      <td>{fmt(grams(r), 6)}</td>
                      <td>{fmt(r.r * 1000)}</td>
                      <td>{fmt(r.alpha, 5)}</td>
                      <td>{fmt(f?.a, 5)}</td>
                      <td>{fmt(f?.T, 5)}</td>
                      <td>{fmt(f?.tau, 7)}</td>
                      <td>
                        <span className="xp-status" title={r.excluded}>
                          {r.excluded ? '已排除' : !f ? '参数无效' : '有效'}
                        </span>
                      </td>
                      <td>
                        <div className="actions xp-end">
                          {r.trace && (
                            <button
                              className="icon ghost"
                              title="下载逐帧 CSV"
                              aria-label={r.name + ' 逐帧 CSV'}
                              onClick={() => saveTrace(r.name, r.trace!)}
                            >
                              <Download />
                            </button>
                          )}
                          <button onClick={() => setActive(r)}>
                            {r.excluded ? '复核' : '详情'}
                            <ChevronRight />
                          </button>
                          <button
                            className="icon ghost xp-danger"
                            title="删除记录"
                            aria-label={'删除 ' + r.name}
                            onClick={() => setRemoving(r)}
                          >
                            <Trash2 />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="xp-empty">
            <ClipboardList />
            <h2>还没有实验记录</h2>
            <p className="hint">从视频保存一次测量，或手动录入已知角加速度。</p>
            <div className="actions">
              <button className="primary" onClick={() => go(0)}>
                分析视频
                <ArrowUpRight />
              </button>
              <button onClick={() => setActive('new')}>
                <Plus />
                手动录入
              </button>
            </div>
          </div>
        )}
      </div>
      {active === 'new' && (
        <AddTrial
          lab={lab}
          update={(patch) => {
            setGroup(null)
            update(patch)
          }}
          close={close}
        />
      )}
      {active && active !== 'new' && (
        <TrialInfo
          row={active}
          close={close}
          remove={() => {
            const target = active
            close()
            setRemoving(target)
          }}
          save={(t) => {
            update({ rows: lab.rows.map((row) => (row.id === t.id ? t : row)) })
            close()
          }}
        />
      )}
      {removing && (
        <Modal title="删除记录" close={() => setRemoving(null)}>
          <p className="hint">
            确定删除「<strong>{removing.name}</strong>」？删除后无法恢复。
          </p>
          <div className="actions xp-end">
            <button onClick={() => setRemoving(null)}>取消</button>
            <button className="xp-danger-solid" onClick={() => removeRow(removing.id)}>
              <Trash2 />
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

export function Analysis({ lab, go }: Props) {
  const rows = lab.rows
  const { pts, fit, done } = summarize(rows)
  const theory = lab.parts.reduce((s, p) => s + partI(p), 0)
  const comparable = theory > 0 && Number.isFinite(theory)
  const bounds = [0, pts.reduce((s, p) => Math.max(s, p.x), 0)]
  const staged = done < 5
  const warn = fit && (fit.slope <= 0 || fit.intercept < 0)
  return (
    <div className="xp-wrap xp-report">
      {fit && (
        <div className="bar xp-toolbar">
          <span className="xp-stats">
            已拟合 <b>{pts.length}</b> 条有效试次
          </span>
          <div className="actions">
            <button onClick={() => saveTrials(rows)}>
              <FileSpreadsheet />
              导出 CSV
            </button>
            <button className="primary" onClick={() => window.print()}>
              <Printer />
              打印摘要
            </button>
          </div>
        </div>
      )}
      <div className="xp-print-only">
        Flywheel Lab · 整机转动惯量实验 · {new Date().toLocaleDateString('zh-CN')}
      </div>
      {!fit ? (
        <div className="panel xp-empty">
          <ChartNoAxesCombined />
          <h2>等待更多有效数据</h2>
          <p className="hint">
            估计斜率、截距与标准误至少需要 3 次有效实验，覆盖 2 种质量，且角加速度有差异。
          </p>
          <div className="actions">
            <button className="primary" onClick={() => go(0)}>
              分析视频
              <ArrowUpRight />
            </button>
            <button onClick={() => go(2)}>
              查看记录
              <ChevronRight />
            </button>
          </div>
        </div>
      ) : (
        <>
          {staged && <div className="xp-warn">初步拟合 · 尚未达到 5 种质量各重复 3 次的要求。</div>}
          {warn && (
            <div className="xp-warn">
              拟合得到{fit.slope <= 0 ? '非正惯量' : '负阻力矩'}
              ，请复核驱动区间、半径、时间倍率和恒定摩擦假设。
            </div>
          )}
          <div className="metrics">
            <Metric label="整机实验惯量 I" value={fmt(fit.slope, 8)} unit="kg·m²" />
            <Metric label="阻力矩 τf" value={fmt(fit.intercept, 8)} unit="N·m" />
            <Metric label="决定系数 R²" value={fmt(fit.r2, 6)} />
            <Metric
              label="百分比误差"
              value={comparable ? fmt((100 * Math.abs(fit.slope - theory)) / theory, 4) : '—'}
              unit="%"
            />
          </div>
          <div className="xp-plots">
            <div className="panel xp-plot">
              <Plot
                title="力矩与角加速度"
                xLabel="|α| (rad/s²)"
                yLabel="τ (N·m)"
                series={[
                  {
                    kind: 'line',
                    name: '线性拟合',
                    color: '#0b57d0',
                    data: bounds.map((x) => ({ x, y: fit.slope * x + fit.intercept })),
                  },
                  { kind: 'dots', name: '有效试次', color: '#007b83', data: pts },
                ]}
              />
            </div>
            <div className="panel xp-plot">
              <Plot
                title="力矩残差"
                xLabel="|α| (rad/s²)"
                yLabel="Δτ (N·m)"
                series={[
                  {
                    kind: 'line',
                    name: '零线',
                    color: '#9aa0a6',
                    data: bounds.map((x) => ({ x, y: 0 })),
                  },
                  {
                    kind: 'dots',
                    name: '实测 − 拟合',
                    color: '#c26401',
                    data: pts.map((p, i) => ({ x: p.x, y: fit.residuals[i] })),
                  },
                ]}
              />
            </div>
          </div>
          <div className="panel xp-summary">
            <div>
              <h2>最小二乘拟合</h2>
              <p className="mono xp-equation">
                τ = {fmt(fit.slope, 8)} |α| {fit.intercept < 0 ? '−' : '+'}{' '}
                {fmt(Math.abs(fit.intercept), 8)}
              </p>
              <div className="hint">
                斜率标准误 {fmt(fit.seSlope, 8)} kg·m² · 截距标准误 {fmt(fit.seIntercept, 8)} N·m
              </div>
            </div>
            <div>
              <div className="bar">
                <h2>整机理论值对照</h2>
                <button className="ghost" onClick={() => go(1)}>
                  理论模型
                  <ArrowUpRight />
                </button>
              </div>
              {comparable ? (
                <>
                  <div className="xp-compare">
                    {(
                      [
                        ['理论', theory],
                        ['实验', fit.slope],
                      ] as const
                    ).map(([title, value]) => (
                      <div key={title}>
                        <span>{title}</span>
                        <div>
                          <i
                            style={{
                              width: (Math.max(0, value) / Math.max(theory, fit.slope)) * 100 + '%',
                            }}
                          />
                        </div>
                        <span className="mono">{fmt(value, 8)} kg·m²</span>
                      </div>
                    ))}
                  </div>
                  <div className="hint">
                    绝对差 {fmt(Math.abs(fit.slope - theory), 8)} kg·m² · 理论值取当前模型合计
                  </div>
                </>
              ) : (
                <p className="hint">补全飞轮与全部同轴旋转件的质量和尺寸后，可比较理论值与实验值。</p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
