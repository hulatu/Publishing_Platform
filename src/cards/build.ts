/**
 * 图文页面装配
 *
 * 一套图 = 封面 + 每个 `##` 大节的若干页 + 结尾。
 * 正文页不再从摘要生成：一个大节的全部块由 `core/html-inline.ts` 渲染成一段
 * 带样式的 HTML，浏览器把它排进固定高度的多栏流，一栏就是一页。
 *
 * 页数由调用方的 `measurePages()` 决定 —— 浏览器里量 `scrollWidth`，
 * Node 回归检查里用估算函数。这里只负责把页数变成 CardSpec。
 */

import type { Doc } from '../core/ir'
import type { CardDensity, CardSize, CardSpec } from './types'
import type { SectionGroup } from './paginate'

export const DEFAULT_SITE_NAME = '胡拉图说'

/** 已经量过页数的大节 */
export interface PagedGroup extends SectionGroup {
  /** 该大节的完整 HTML；同一大节的所有页共享 */
  html: string
  /** 该大节占几页（至少 1） */
  pages: number
}

export interface FlowSettings {
  themeId: string
  siteName?: string
  size?: CardSize
  density?: CardDensity
  showKicker?: boolean
  showMark?: boolean
  showFooter?: boolean
  /** 封面配图（已转成 data URL）；没有图时封面退回标题 + 摘要 */
  coverImage?: string
  coverAlt?: string
}

function formatDate(raw?: string): string {
  if (!raw) {
    const d = new Date()
    return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw)
  if (m) return `${m[1]}.${m[2]}.${m[3]}`
  return raw.slice(0, 10)
}

/** 页码：01 / 12；总页数超过 99 时自动加宽，排序不会乱 */
export function pageMark(n: number, total: number): string {
  const width = Math.max(2, String(total).length)
  const pad = (v: number) => String(v).padStart(width, '0')
  return `${pad(n)} / ${pad(total)}`
}

/** 分类 / 标签兜底 */
export function articleKicker(doc: Doc): string {
  return doc.meta.categories[0] ?? doc.meta.tags[0] ?? '随笔'
}

function tagsOf(doc: Doc): string | undefined {
  return doc.meta.tags.length ? `#${doc.meta.tags.slice(0, 3).join('　#')}` : undefined
}

/**
 * 封面 + 正文 + 结尾。
 *
 * `groups` 里每项的 `pages` 必须是已经量好的真实页数；
 * 本函数不再触碰 DOM，也不读取任何 AI 摘要。
 */
export function buildFlowPages(doc: Doc, groups: PagedGroup[], settings: FlowSettings): CardSpec[] {
  const siteName = settings.siteName ?? DEFAULT_SITE_NAME
  const date = formatDate(doc.meta.date)
  const kicker = articleKicker(doc)
  const common = {
    footer: siteName,
    date,
    themeId: settings.themeId,
    size: settings.size,
    density: settings.density,
    showKicker: settings.showKicker,
    showMark: settings.showMark,
    showFooter: settings.showFooter,
  }

  const pages: CardSpec[] = [
    {
      id: 'cover',
      layout: 'cover',
      title: doc.meta.title,
      subtitle: doc.meta.summary || undefined,
      kicker,
      coverImage: settings.coverImage,
      coverAlt: settings.coverAlt,
      ...common,
    },
  ]

  for (const group of groups) {
    const sectionTitle = group.title.trim()
    for (let page = 0; page < group.pages; page++) {
      pages.push({
        id: `flow-${pages.length}`,
        layout: 'flow',
        title: sectionTitle || '正文',
        sectionTitle: sectionTitle || undefined,
        groupHtml: group.html,
        groupPage: page,
        groupPages: group.pages,
        kicker: page === 0 ? kicker : sectionTitle ? `${sectionTitle} · 续` : '续',
        ...common,
      })
    }
  }

  pages.push({
    id: 'end',
    layout: 'end',
    title: doc.meta.summary || '感谢阅读',
    subtitle: tagsOf(doc),
    kicker: '结语',
    ...common,
  })

  const total = pages.length
  return pages.map((spec, i) => ({ ...spec, mark: pageMark(i + 1, total) }))
}
