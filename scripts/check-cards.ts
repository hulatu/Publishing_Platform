/**
 * 图文分页回归
 *
 * 每篇真实文章都跑一遍「按 H2 分组 → 渲染每个大节 → 估算页数 → 装配」，
 * 检查：
 * - 封面第一、结尾最后，正文页从 1 开始连续编号
 * - 每个 H2 大节都从新的一页开始（第一页含 H2 标题）
 * - 正文内容没有丢：每块的文本片段都能在对应大节 HTML 里找到
 * - 脚注跨大节连续编号，定义只出现一次
 * - 图片写回 data URL
 * - 文件名有序、唯一、编号补零
 *
 * 不测真实栏高 —— 那需要 DOM。这里用字数估算页数，只验证装配逻辑；
 * 真实分页由浏览器里的 scrollWidth 决定。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { POSTS } from './posts-dir'
import { parseArticle } from '../src/core/parse'
import type { Block, Doc, Inline } from '../src/core/ir'
import { inlineText } from '../src/core/ir'
import { charCount } from '../src/core/cjk'
import { renderHtml } from '../src/core/html-inline'
import { buildFlowPages, pageMark, type PagedGroup } from '../src/cards/build'
import { collectFootnotes, groupSections } from '../src/cards/paginate'
import { flowHtmlOptions } from '../src/cards/flow-theme'
import { metricsOf, topRowHeight } from '../src/cards/metrics'
import { getCardTheme } from '../src/cards/themes'
import { collectFlowImages, resolveImages } from '../src/cards/useFlowImages'
import { cardFileName, cardNo } from '../src/cards/export'
import { CARD_FORMATS } from '../src/cards/types'

const files = readdirSync(POSTS).filter((f) => f.endsWith('.md') && !f.startsWith('_'))

let fail = 0
let maxPages = 0
let totalPages = 0
const problems: string[] = []

const theme = getCardTheme('paper')
const m = metricsOf('3:4', {})
const bodyH = m.contentH - topRowHeight(m, true)

/** Node 里没有 DOM：按字符数粗估一页能放多少字 */
function estimatePages(html: string): number {
  const text = htmlToText(html)
  return Math.max(1, Math.ceil(charCount(text) / 520))
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    // 脚注引用渲染成可见的 <sup>[注n]</sup>，是生成标记、不是源文内容。
    // 只连壳一起去掉，源文里真的写了 [注1] 的字面文字不受影响。
    .replace(/<sup\b[^>]*>\s*\[注\d+\]\s*<\/sup>/gi, '')
    // 标签直接去掉而不是换成空格：链接/加粗会切开文本，
    // 换成空格会让「这里：<a>我的</a>」变成「这里： 我的」，片段比对就假失败
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 正文片段的取词口径：跳过图片。
 * 图文正文不再输出 alt 图注，`inlineText` 会把 alt 算进文本，比对就会假失败。
 */
function textWithoutImages(nodes: Inline[]): string {
  let out = ''
  for (const n of nodes) {
    switch (n.t) {
      case 'text':
      case 'code':
        out += n.v
        break
      case 'strong':
      case 'em':
      case 'del':
      case 'link':
        out += textWithoutImages(n.c)
        break
      case 'br':
        out += '\n'
        break
      case 'html':
        out += n.raw.replace(/<[^>]+>/g, '')
        break
      default:
        break
    }
  }
  return out
}

/** 每块取一小段稳定的文字，用它检查「内容有没有丢」 */
function snippets(block: Block): string[] {
  const out: string[] = []
  const add = (text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim()
    if (clean) out.push(clean.slice(0, 24))
  }
  switch (block.t) {
    case 'heading':
    case 'p':
      add(textWithoutImages(block.inline))
      break
    case 'code':
      add(block.text)
      break
    case 'table':
      for (const cell of block.head) add(inlineText(cell))
      for (const row of block.rows) for (const cell of row) add(inlineText(cell))
      break
    case 'quote':
      for (const child of block.children) out.push(...snippets(child))
      break
    case 'list':
      for (const item of block.items) for (const child of item) out.push(...snippets(child))
      break
    case 'fn':
      for (const child of block.children) out.push(...snippets(child))
      break
    default:
      break
  }
  return out
}

function checkDoc(file: string, doc: Doc): void {
  const groups = groupSections(doc.blocks)
  const { fnNumbers, footnoteOrder } = collectFootnotes(doc.blocks)

  for (const [i, group] of groups.entries()) {
    const isLast = i === groups.length - 1
    const blocks = group.blocks
    const rendered = renderHtml(
      blocks,
      flowHtmlOptions(theme, m, bodyH, {
        fnNumbers,
        footnoteOrder: isLast ? footnoteOrder : [],
      }),
    )
    for (const warning of rendered.warnings) problems.push(`${file}: ${warning}`)

    // 每个 H2 大节第一页必须能看到 H2 标题
    if (group.title && !htmlToText(rendered.html).includes(group.title)) {
      problems.push(`${file}: 大节「${group.title}」的 HTML 里找不到标题`)
      fail++
    }

    // 文本片段不丢
    const text = htmlToText(rendered.html)
    for (const block of blocks) {
      for (const piece of snippets(block)) {
        if (!text.includes(piece)) {
          problems.push(`${file}: 大节「${group.title || '开篇'}」丢了片段「${piece}」`)
          fail++
        }
      }
    }
  }

  const paged: PagedGroup[] = groups.map((group, i) => {
    const rendered = renderHtml(
      group.blocks,
      flowHtmlOptions(theme, m, bodyH, {
        fnNumbers,
        footnoteOrder: i === groups.length - 1 ? footnoteOrder : [],
      }),
    )
    return { ...group, html: rendered.html, pages: estimatePages(rendered.html) }
  })

  const pages = buildFlowPages(doc, paged, { themeId: 'paper', siteName: '胡拉图说' })
  totalPages += pages.length
  maxPages = Math.max(maxPages, pages.length)

  if (pages[0]?.layout !== 'cover') {
    problems.push(`${file}: 第一张不是封面`)
    fail++
  }
  if (pages[pages.length - 1]?.layout !== 'end') {
    problems.push(`${file}: 最后一张不是结尾`)
    fail++
  }

  const ids = new Set<string>()
  for (const [i, page] of pages.entries()) {
    if (ids.has(page.id)) {
      problems.push(`${file}: 页面 id 重复「${page.id}」`)
      fail++
    }
    ids.add(page.id)

    if (!page.footer) {
      problems.push(`${file}: ${page.id} 没有署名`)
      fail++
    }
    const want = pageMark(i + 1, pages.length)
    if (page.mark !== want) {
      problems.push(`${file}: 第 ${i + 1} 张页码是「${page.mark}」，期望「${want}」`)
      fail++
    }
  }

  // 每个大节至少有一页，且第一页 groupPage = 0
  const flowFirst = pages.filter((p) => p.layout === 'flow' && p.groupPage === 0)
  if (flowFirst.length !== groups.length) {
    problems.push(`${file}: ${groups.length} 个大节，但只有 ${flowFirst.length} 个 page-0`)
    fail++
  }

  // 文件名：编号在最前、有序、唯一、不超长
  const names = pages.map((page, i) => cardFileName(page, i, doc.meta.title, pages.length))
  names.forEach((name, i) => {
    const want = cardNo(i + 1, pages.length)
    if (!name.startsWith(`${want}-`)) {
      problems.push(`${file}: 第 ${i + 1} 张文件名「${name}」不是以 ${want}- 开头`)
      fail++
    }
    if (name.length > 48) {
      problems.push(`${file}: 文件名 ${name.length} 字超过 48「${name}」`)
      fail++
    }
    if (/[\\/:*?"<>|]/.test(name)) {
      problems.push(`${file}: 文件名含非法字符「${name}」`)
      fail++
    }
  })
  const sorted = [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  if (sorted.join('\n') !== names.join('\n')) {
    problems.push(`${file}: 按名称排序后顺序变了`)
    fail++
  }
  if (new Set(names).size !== names.length) {
    problems.push(`${file}: 文件名有重复`)
    fail++
  }
}

for (const file of files) {
  checkDoc(file, parseArticle({ source: readFileSync(join(POSTS, file), 'utf8'), fileName: file }))
}

/* ------------------------------------------------------------------ */
/* 脚注：跨大节连续编号，定义只出现一次                                  */
/* ------------------------------------------------------------------ */

{
  const src = [
    '## 第一节',
    '',
    '第一段[^a]。',
    '',
    '## 第二节',
    '',
    '第二段[^b]。',
    '',
    '[^a]: 注释甲',
    '[^b]: 注释乙',
  ].join('\n')
  const doc = parseArticle({ source: src, fileName: 'footnote-fixture.md' })
  const groups = groupSections(doc.blocks)
  const { fnNumbers, footnoteOrder } = collectFootnotes(doc.blocks)

  if (groups.length !== 2) {
    problems.push(`脚注样例：期望 2 个大节，实际 ${groups.length}`)
    fail++
  }
  if (fnNumbers.size !== 2 || footnoteOrder.length !== 2) {
    problems.push(`脚注样例：编号 ${fnNumbers.size} 条 / 定义 ${footnoteOrder.length} 条，期望各 2`)
    fail++
  }

  const html = groups.map((group, i) =>
    renderHtml(
      group.blocks,
      flowHtmlOptions(theme, m, bodyH, {
        fnNumbers,
        footnoteOrder: i === groups.length - 1 ? footnoteOrder : [],
      }),
    ),
  )
  if (!html[0].html.includes('[注1]')) {
    problems.push('脚注样例：第一节没有 [注1]')
    fail++
  }
  if (html[0].html.includes('注释甲')) {
    problems.push('脚注样例：第一节不该输出脚注定义')
    fail++
  }
  if (!html[1].html.includes('[注2]') || !html[1].html.includes('注释甲')) {
    problems.push('脚注样例：第二节没有 [注2] 或脚注定义')
    fail++
  }
  const defsInLast = html[1].html.split('注释甲').length - 1
  if (defsInLast !== 1) {
    problems.push(`脚注样例：注释甲出现 ${defsInLast} 次，期望 1 次`)
    fail++
  }
}

/* ------------------------------------------------------------------ */
/* 图片：写回 data URL                                                  */
/* ------------------------------------------------------------------ */

{
  const src = '## 图片\n\n![一张图](https://img.example.com/posts/a.png)\n'
  const doc = parseArticle({ source: src, fileName: 'image-fixture.md' })
  const images = collectFlowImages(doc.blocks)
  const map = new Map(images.map((img) => [img.src, 'data:image/png;base64,AAAA']))
  const blocks = resolveImages(doc.blocks, map)
  const html = renderHtml(
    blocks,
    flowHtmlOptions(theme, m, bodyH, { fnNumbers: new Map(), footnoteOrder: [] }),
  ).html
  const srcs = [...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)].map((hit) => hit[1])
  if (srcs.length === 0 || srcs.some((s) => !s.startsWith('data:'))) {
    problems.push(`图片样例：仍有外链图 ${srcs.join(', ') || '（没找到图片）'}`)
    fail++
  }
}

/* ------------------------------------------------------------------ */
/* 导出尺寸：CARD_FORMATS 自己必须自洽                                   */
/* ------------------------------------------------------------------ */

const FORMAT_RATIO: Record<string, number> = { '3:4': 3 / 4 }

for (const f of CARD_FORMATS) {
  const want = FORMAT_RATIO[f.id]
  if (want === undefined) {
    problems.push(`尺寸 ${f.id}: 没有登记期望比例`)
    fail++
    continue
  }
  if (Math.abs(f.w / f.h - want) > 0.002) {
    problems.push(`尺寸 ${f.id}: ${f.w}×${f.h} 的比例是 ${(f.w / f.h).toFixed(3)}，应为 ${want.toFixed(3)}`)
    fail++
  }
  const nums = (f.hint.match(/\d+/g) ?? []).map(Number)
  if (nums.length >= 2 && (nums[0] !== f.w * 2 || nums[1] !== f.h * 2)) {
    problems.push(`尺寸 ${f.id}: 说明写 ${nums[0]}×${nums[1]}，实际导出 ${f.w * 2}×${f.h * 2}`)
    fail++
  }
}

/* ------------------------------------------------------------------ */

console.log(`扫描 ${files.length} 篇`)
console.log(`  共 ${totalPages} 页；单篇最多 ${maxPages} 页`)

const samples = files.slice(0, 3)
for (const file of samples) {
  const doc = parseArticle({ source: readFileSync(join(POSTS, file), 'utf8'), fileName: file })
  const groups = groupSections(doc.blocks)
  console.log(`  ${file}: ${groups.length} 个大节`)
}

if (problems.length) {
  for (const p of problems.slice(0, 30)) console.error(`  ✗ ${p}`)
  if (problems.length > 30) console.error(`  …还有 ${problems.length - 30} 条`)
  console.error(`✗ 图文分页检查失败：${fail} 处`)
  process.exit(1)
}

console.log('✓ 图文分页检查通过')
