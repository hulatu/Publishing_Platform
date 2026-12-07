/**
 * IR → 带 inline style 的 HTML
 *
 * 同时服务公众号（外链抽文末、标题用 section）和豆瓣（保留 <a>、用标题标签）。
 * 微信硬约束：不用 <pre>、不写 class/id/style、不预置 data-src、间距四值显式、
 * 外链抽文末、全局样式挂外层 section 靠继承。
 */

import type { Align, Block, ImageRef, Inline, LinkRef } from './ir'
import { collectImages, collectLinks, imageCaption, inlineText, mapAnchors } from './ir'
import { escapeHtml } from './escape'
import { blocksToText } from './ir'

export type StyleMap = Record<string, string>

export interface HtmlTheme {
  id: string
  name: string
  /** 主题选择器里的分组名（可选，仅用于界面归类） */
  group?: string
  /** 一句话说明，显示在选择卡片上 */
  hint?: string
  /** 三色示意（底 / 强调 / 正文），只给选择器画色点用，不参与渲染 */
  swatch?: { bg: string; accent: string; ink: string }
  /** 外层容器：字体、行高、字距、颜色全靠这里继承 */
  root: StyleMap
  heading: { 2: StyleMap; 3: StyleMap; 4: StyleMap }
  p: StyleMap
  strong: StyleMap
  em: StyleMap
  del: StyleMap
  inlineCode: StyleMap
  link: StyleMap
  /** 文末参考链接编号（公众号替代 <a> 的方案） */
  linkMark: StyleMap
  imgBlock: StyleMap
  imgInline: StyleMap
  caption: StyleMap
  quote: StyleMap
  quoteP: StyleMap
  list: StyleMap
  listItem: StyleMap
  codeBlock: StyleMap
  codeLine: StyleMap
  table: StyleMap
  th: StyleMap
  td: StyleMap
  hr: StyleMap
  refsTitle: StyleMap
  refsItem: StyleMap
  fnTitle: StyleMap
  fnItem: StyleMap
  /**
   * H2 自动编号。
   * 公众号会把 `::before` 伪元素整条剥掉，所以编号只能在渲染时作为
   * 真实 <span> 注入；不设此项则不加编号。
   */
  headingIndex?: { format: 'pad' | 'plain'; style: StyleMap }
  /**
   * 微信深色模式预览用的派生主题。
   *
   * 由 themes/wechat.ts 在创建主题时预计算，只用于站内预览 ——
   * 复制出去的 HTML 仍然用亮色主题，深色是微信客户端自己做的转换。
   */
  dark?: HtmlTheme
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

function attr(map: StyleMap): string {
  const body = Object.entries(map)
    .filter(([, v]) => v !== '' && v !== undefined)
    // 值里可能出现双引号（font-family: "PingFang SC"）。不转义的话 style="..."
    // 会从引号处被截断，后面所有声明都被浏览器当成非法属性丢弃 ——
    // 表现为「只有第一条样式生效」，极难往属性编码上想。
    .map(([k, v]) => `${k}:${String(v).replace(/"/g, '&quot;')}`)
    .join(';')
  return body ? ` style="${body}"` : ''
}

function joinStyles(...maps: (StyleMap | undefined)[]): StyleMap {
  const out: StyleMap = {}
  for (const m of maps) if (m) Object.assign(out, m)
  return out
}

/* ------------------------------------------------------------------ */
/* 渲染上下文                                                          */
/* ------------------------------------------------------------------ */

export interface HtmlRenderOptions {
  theme: HtmlTheme
  /** refs：外链抽到文末；inline：保留 <a> */
  linkMode: 'refs' | 'inline'
  /**
   * 输出目标，决定三处结构性差异：
   * - wechat：标题用 <section>、代码用逐行 section、分隔线用 section
   *           （绕开微信编辑器对 h 标签与 pre 的默认处理）
   * - web：标题用 <h2>、代码用 <pre>、分隔线用 <hr>（豆瓣等标准 HTML 环境）
   */
  target: 'wechat' | 'web'
  /**
   * 独立图片输出成 `<figure><img><figcaption>`，而不是「图一个块 + 图注一个块」。
   *
   * 少数派编辑器的图片就是 figure + figcaption 结构，粘富文本时保持同构，
   * 图注才会落在图片上（而不是变成图下方一段普通正文）。
   */
  figureImages?: boolean
  /**
   * 是否输出图片说明（figureImages 开时是 figcaption，否则是 alt / 文件名）。
   * 默认输出；图文分页传 false —— 正文页只保留图片本身，不重复 alt。
   */
  imageCaptions?: boolean
  /**
   * figure 上的 class（figureImages 打开时生效）。
   *
   * 少数派编辑器是 CKEditor，它的图片组件只认 `figure.image` —— 少了这个 class，
   * 粘进去只是一张普通图，figcaption 不会进「图片标注框」。
   */
  figureClass?: string
  /**
   * 引用块用哪个标签。
   * 默认 `<section>`（公众号 / 头条等编辑器对 blockquote 的处理不一致）；
   * 推特长文这类标准富文本编辑器传 `'blockquote'`。
   */
  quoteTag?: 'section' | 'blockquote'
  refsTitle?: string
  fnTitle?: string
  /**
   * 全文脚注编号（id → 序号）。
   *
   * 图文分页会把每个 `##` 大节单独渲染成一段 HTML；如果每次都从 1 开始，
   * 后面的大节又会出现 `[注1]`。由调用方按全文首次出现顺序算好传进来。
   */
  fnNumbers?: ReadonlyMap<string, number>
  /**
   * 文末脚注的输出顺序。提供时替代本次渲染中收集到的 `fnOrder`。
   *
   * 分页场景里只有最后一个大节带 `fn` 定义，其余大节传空数组，
   * 避免每个大节都在末尾重复输出一遍注释。
   */
  footnoteOrder?: string[]
}

interface Ctx {
  opts: HtmlRenderOptions
  theme: HtmlTheme
  refs: LinkRef[]
  refIndex: Map<string, number>
  fnOrder: string[]
  fnMap: Map<string, Block & { t: 'fn' }>
  warnings: string[]
  /** H2 计数器（编号主题用）；用对象是为了能在渲染过程中原地累加 */
  h2: { n: number }
}

/* ------------------------------------------------------------------ */
/* Inline 渲染                                                         */
/* ------------------------------------------------------------------ */

function renderInline(nodes: Inline[], ctx: Ctx): string {
  const { theme } = ctx
  let out = ''

  for (const n of nodes) {
    switch (n.t) {
      case 'text':
        out += escapeHtml(n.v)
        break

      case 'strong':
        out += `<strong${attr(theme.strong)}>${renderInline(n.c, ctx)}</strong>`
        break

      case 'em':
        out += `<em${attr(theme.em)}>${renderInline(n.c, ctx)}</em>`
        break

      case 'del':
        out += `<del${attr(theme.del)}>${renderInline(n.c, ctx)}</del>`
        break

      case 'code':
        out += `<code${attr(theme.inlineCode)}>${escapeHtml(n.v)}</code>`
        break

      case 'link': {
        const inner = renderInline(n.c, ctx)
        if (ctx.opts.linkMode === 'inline') {
          out += `<a href="${escapeHtml(n.href)}"${attr(theme.link)}>${inner}</a>`
          break
        }
        // 公众号：正文只留文字 + 编号上标，URL 收到文末
        out += `${inner}${refMark(refNumber(n.href, inlineText(n.c), ctx), ctx)}`
        break
      }

      case 'img':
        out += `<img src="${escapeHtml(n.src)}" alt="${escapeHtml(n.alt)}"${attr(theme.imgInline)}>`
        break

      case 'br':
        out += '<br>'
        break

      case 'fnref': {
        // 分页时由调用方给全文编号；单独渲染时退回本地顺序
        let idx = ctx.opts.fnNumbers?.get(n.id)
        if (idx === undefined) {
          if (!ctx.fnOrder.includes(n.id)) ctx.fnOrder.push(n.id)
          idx = ctx.fnOrder.indexOf(n.id) + 1
        }
        // 脚注用 [注n]，和外链的 [n] 区分开 —— 两边都从 1 开始编，
        // 不区分的话同一篇文章里会出现两个 [1]，一个是注释、一个是参考链接
        out += `<sup${attr(theme.linkMark)}>[注${idx}]</sup>`
        break
      }

      case 'html':
        out += ctx.opts.linkMode === 'inline' ? n.raw : htmlWithRefs(n.raw, ctx)
        break
    }
  }

  return out
}

/** 记一个文末参考链接，返回编号（同一个 URL 复用同一号） */
function refNumber(href: string, text: string, ctx: Ctx): number {
  const known = ctx.refIndex.get(href)
  if (known !== undefined) return known
  ctx.refs.push({ href, text: text || href })
  const idx = ctx.refs.length
  ctx.refIndex.set(href, idx)
  return idx
}

function refMark(idx: number, ctx: Ctx): string {
  return `<span${attr(ctx.theme.linkMark)}>[${idx}]</span>`
}

/**
 * refs 模式下的 HTML 片段：手写的 `<a href>` 也收进文末参考链接。
 *
 * 原样输出的话这条链接绕开了「外链抽到文末」：公众号粘贴后链接失效，
 * 头条号会把整个标签连文字一起抹掉。处理方式和 Markdown 链接完全一致。
 *
 * 落单的开/闭标签一并去掉 —— `<a href>` 和 `</a>` 是分开的 token，
 * 跨节点的那半个标签留在正文里只会变成可见的空链接。
 */
function htmlWithRefs(raw: string, ctx: Ctx): string {
  const html = mapAnchors(raw, (href, label, inner) => {
    // 页内锚点（`#fn1`）没有 URL 可收，留文字就够了
    if (!href || href.startsWith('#')) return inner
    return `${inner}${refMark(refNumber(href, label, ctx), ctx)}`
  })
  return html.replace(/<\/?a\b[^>]*>/gi, '')
}

/* ------------------------------------------------------------------ */
/* Block 渲染                                                          */
/* ------------------------------------------------------------------ */

function alignStyle(a: Align): string {
  return a === 'l' ? 'left' : a === 'c' ? 'center' : a === 'r' ? 'right' : 'left'
}

function renderHeading(b: Block & { t: 'heading' }, ctx: Ctx): string {
  const { theme, opts } = ctx
  const style = theme.heading[b.level] ?? theme.heading[2]
  let inner = renderInline(b.inline, ctx)

  // H2 编号：只给二级标题编，H3/H4 是二级下的细分，编号反而乱
  const idx = theme.headingIndex
  if (idx && b.level === 2) {
    // 标题自己已经带编号（「二、」「3.」）时不再叠加，否则会变成「02二、拆成两段」
    const alreadyNumbered = /^\s*([0-9]+|[一二三四五六七八九十百]+)\s*[、.．)）]/.test(
      inlineText(b.inline),
    )
    if (!alreadyNumbered) {
      ctx.h2.n += 1
      const label = idx.format === 'pad' ? String(ctx.h2.n).padStart(2, '0') : String(ctx.h2.n)
      inner = `<span${attr(idx.style)}>${label}</span>${inner}`
    }
  }

  if (opts.target === 'web') {
    const tag = `h${b.level}`
    return `<${tag}${attr(style)}>${inner}</${tag}>`
  }
  return `<section${attr(style)}>${inner}</section>`
}

function renderParagraph(inline: Inline[], ctx: Ctx, inQuote = false): string {
  // 整段只有图 → 每张图各配一条图注（引用块里同样适用，figure 是并列块不会破结构）
  const only = imagesOnly(inline)
  if (only) return only.map((img) => renderFigure(img, ctx)).join('')

  const style = inQuote ? joinStyles(ctx.theme.p, ctx.theme.quoteP) : ctx.theme.p
  return `<p${attr(style)}>${renderInline(inline, ctx)}</p>`
}

function renderCode(b: Block & { t: 'code' }, ctx: Ctx): string {
  const { theme, opts } = ctx
  if (opts.target === 'web') {
    // 标准 HTML 环境（豆瓣等）直接用 <pre>
    return `<pre${attr(theme.codeBlock)}>${escapeHtml(b.text)}</pre>`
  }
  // 公众号：<pre> 的 overflow-x 会被剥离导致代码被截断，改逐行 section
  const lines = b.text.split('\n')
  const body = lines
    .map((line) => (line ? `<section>${escapeHtml(line)}</section>` : '<section><br></section>'))
    .join('')
  return `<section${attr(theme.codeBlock)}>${body}</section>`
}

function renderImageBlock(b: Block & { t: 'img' }, ctx: Ctx): string {
  return renderFigure(b, ctx)
}

/**
 * 图 + 图注。
 *
 * 为什么图注要跟图做成**两个并列块**而不是嵌套：
 * - 公众号（section）：嵌套合法，但 `<p>` 里再套 `<p>` 不合法，豆瓣那一路会
 *   被浏览器自动闭合，外层 `text-align:center` 直接失效
 * - 所以统一「图一个块、图注一个块」，两个都居中，图注靠自己的 margin-top 贴住图
 *
 * 图注文字见 `imageCaption()`：有 alt 用 alt，没有就退回文件名。
 */
function renderFigure(img: { src: string; alt: string }, ctx: Ctx): string {
  const { theme, opts } = ctx
  const wrapper = opts.target === 'web' ? 'p' : 'section'
  const el = `<img src="${escapeHtml(img.src)}" alt="${escapeHtml(img.alt)}"${attr(theme.imgBlock)}>`

  // 少数派那一路：保持 figure > img + figcaption 的同构结构，编辑器才会把
  // 这段文字当成图片自己的图注，而不是图下方一段普通正文。
  if (opts.figureImages) {
    const cap = opts.imageCaptions === false ? '' : img.alt.trim()
    const caption = cap ? `<figcaption${attr(theme.caption)}>${escapeHtml(cap)}</figcaption>` : ''
    const cls = opts.figureClass ? ` class="${escapeHtml(opts.figureClass)}"` : ''
    return `<figure${cls}>${el}${caption}</figure>`
  }

  const name = opts.imageCaptions === false ? '' : imageCaption(img.src, img.alt)

  if (!name) {
    return `<${wrapper} style="margin:0 0 1.6em;text-align:center;">${el}</${wrapper}>`
  }

  // 图注自带 margin-top（贴住图片），补一个下边距把「一张图」整体撑开
  const capStyle = joinStyles(theme.caption, { 'margin-bottom': '1.6em' })
  return (
    `<${wrapper} style="margin:1.6em 0 0;text-align:center;">${el}</${wrapper}>` +
    `<${wrapper}${attr(capStyle)}>${escapeHtml(name)}</${wrapper}>`
  )
}

/**
 * 段落里是不是「只有图」——返回这些图；夹了文字就返回 null。
 *
 * Markdown 里 `![说明](x)` 单独占一行时，markdown-it 产出的是
 * `<p><img></p>` —— 图片是 inline，不会变成独立的 img block。
 * 不在这里识别的话，图注逻辑永远不会触发。
 *
 * 允许夹空白文本与 `<br>`（有些作者会在图片前后多敲一个换行）；
 * 也允许连着好几张图（`breaks: false` 时相邻两行图片会落进同一个段落，
 * 这时每张图各配一条图注，而不是整段放弃）。
 */
function imagesOnly(inline: Inline[]): (Inline & { t: 'img' })[] | null {
  const imgs: (Inline & { t: 'img' })[] = []
  for (const n of inline) {
    if (n.t === 'text' && !n.v.trim()) continue
    if (n.t === 'br') continue
    if (n.t === 'img') {
      imgs.push(n)
      continue
    }
    return null
  }
  return imgs.length > 0 ? imgs : null
}

function renderList(b: Block & { t: 'list' }, ctx: Ctx): string {
  const { theme } = ctx
  const tag = b.ordered ? 'ol' : 'ul'
  const style = joinStyles(theme.list, b.ordered ? { 'list-style-type': 'decimal' } : { 'list-style-type': 'disc' })

  const items = b.items
    .map((item) => {
      // 紧凑列表：首段直接内联，避免多套一层 <p> 造成过大行距
      const parts: string[] = []
      let first = true
      for (const blk of item) {
        if (first && blk.t === 'p') {
          parts.push(renderInline(blk.inline, ctx))
          first = false
          continue
        }
        first = false
        parts.push(renderBlocks([blk], ctx))
      }
      const content = parts.join('')
      // 嵌套列表已在 renderBlocks 里生成，这里不能再套 li
      return `<li${attr(theme.listItem)}>${content}</li>`
    })
    .join('')

  return `<${tag}${attr(style)}>${items}</${tag}>`
}

function renderQuote(b: Block & { t: 'quote' }, ctx: Ctx): string {
  const { theme } = ctx
  const inner = b.children
    .map((child) => (child.t === 'p' ? renderParagraph(child.inline, ctx, true) : renderBlocks([child], ctx)))
    .join('')
  const tag = ctx.opts.quoteTag ?? 'section'
  return `<${tag}${attr(theme.quote)}>${inner}</${tag}>`
}

function renderTable(b: Block & { t: 'table' }, ctx: Ctx): string {
  const { theme } = ctx
  const head = `<thead><tr>${b.head
    .map((cell, i) => `<th${attr(joinStyles(theme.th, { 'text-align': alignStyle(b.align[i] ?? null) }))}>${renderInline(cell, ctx)}</th>`)
    .join('')}</tr></thead>`
  const body = b.rows
    .map(
      (row) =>
        `<tr>${row
          .map(
            (cell, i) =>
              `<td${attr(joinStyles(theme.td, { 'text-align': alignStyle(b.align[i] ?? null) }))}>${renderInline(cell, ctx)}</td>`,
          )
          .join('')}</tr>`,
    )
    .join('')
  return `<table${attr(theme.table)}>${head}<tbody>${body}</tbody></table>`
}

function renderBlocks(blocks: Block[], ctx: Ctx): string {
  const { theme } = ctx
  let out = ''

  for (const b of blocks) {
    switch (b.t) {
      case 'heading':
        out += renderHeading(b, ctx)
        break
      case 'p':
        out += renderParagraph(b.inline, ctx)
        break
      case 'code':
        out += renderCode(b, ctx)
        break
      case 'img':
        out += renderImageBlock(b, ctx)
        break
      case 'list':
        out += renderList(b, ctx)
        break
      case 'quote':
        out += renderQuote(b, ctx)
        break
      case 'table':
        out += renderTable(b, ctx)
        break
      case 'hr':
        out +=
          ctx.opts.target === 'web'
            ? `<hr${attr(theme.hr)}>`
            : `<section${attr(theme.hr)}></section>`
        break
      case 'html':
        out += ctx.opts.linkMode === 'inline' ? b.raw : htmlWithRefs(b.raw, ctx)
        break
      case 'fn':
        // 脚注统一在文末渲染，这里跳过
        break
    }
  }

  return out
}

/* ------------------------------------------------------------------ */
/* 文末区块：参考链接 / 脚注                                            */
/* ------------------------------------------------------------------ */

function renderRefs(ctx: Ctx): string {
  if (ctx.refs.length === 0) return ''
  const { theme, opts } = ctx
  const title = `<section${attr(theme.refsTitle)}>${escapeHtml(opts.refsTitle ?? '参考链接')}</section>`
  const items = ctx.refs
    .map(
      (r, i) =>
        `<section${attr(theme.refsItem)}>[${i + 1}] ${escapeHtml(r.text)}<br><span style="color:${theme.refsItem.color ?? '#6f6759'};word-break:break-all;">${escapeHtml(r.href)}</span></section>`,
    )
    .join('')
  return title + items
}

function renderFootnotes(ctx: Ctx): string {
  // 分页时只有最后一个大节输出定义；前面的节传 [] 抑制这一段
  const order = ctx.opts.footnoteOrder ?? ctx.fnOrder
  if (order.length === 0) return ''
  const { theme, opts } = ctx
  const title = `<section${attr(theme.fnTitle)}>${escapeHtml(opts.fnTitle ?? '注释')}</section>`
  const items = order
    .map((id, i) => {
      const fn = ctx.fnMap.get(id)
      const text = fn ? blocksToText(fn.children) : ''
      if (!fn) ctx.warnings.push(`脚注 [^${id}] 在正文里被引用但找不到定义`)
      // 和正文里的上标一致：脚注是 [注n]，外链是 [n]，不共用编号
      return `<section${attr(theme.fnItem)}>[注${i + 1}] ${escapeHtml(text)}</section>`
    })
    .join('')
  return title + items
}

/* ------------------------------------------------------------------ */
/* 对外入口                                                            */
/* ------------------------------------------------------------------ */

export interface HtmlRenderResult {
  html: string
  text: string
  charCount: number
  images: ImageRef[]
  links: LinkRef[]
  warnings: string[]
}

export function renderHtml(blocks: Block[], opts: HtmlRenderOptions): HtmlRenderResult {
  const fnMap = new Map<string, Block & { t: 'fn' }>()
  for (const b of blocks) if (b.t === 'fn') fnMap.set(b.id, b)

  const ctx: Ctx = {
    opts,
    theme: opts.theme,
    refs: [],
    refIndex: new Map(),
    fnOrder: [],
    fnMap,
    warnings: [],
    h2: { n: 0 },
  }

  const body = renderBlocks(blocks, ctx)
  const tail = renderFootnotes(ctx) + renderRefs(ctx)

  // 外层 <section> 承载全局样式，靠继承压缩体积（粘贴时少传一半字节）
  const html = `<section${attr(opts.theme.root)}>${body}${tail}</section>`

  const text = blocksToText(blocks)

  return {
    html,
    text,
    charCount: html.length,
    images: collectImages(blocks),
    links: collectLinks(blocks),
    warnings: ctx.warnings,
  }
}
