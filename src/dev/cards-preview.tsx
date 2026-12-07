/**
 * 临时预览页（只在本地核对视觉用，不参与构建）
 * /cards-preview.html            → 用 fixture-long.md 跑整套图文工坊
 * /cards-preview.html?picker=1   → 主题墙
 */

import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ThemePicker } from '../components/ThemePicker'
import { CardStudio } from '../components/CardStudio'
import { parseArticle } from '../core/parse'
import type { Doc } from '../core/ir'
import '../styles/global.css'

function Picker() {
  const autoOpen = new URLSearchParams(location.search).get('open') === '1'
  useEffect(() => {
    if (!autoOpen) return
    const t = setTimeout(() => {
      const bar = document.querySelector<HTMLButtonElement>('.theme-bar')
      bar?.click()
    }, 120)
    return () => clearTimeout(t)
  }, [autoOpen])
  return (
    <div style={{ padding: 0, background: 'var(--main-bg)', minHeight: '100vh' }}>
      <ThemePicker value="paper" onChange={() => {}} />
    </div>
  )
}

/** 拿真实文章喂进 CardStudio，看分页、图片、导出和设置 */
function Studio() {
  const [doc, setDoc] = useState<Doc | null>(null)
  const [theme, setTheme] = useState('paper')
  const [site, setSite] = useState('胡拉图说')

  useEffect(() => {
    fetch('/scripts/fixtures/fixture-long.md')
      .then((r) => r.text())
      .then((src) => setDoc(parseArticle({ source: src, fileName: 'fixture-long.md' })))
  }, [])

  if (!doc) return <div style={{ padding: 40 }}>加载中…</div>

  return (
    <div style={{ padding: 24, background: 'var(--main-bg)', minHeight: '100vh' }}>
      <div className="panel-card">
        <CardStudio
          doc={doc}
          cardThemeId={theme}
          onThemeChange={setTheme}
          siteName={site}
          onSiteNameChange={setSite}
          onToast={() => {}}
        />
      </div>
    </div>
  )
}

const params = new URLSearchParams(location.search)
const root = createRoot(document.getElementById('root')!)

root.render(params.get('picker') ? <Picker /> : <Studio />)
