import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import { get, set } from 'idb-keyval'
import {
  ChartNoAxesCombined,
  Database,
  FileDown,
  FileUp,
  Files,
  ScanLine,
  TableProperties,
  CircleDashed,
  HardDrive,
  ShieldCheck,
} from 'lucide-react'
import '@fontsource-variable/inter/wght.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import './style.css'
import { schema, defaults, saveFile, type Lab } from './model'
import { Tracker } from './Tracker'
import { Theory } from './Theory'
import { Records, Analysis } from './Experiments'
import { Modal } from './Fields'
const key = 'flywheel-lab-v1'
function App() {
  const [tab, go] = useState(0),
    [sim, setSim] = useState(false)
  const [lab, setLab] = useState<Lab>(defaults)
  const [loaded, setLoaded] = useState(false)
  const [storage, status] = useState('读取中')
  const [modal, show] = useState(false),
    [issue, setIssue] = useState('')
  const [pending, setPending] = useState<Lab | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const dirty = useRef(0)
  useEffect(() => {
    get(key)
      .then((data) => {
        if (data) setLab(schema.parse(data))
        status('本地存储')
      })
      .catch(() => status('读取失败'))
      .finally(() => setLoaded(true))
  }, [])
  useEffect(() => {
    if (!loaded || !dirty.current) return
    const version = dirty.current
    status('保存中')
    void set(key, lab)
      .then(() => {
        if (version === dirty.current) status('已保存')
      })
      .catch(() => status('保存失败'))
  }, [loaded, lab])
  function update(patch: Partial<Lab>) {
    dirty.current++
    setLab((prev) => ({ ...prev, ...patch }))
  }
  const props = { lab, update, sim, setSim, go }
  function close() {
    show(false)
    setPending(null)
    setIssue('')
  }
  async function read(f: File) {
    setIssue('')
    setPending(null)
    try {
      const data = schema.parse(JSON.parse(await f.text()))
      if (
        new Set(data.rows.map((r) => r.id)).size !== data.rows.length ||
        data.rows.some((r) => r.method === '模拟')
      )
        throw Error()
      setPending(data)
    } catch {
      setIssue('无法读取备份，请选择 Flywheel Lab 导出的 JSON。')
    }
  }
  return (
    <>
      <header>
        <div className="shell top">
          <div className="brand">
            <img src="/mark.svg" alt="" />
            Flywheel Lab
          </div>
          <nav>
            {[ScanLine, CircleDashed, TableProperties, ChartNoAxesCombined].map((Icon, i) => (
              <button key={i} onClick={() => go(i)} aria-current={i === tab ? 'page' : undefined}>
                <Icon />
                {['视频分析', '理论模型', '实验记录', '数据分析'][i]}
              </button>
            ))}
          </nav>
          <div className="actions tools">
            <span className="storage">
              <HardDrive />
              {storage}
            </span>
            <button disabled={!loaded} onClick={() => show(true)}>
              <Database />
              数据管理
            </button>
          </div>
        </div>
      </header>
      <main className="shell">
        {loaded ? (
          <>
            {storage.includes('失败') && (
              <div className="warning">本地存储异常，关闭前请导出 JSON 备份。</div>
            )}
            <Tracker
              lab={lab}
              update={update}
              active={tab === 0}
              records={(sim) => {
                setSim(sim)
                go(2)
              }}
            />
            {tab === 1 && <Theory {...props} />}
            {tab === 2 && <Records {...props} />}
            {tab === 3 && <Analysis {...props} />}
          </>
        ) : (
          <p>读取本地记录中…</p>
        )}
      </main>
      <footer className="shell bar">
        <span>
          <ShieldCheck />
          视频仅在本机处理
        </span>
        <span>AP Physics C · Mechanics</span>
      </footer>
      {modal && (
        <Modal title="数据管理" close={close}>
          <h3>
            <Files /> {lab.rows.length} 条正式实验 · {lab.parts.length} 个组件
          </h3>
          <p className="hint">备份包含模型、参数、记录和已保存的逐帧坐标。原视频请单独保管。</p>
          <button
            className="block primary"
            onClick={() =>
              saveFile(
                'Flywheel-Lab-' + new Date().toISOString().slice(0, 10) + '.json',
                JSON.stringify(lab),
                'application/json',
              )
            }
          >
            <FileDown />
            导出 JSON 备份
          </button>
          <button className="block" onClick={() => input.current?.click()}>
            <FileUp />
            导入 JSON 备份
          </button>
          <input
            ref={input}
            type="file"
            hidden
            accept=".json"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void read(f)
              e.target.value = ''
            }}
          />
          {issue && <div className="warning">{issue}</div>}
          {pending && (
            <>
              <p>
                导入 {pending.rows.length} 条记录与 {pending.parts.length} 个组件将覆盖当前数据。
              </p>
              <button
                className="block"
                onClick={() => {
                  update(pending)
                  setSim(false)
                  go(2)
                  close()
                }}
              >
                确认替换
              </button>
            </>
          )}
        </Modal>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
