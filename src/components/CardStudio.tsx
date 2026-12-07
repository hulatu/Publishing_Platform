/**
 * 图文工坊
 *
 * 文章不再生成摘要卡：每个 `##` 大节渲染成一条横向多栏流，一栏就是一页。
 * 这里负责：
 *   1. 预取图片 → data URL（导出安全）
 *   2. 在隐藏容器里量每个大节的栏数（页数）
 *   3. 装配封面 / 正文页 / 结尾，预览与导出
 *
 * 没有逐页编辑，也没有本地卡片快照 —— 文章是唯一来源。
 */

import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Doc } from '../core/ir'
import { renderHtml } from '../core/html-inline'
import { buildFlowPages, DEFAULT_SITE_NAME, type PagedGroup } from '../cards/build'
import { collectFootnotes, groupSections } from '../cards/paginate'
import { flowHtmlOptions } from '../cards/flow-theme'
import { metricsOf, topRowHeight } from '../cards/metrics'
import { CardRenderer } from '../cards/templates'
import { cardThemes, getCardTheme } from '../cards/themes'
import { collectFlowImages, resolveImages, useFlowImages } from '../cards/useFlowImages'
import {
  cardFileName,
  cardNo,
  exportCardsAsZip,
  readPngSize,
  renderCardToBlob,
  downloadBlob,
  safeFileName,
  type ZipEntry,
} from '../cards/export'
import {
  CARD_FORMATS,
  getCardFormat,
  type CardDensity,
  type CardFormatId,
  type CardSize,
  type CardSpec,
} from '../cards/types'
import { useMediaQuery } from '../hooks/useMediaQuery'

interface Props {
  doc: Doc
  cardThemeId: string
  onThemeChange: (id: string) => void
  siteName: string
  onSiteNameChange: (name: string) => void
  onToast: (text: string, kind?: 'info' | 'success' | 'error') => void
}

/** 宽屏下预览框的最大占位；实际缩放取它与容器可用宽度的较小值 */
const PREVIEW_BOX = { w: 440, h: 520 }

const SIZE_OPTIONS: { id: CardSize; label: string }[] = [
  { id: 'sm', label: '小' },
  { id: 'md', label: '标准' },
  { id: 'lg', label: '大' },
]

const DENSITY_OPTIONS: { id: CardDensity; label: string }[] = [
  { id: 'compact', label: '紧凑' },
  { id: 'normal', label: '标准' },
  { id: 'airy', label: '舒展' },
]

/** 离屏层只在导出时存在；单张导出只挂一张，全部导出才挂整套 */
const ExportCardRenderer = memo(CardRenderer)

interface ExportRequest {
  formats: CardFormatId[]
  /** null = 整套；数组 = 只挂这几张 */
  cardIds: string[] | null
}

/* ------------------------------------------------------------------ */
/* 本地设置                                                            */
/* ------------------------------------------------------------------ */

const FLOW_KEY = 'ad.flow.v1'
/** 旧版逐页卡片的快照，新版不再读取；挂载时顺手清掉 */
const LEGACY_KEY = 'ad.cards.v1'

interface FlowSettings {
  size?: CardSize
  density?: CardDensity
  showKicker?: boolean
  showMark?: boolean
  showFooter?: boolean
  siteName?: string
}

function readFlowSettings(): FlowSettings {
  try {
    const raw = localStorage.getItem(FLOW_KEY)
    if (!raw) return {}
    const v = JSON.parse(raw) as FlowSettings
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

/* ------------------------------------------------------------------ */

export function CardStudio({
  doc,
  cardThemeId,
  onThemeChange,
  siteName,
  onSiteNameChange,
  onToast,
}: Props) {
  /** 只在挂载时读一次 localStorage；之后以状态为准 */
  const [initial] = useState(readFlowSettings)
  const [size, setSize] = useState<CardSize>(initial.size ?? 'md')
  const [density, setDensity] = useState<CardDensity>(initial.density ?? 'normal')
  const [showKicker, setShowKicker] = useState(initial.showKicker !== false)
  const [showMark, setShowMark] = useState(initial.showMark !== false)
  const [showFooter, setShowFooter] = useState(initial.showFooter !== false)

  /** 卡片目前只支持 3:4（小红书竖图） */
  const format: CardFormatId = '3:4'
  const m = useMemo(() => metricsOf(format, { size, density }), [format, size, density])
  const hasTop = showKicker || showMark
  const bodyW = m.w - 2 * m.padX
  const bodyH = m.contentH - topRowHeight(m, hasTop)

  const theme = getCardTheme(cardThemeId)
  const images = useFlowImages(doc.blocks)

  const [pages, setPages] = useState<CardSpec[]>([])
  const [pageIndex, setPageIndex] = useState(0)
  const [building, setBuilding] = useState(true)
  const [warnings, setWarnings] = useState<string[]>([])

  const fid = useId()
  const measureRef = useRef<HTMLDivElement | null>(null)

  // 旧快照不再使用，顺手释放 localStorage
  useEffect(() => {
    try {
      localStorage.removeItem(LEGACY_KEY)
    } catch {
      /* 隐私模式禁用 storage 时忽略 */
    }
    const saved = initial.siteName
    if (saved !== undefined && saved !== siteName) onSiteNameChange(saved)
    // 只在挂载时恢复一次署名，之后以输入框为准
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 设置持久化；写不进去不影响使用
  const editedSite = useRef(false)
  useEffect(() => {
    // App 的署名是异步还原的：首帧还是默认值，这时写下去会把本地保存的署名冲掉。
    // 只有「用户改过署名」或「已经和保存值一致」时才写。
    const canWrite =
      editedSite.current || initial.siteName === undefined || siteName === initial.siteName
    if (!canWrite) return
    try {
      localStorage.setItem(
        FLOW_KEY,
        JSON.stringify({ size, density, showKicker, showMark, showFooter, siteName }),
      )
    } catch {
      /* quota / 隐私模式 */
    }
  }, [size, density, showKicker, showMark, showFooter, siteName, initial.siteName])

  /**
   * 量页数并装配。
   *
   * 图片必须等 decode 完再量，否则图片晚到会把内容挤到下一栏，页数算少。
   * `measureRef` 是一个和正文区同宽同高的多栏容器：把 HTML 塞进去，
   * 读 scrollWidth 就知道这一节占了几栏。
   */
  useEffect(() => {
    if (images.status !== 'ready') {
      setBuilding(true)
      return
    }
    const el = measureRef.current
    if (!el) return

    setBuilding(true)
    try {
      const groups = groupSections(doc.blocks)
      const { fnNumbers, footnoteOrder } = collectFootnotes(doc.blocks)
      const extra: string[] = []

      const paged: PagedGroup[] = groups.map((group, i) => {
        const blocks = resolveImages(group.blocks, images.map)
        const rendered = renderHtml(
          blocks,
          flowHtmlOptions(theme, m, bodyH, {
            fnNumbers,
            // 只有最后一个大节输出脚注定义，前面的节传空数组
            footnoteOrder: i === groups.length - 1 ? footnoteOrder : [],
          }),
        )
        extra.push(...rendered.warnings)
        el.innerHTML = rendered.html
        const width = el.scrollWidth
        return {
          ...group,
          html: rendered.html,
          pages: Math.max(1, Math.ceil((width - 1) / bodyW)),
        }
      })

      el.innerHTML = ''
      // 封面取文章第一张图。取不到的图不放占位图 —— 封面宁可退回
      // 「标题 + 摘要」，也别用一块灰底加「图片未能载入」当门面。
      const cover = collectFlowImages(doc.blocks)[0]
      const coverFailed = cover ? images.failures.some((f) => f.src === cover.src) : false
      const next = buildFlowPages(doc, paged, {
        themeId: cardThemeId,
        siteName,
        size,
        density,
        showKicker,
        showMark,
        showFooter,
        coverImage: cover && !coverFailed ? images.map.get(cover.src) : undefined,
        coverAlt: cover?.alt,
      })
      setPages(next)
      setPageIndex((i) => Math.min(i, Math.max(0, next.length - 1)))
      setWarnings([
        ...new Set([
          ...extra,
          ...images.failures.map((f) => `图片未能载入：${f.alt || f.src}`),
        ]),
      ])
    } catch (err) {
      onToast(`排版失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setBuilding(false)
    }
  }, [
    doc,
    cardThemeId,
    size,
    density,
    showKicker,
    showMark,
    showFooter,
    siteName,
    bodyH,
    bodyW,
    m,
    theme,
    images.status,
    images.map,
    images.failures,
    onToast,
  ])

  /* ---------------- 预览缩放 ---------------- */

  const studioRef = useRef<HTMLDivElement>(null)
  const [studioWidth, setStudioWidth] = useState(0)
  const stacked = useMediaQuery('(max-width: 760px)')

  useLayoutEffect(() => {
    const el = studioRef.current
    if (!el) return
    const apply = (width: number) => setStudioWidth(Math.round(width))
    apply(el.getBoundingClientRect().width)
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) apply(entry.contentRect.width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const fmt = getCardFormat(format)
  const baseScale = Math.min(PREVIEW_BOX.w / fmt.w, PREVIEW_BOX.h / fmt.h)
  const INSPECTOR_W = 320
  const STUDIO_GAP = 24
  const availableStage = stacked
    ? studioWidth
    : Math.max(0, studioWidth - INSPECTOR_W - STUDIO_GAP)
  const previewScale = availableStage > 0 ? Math.min(baseScale, availableStage / fmt.w) : baseScale
  const previewW = fmt.w * previewScale
  const previewH = fmt.h * previewScale

  const safeIndex = Math.min(pageIndex, Math.max(0, pages.length - 1))
  const selected = pages[safeIndex]
  const selectedTheme = getCardTheme(selected?.themeId ?? cardThemeId)

  const go = (delta: number) => {
    if (pages.length < 2) return
    setPageIndex((i) => {
      const at = Math.min(i, pages.length - 1)
      return (at + delta + pages.length) % pages.length
    })
  }

  /* ---------------- 导出 ---------------- */

  const nodeRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const [exportRequest, setExportRequest] = useState<ExportRequest | null>(null)
  const exportRequestRef = useRef<ExportRequest | null>(null)
  const exportReadyRef = useRef(false)
  const exportWaiters = useRef<Array<() => void>>([])
  const [exporting, setExporting] = useState(false)
  const [copying, setCopying] = useState(false)
  const [progress, setProgress] = useState('')

  useLayoutEffect(() => {
    if (!exportRequest) return
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        exportReadyRef.current = true
        const waiters = exportWaiters.current.splice(0)
        for (const resolve of waiters) resolve()
      })
    })
    return () => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
  }, [exportRequest])

  useEffect(
    () => () => {
      const waiters = exportWaiters.current.splice(0)
      for (const resolve of waiters) resolve()
    },
    [],
  )

  const ensureExportLayer = (formats: CardFormatId[], cardIds: string[] | null) => {
    const current = exportRequestRef.current
    const coversFormats = Boolean(current && formats.every((f) => current.formats.includes(f)))
    const coversCards = Boolean(
      current &&
        (current.cardIds === null ||
          (cardIds !== null && cardIds.every((id) => current.cardIds?.includes(id)))),
    )
    if (coversFormats && coversCards) {
      if (exportReadyRef.current) return Promise.resolve()
      return new Promise<void>((resolve) => exportWaiters.current.push(resolve))
    }
    const request = { formats, cardIds }
    exportRequestRef.current = request
    exportReadyRef.current = false
    setExportRequest(request)
    return new Promise<void>((resolve) => exportWaiters.current.push(resolve))
  }

  const clearExportLayer = () => {
    exportRequestRef.current = null
    exportReadyRef.current = false
    setExportRequest(null)
  }

  const fileNameOf = (c: CardSpec, index: number) =>
    cardFileName(c, index, doc.meta.title, pages.length)

  const exportOne = async () => {
    if (!selected) return
    setExporting(true)
    try {
      await ensureExportLayer([format], [selected.id])
      const node = nodeRefs.current[`${selected.id}@${format}`]
      if (!node) {
        onToast('渲染节点还没准备好，请稍后重试', 'error')
        return
      }
      const blob = await renderCardToBlob(node, { backgroundColor: selectedTheme.bg, format })
      const px = await readPngSize(blob)
      const base = fileNameOf(selected, safeIndex)
      downloadBlob(blob, `${base}-${format.replace(':', 'x')}.png`)
      onToast(`已导出 ${px ? `${px.w}×${px.h}` : `${fmt.w * 2}×${fmt.h * 2}`} PNG`, 'success')
    } catch (e) {
      onToast(`导出失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setExporting(false)
      clearExportLayer()
    }
  }

  /** 复制图片：公众号后台、飞书、微信都可以直接粘贴 */
  const copyImage = async () => {
    if (!selected) return
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      onToast('这个浏览器不支持复制图片，请用「导出这张」', 'info')
      return
    }
    setCopying(true)
    try {
      const item = new ClipboardItem({
        'image/png': (async () => {
          await ensureExportLayer([format], [selected.id])
          const node = nodeRefs.current[`${selected.id}@${format}`]
          if (!node) throw new Error('渲染节点还没准备好')
          return renderCardToBlob(node, { backgroundColor: selectedTheme.bg, format })
        })(),
      })
      await navigator.clipboard.write([item])
      onToast('已复制到剪贴板', 'success')
    } catch (e) {
      onToast(`复制失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setCopying(false)
      clearExportLayer()
    }
  }

  const exportAll = async () => {
    if (pages.length === 0) {
      onToast('没有可导出的页面', 'error')
      return
    }
    const formats = [fmt]
    setExporting(true)
    setProgress('')
    try {
      await ensureExportLayer(
        formats.map((f) => f.id),
        null,
      )

      const entries: ZipEntry[] = []
      pages.forEach((c, i) => {
        const name = `${fileNameOf(c, i)}.png`
        for (const f of formats) {
          const node = nodeRefs.current[`${c.id}@${f.id}`]
          if (node) entries.push({ node, name, format: f.id })
        }
      })

      if (entries.length === 0) {
        onToast('没有可导出的页面', 'error')
        return
      }

      const res = await exportCardsAsZip(
        entries,
        `${safeFileName(doc.meta.title)}-图文.zip`,
        { backgroundColor: theme.bg },
        (done, total) => setProgress(`${done}/${total}`),
      )
      if (res.failed > 0) {
        onToast(`已导出 ${res.ok} 张，${res.failed} 张渲染失败被跳过`, 'info')
      } else {
        onToast(`已导出 ${res.ok} 张图`, 'success')
      }
    } catch (e) {
      onToast(`导出失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setExporting(false)
      setProgress('')
      clearExportLayer()
    }
  }

  /* ---------------- 渲染 ---------------- */

  const flowCount = pages.filter((p) => p.layout === 'flow').length
  const statusText =
    images.status === 'loading'
      ? `正在准备图片 ${images.done}/${images.total}…`
      : building
        ? '排版中…'
        : `共 ${pages.length} 张 · 正文 ${flowCount} 张`

  return (
    <div
      className="studio"
      ref={studioRef}
      style={{ '--studio-preview-w': `${previewW}px` } as React.CSSProperties}
    >
      {/* ---------- 中栏：预览 + 导出 ---------- */}
      <div className="studio-stage">
        <div
          className="studio-preview"
          style={{ width: previewW, height: previewH }}
          tabIndex={0}
          role="img"
          aria-label={
            selected
              ? `第 ${safeIndex + 1} 张${selected.sectionTitle ? `，${selected.sectionTitle}` : ''}`
              : '图文预览'
          }
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault()
              go(-1)
            } else if (e.key === 'ArrowRight') {
              e.preventDefault()
              go(1)
            }
          }}
        >
          {selected ? (
            <div style={{ transform: `scale(${previewScale})`, transformOrigin: 'top left' }}>
              <CardRenderer spec={selected} theme={selectedTheme} format={format} />
            </div>
          ) : (
            <div className="studio-empty">{statusText}</div>
          )}
        </div>

        <div className="studio-pager">
          <button className="pager-btn" onClick={() => go(-1)} disabled={pages.length < 2} aria-label="上一张">
            ←
          </button>
          <span className="pager-count">
            {pages.length
              ? `${cardNo(safeIndex + 1, pages.length)} / ${cardNo(pages.length, pages.length)}`
              : '—'}
          </span>
          <button className="pager-btn" onClick={() => go(1)} disabled={pages.length < 2} aria-label="下一张">
            →
          </button>
        </div>

        <div className="studio-export">
          <div className="studio-export-actions">
            <button className="btn btn-accent" onClick={exportOne} disabled={exporting || copying || !selected}>
              {exporting ? <span className="spinner" /> : null}
              导出这张
            </button>
            <button className="btn" onClick={exportAll} disabled={exporting || copying || pages.length === 0}>
              {progress ? `导出中 ${progress}` : `全部 ${pages.length} 张`}
            </button>
            <button
              className="btn btn-quiet"
              onClick={copyImage}
              disabled={exporting || copying || !selected}
              title="把这张图复制到剪贴板，可直接粘进公众号后台"
            >
              {copying ? <span className="spinner" /> : null}
              复制图片
            </button>
          </div>
        </div>
      </div>

      {/* ---------- 右栏：整套设置 ---------- */}
      <section className="studio-inspector" aria-label="图文设置">
        <div className="field">
          <span className="field-label">配色</span>
          <div className="studio-theme-row">
            {cardThemes.map((t) => (
              <button
                key={t.id}
                className={`theme-dot ${cardThemeId === t.id ? 'active' : ''}`}
                onClick={() => onThemeChange(t.id)}
                title={`${t.name}（底色 ${t.bg}，强调色 ${t.accent}）`}
                aria-label={`配色：${t.name}`}
                aria-pressed={cardThemeId === t.id}
                style={{ background: t.bg, borderColor: t.line }}
              >
                <span style={{ background: t.accent }} />
              </button>
            ))}
          </div>
        </div>

        <div className="studio-group">
          <div className="studio-group-title">排版</div>
          <div className="field-row">
            <div className="field">
              <span className="field-label">字号</span>
              <div className="segmented studio-seg">
                {SIZE_OPTIONS.map((o) => (
                  <button key={o.id} className={size === o.id ? 'active' : ''} onClick={() => setSize(o.id)}>
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span className="field-label">密度</span>
              <div className="segmented studio-seg">
                {DENSITY_OPTIONS.map((o) => (
                  <button
                    key={o.id}
                    className={density === o.id ? 'active' : ''}
                    onClick={() => setDensity(o.id)}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flag-row">
            <label className="check-inline">
              <input type="checkbox" checked={showKicker} onChange={(e) => setShowKicker(e.target.checked)} />
              <span>小标签</span>
            </label>
            <label className="check-inline">
              <input type="checkbox" checked={showMark} onChange={(e) => setShowMark(e.target.checked)} />
              <span>页码</span>
            </label>
            <label className="check-inline">
              <input type="checkbox" checked={showFooter} onChange={(e) => setShowFooter(e.target.checked)} />
              <span>页脚</span>
            </label>
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor={`${fid}-site`}>
            署名
          </label>
          <input
            id={`${fid}-site`}
            className="field-input"
            value={siteName}
            onChange={(e) => {
              editedSite.current = true
              onSiteNameChange(e.target.value)
            }}
            placeholder={DEFAULT_SITE_NAME}
          />
        </div>

        <div className="studio-group">
          <div className="studio-group-title">状态</div>
          <p className="studio-status">{statusText}</p>
          {warnings.length ? (
            <ul className="studio-warn">
              {warnings.slice(0, 6).map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
          {pages.length > 18 ? (
            <p className="studio-warn">小红书单篇最多 18 张图，当前 {pages.length} 张；超出的需要另发或拆篇。</p>
          ) : null}
          <p className="studio-hint">正文按 Markdown 层级自动分页；改文字请切回任一平台编辑。</p>
        </div>
      </section>

      {/* 隐藏量页容器：和正文区同宽同高，不能用 display:none */}
      <div
        ref={measureRef}
        className="card-flow studio-measure"
        aria-hidden
        style={{
          position: 'fixed',
          left: -20000,
          top: 0,
          width: bodyW,
          height: bodyH,
          columnWidth: bodyW,
          columnGap: 0,
          columnFill: 'auto',
          overflow: 'hidden',
          visibility: 'hidden',
          pointerEvents: 'none',
          zIndex: -1,
        }}
      />

      {/* ---------- 离屏渲染层：只在实际导出时挂载 ---------- */}
      {exportRequest ? (
        <div
          className="studio-export-layer"
          aria-hidden
          style={{
            position: 'fixed',
            left: -20000,
            top: 0,
            width: 1,
            height: 1,
            overflow: 'hidden',
            pointerEvents: 'none',
          }}
        >
          {CARD_FORMATS.filter((f) => exportRequest.formats.includes(f.id)).map((f) =>
            pages
              .filter((c) => !exportRequest.cardIds || exportRequest.cardIds.includes(c.id))
              .map((c) => (
                <div
                  key={`${c.id}@${f.id}`}
                  ref={(el) => {
                    nodeRefs.current[`${c.id}@${f.id}`] = el
                  }}
                  style={{ width: f.w, height: f.h }}
                >
                  <ExportCardRenderer spec={c} theme={getCardTheme(c.themeId)} format={f.id} />
                </div>
              )),
          )}
        </div>
      ) : null}
    </div>
  )
}
