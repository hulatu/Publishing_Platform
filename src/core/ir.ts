/**
 * 中间表示（IR）
 *
 * 设计要点：
 * 1. 必须有 inline 层 —— 博客里 `**加粗**` 有 864 处、行内代码 38 处、外链 131 个，
 *    段落若只存纯文本会全部丢失。
 * 2. 每个 block 保留 `raw`（原始 Markdown 片段）—— 既是信息兜底，也是
 *    「复制 Markdown」出口的直接来源。
 * 3. `list.items` 是 `Block[][]`，一次解决「列表项内含多段落 / 嵌套列表 / 项内代码块」。
 * 4. heading.level 只允许 2/3/4 —— H1 统一降为 H2，正文 H1 不能去抢公众号/知乎的标题位。
 */

import { decodeEntities } from './sanitize'

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'del'; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'img'; src: string; alt: string; title?: string }
  | { t: 'br' }
  /**
   * 脚注引用。
   *
   * `id` 是 markdown-it 的内部序号（0 起），`label` 才是作者写的那个标记（`[^1]` 里的 `1`）。
   * **导出 Markdown 时必须用 label**：定义那边写的是 `[^1]:`，引用这边若用 id 就变成 `[^0]`，
   * 两边对不上，脚注在少数派/知乎上直接失效。
   */
  | { t: 'fnref'; id: string; label?: string }
  | { t: 'html'; raw: string }

export type Align = 'l' | 'c' | 'r' | null

export type Block =
  | { t: 'heading'; level: 2 | 3 | 4; inline: Inline[]; raw: string }
  | { t: 'p'; inline: Inline[]; raw: string }
  | { t: 'list'; ordered: boolean; start?: number; items: Block[][]; raw: string }
  | { t: 'code'; lang?: string; text: string; raw: string }
  | { t: 'img'; src: string; alt: string; title?: string; raw: string }
  | { t: 'quote'; children: Block[]; raw: string }
  | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][]; raw: string }
  | { t: 'fn'; id: string; label?: string; children: Block[]; raw: string }
  | { t: 'hr'; raw: string }
  | { t: 'html'; raw: string }

export interface DocMeta {
  title: string
  categories: string[]
  tags: string[]
  date?: string
  summary: string
  description: string
  slug?: string
  series?: string[]
  draft?: boolean
  /** 原文绝对地址（front matter 的 url / permalink / canonical），用于推特末条 */
  url?: string
  /** front matter 里其它未被显式建模的字段，原样保留 */
  extra: Record<string, string | string[] | boolean>
}

export interface Doc {
  meta: DocMeta
  blocks: Block[]
  /** 去掉 front matter 后的原始正文 Markdown */
  rawMd: string
  warnings: string[]
}

/* ------------------------------------------------------------------ */
/* 遍历与提取工具                                                       */
/* ------------------------------------------------------------------ */

/** 把一个 inline 节点序列拍平成纯文本 */
export function inlineText(nodes: Inline[]): string {
  let out = ''
  for (const n of nodes) {
    switch (n.t) {
      case 'text':
        out += n.v
        break
      case 'code':
        out += n.v
        break
      case 'strong':
      case 'em':
      case 'del':
      case 'link':
        out += inlineText(n.c)
        break
      case 'img':
        out += n.alt
        break
      case 'br':
        out += '\n'
        break
      case 'fnref':
        break
      case 'html':
        out += n.raw.replace(/<[^>]+>/g, '')
        break
    }
  }
  return out
}

/** 深度遍历所有 inline 节点 */
export function walkInlines(nodes: Inline[], fn: (n: Inline) => void): void {
  for (const n of nodes) {
    fn(n)
    if (n.t === 'strong' || n.t === 'em' || n.t === 'del' || n.t === 'link') {
      walkInlines(n.c, fn)
    }
  }
}

/** 深度遍历所有 block（含嵌套的 quote / list / fn） */
export function walkBlocks(blocks: Block[], fn: (b: Block) => void): void {
  for (const b of blocks) {
    fn(b)
    if (b.t === 'quote') walkBlocks(b.children, fn)
    else if (b.t === 'list') for (const item of b.items) walkBlocks(item, fn)
    else if (b.t === 'fn') walkBlocks(b.children, fn)
  }
}

export interface ImageRef {
  src: string
  alt: string
  /** 该图片所在块的序号，便于在预览里定位 */
  blockIndex: number
}

/**
 * 图片的「名字」—— 渲染成图下方那行图注。
 *
 * 优先取 alt：博客里的写法是 `![10 月跑量](https://img.hulatu.com/post/UILBl6.jpg)`，
 * alt 才是人写的说明，URL 里的 `UILBl6` 是图床随机串，拿它当图注没有意义。
 *
 * alt 为空时才退回 URL 里的文件名（`./img/cover.png` → `cover.png`）——
 * 这种情况文件名通常是作者自己起的，比什么都不显示强。
 *
 * 两者都取不到（data URI、以 `/` 结尾的路径、没有扩展名的路径）就返回空串，
 * 调用方据此决定「不渲染图注」，不要输出空的一行。
 */
export function imageCaption(src: string, alt: string): string {
  const text = alt.trim()
  if (text) return text

  const clean = src.split(/[?#]/)[0] ?? ''
  if (!clean || /^data:/i.test(clean)) return ''

  const name = clean.split('/').filter(Boolean).pop() ?? ''
  // 得像个图片文件名：带常见扩展名。`/post/abc123` 这种没有扩展名的路径不当图注
  if (!/\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(name)) return ''

  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

/** 收集全文所有图片（含行内图片、独立图片块、列表项内、引用块与脚注内） */
export function collectImages(blocks: Block[]): ImageRef[] {
  const out: ImageRef[] = []
  const seen = new Set<string>()

  // 同一张图在文中重复出现只记一次 —— 「待上传清单」只需要唯一 URL
  const add = (src: string, alt: string, blockIndex: number) => {
    if (!src || seen.has(src)) return
    seen.add(src)
    out.push({ src, alt, blockIndex })
  }

  const scanInline = (arr: Inline[], blockIndex: number) => {
    walkInlines(arr, (n) => {
      if (n.t === 'img') add(n.src, n.alt, blockIndex)
    })
  }

  const walk = (list: Block[]) => {
    list.forEach((b, idx) => {
      switch (b.t) {
        case 'img':
          add(b.src, b.alt, idx)
          break
        case 'p':
        case 'heading':
          scanInline(b.inline, idx)
          break
        case 'table':
          for (const cell of b.head) scanInline(cell, idx)
          for (const row of b.rows) for (const cell of row) scanInline(cell, idx)
          break
        case 'quote':
        case 'fn':
          walk(b.children)
          break
        case 'list':
          for (const item of b.items) walk(item)
          break
        default:
          break
      }
    })
  }

  walk(blocks)
  return out
}

export interface LinkRef {
  href: string
  text: string
}

/**
 * 手写 HTML 里的 `<a href>`。
 *
 * 原文写成 `<a href="…">文字</a>` 时，markdown-it 只当它是 html_inline，原样塞进 IR 的
 * `html` 节点 —— 走不到 link 节点，于是「外链抽到文末参考链接」这条规则被整条绕过：
 * 公众号粘进去链接失效，头条号会把标签连文字一起抹掉。
 *
 * 解析入口在这里统一，`collectLinks` 与 HTML 出口共用同一份正则；
 * 各写一份的话，改了一处忘了另一处，链接清单和正文就会对不上。
 */
const ANCHOR_PAIR = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
const HREF_ATTR = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i

export function anchorHref(attrs: string): string {
  const m = HREF_ATTR.exec(attrs)
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim()
}

/**
 * 把片段里每个完整的 `<a …>…</a>` 交给 fn，fn 的返回值替换掉原标签。
 *
 * `label` 是去掉内部标签、还原实体后的纯文字 —— 参考链接区用的是它。
 * 只有 `<a href>` 没有闭标签的半个链接不算，免得把半截 HTML 当成整条链接。
 */
export function mapAnchors(
  html: string,
  fn: (href: string, label: string, inner: string) => string,
): string {
  return html.replace(ANCHOR_PAIR, (_m, attrs: string, inner: string) => {
    const label = decodeEntities(inner.replace(/<[^>]+>/g, '')).trim()
    return fn(anchorHref(attrs), label, inner)
  })
}

/** 收集全文所有外链（去重，保持出现顺序） */
export function collectLinks(blocks: Block[]): LinkRef[] {
  const seen = new Set<string>()
  const out: LinkRef[] = []
  const consider = (arr: Inline[]) => {
    walkInlines(arr, (n) => {
      if (n.t === 'link' && n.href && !seen.has(n.href)) {
        seen.add(n.href)
        out.push({ href: n.href, text: inlineText(n.c) || n.href })
      }
    })
  }
  const considerHtml = (raw: string) => {
    mapAnchors(raw, (href, label) => {
      if (href && !href.startsWith('#') && !seen.has(href)) {
        seen.add(href)
        out.push({ href, text: label || href })
      }
      return ''
    })
  }
  walkBlocks(blocks, (b) => {
    if (b.t === 'p' || b.t === 'heading') consider(b.inline)
    else if (b.t === 'html') considerHtml(b.raw)
    else if (b.t === 'table') {
      for (const cell of b.head) consider(cell)
      for (const row of b.rows) for (const cell of row) consider(cell)
    }
  })
  return out
}

/** 全文纯文本 */
export function blocksToText(blocks: Block[]): string {
  const parts: string[] = []
  for (const b of blocks) {
    switch (b.t) {
      case 'heading':
        parts.push(inlineText(b.inline))
        break
      case 'p':
        parts.push(inlineText(b.inline))
        break
      case 'quote':
        parts.push(blocksToText(b.children))
        break
      case 'list':
        parts.push(
          b.items
            .map((item) =>
              item
                .map((x) => (x.t === 'p' ? inlineText(x.inline) : blocksToText([x])))
                .join('\n'),
            )
            .join('\n'),
        )
        break
      case 'code':
        parts.push(b.text)
        break
      case 'img':
        parts.push(b.alt)
        break
      case 'table':
        parts.push(
          [b.head, ...b.rows].map((row) => row.map((c) => inlineText(c)).join(' | ')).join('\n'),
        )
        break
      case 'fn':
        parts.push(blocksToText(b.children))
        break
      default:
        break
    }
  }
  return parts.filter(Boolean).join('\n\n')
}
