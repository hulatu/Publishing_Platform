/**
 * 推特长文（X Articles）
 *
 * 按 x-article-publisher-skill 的格式规则设计：
 * - 标题与正文分离：标题单独粘贴到 X 标题栏，正文 HTML 不含标题
 * - 第一张独立图片作封面，其余图片按 block_index 定位，从下往上插
 * - 代码块转引用块
 * - 表格 / Mermaid 在浏览器里转不了 PNG，降级为引用文本并明确警告
 * - `---` 分割线不进 HTML（X 会忽略 <hr>），只给出位置，用编辑器菜单插入
 * - 只产出格式，不自动发布
 *
 * 这里的 block_index 按「顶层块」计数：一个段落 / 标题 / 列表 / 引用 / 表格都算一块。
 * 所以渲染后要去掉 renderHtml 的外层 <section>，否则粘贴进 X 会多一层容器，
 * 后面的图片位置全部偏移。
 */

import type { Block, Doc, Inline } from '../core/ir'
import { blocksToText, collectImages, inlineText } from '../core/ir'
import { renderHtml } from '../core/html-inline'
import { charCount } from '../core/cjk'
import { doubanTheme } from '../themes/wechat'
import type { ConvertOptions, ExtraList, RenderOutput, StatItem } from './index'

interface PositionedImage {
  src: string
  alt: string
  /** 插在第 blockIndex 个顶层块之后（0 基） */
  blockIndex: number
  /** 前一个块的文字，调试和人工核对用 */
  afterText: string
}

interface DividerPosition {
  blockIndex: number
  afterText: string
}

/** 多行文本 → 引用块；行与行之间用 <br>，保留代码 / 表格的换行 */
function quoteBlock(text: string, raw: string): Block {
  const inline: Inline[] = []
  text.split('\n').forEach((line, i) => {
    if (i > 0) inline.push({ t: 'br' })
    if (line) inline.push({ t: 'text', v: line })
  })
  return { t: 'quote', children: [{ t: 'p', inline, raw: text }], raw }
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function isTitleHeading(b: Block, title: string): boolean {
  return b.t === 'heading' && normalize(inlineText(b.inline)) === normalize(title)
}

/**
 * 独立成段的图片：解析器有时保留成 `p` 里只有一个 img（而不是 `img` 块），
 * 这里统一认出来。带文字的段落不算，跟 skill 的「独立成行图片」规则一致。
 */
function standaloneImage(b: Block): { src: string; alt: string } | null {
  if (b.t === 'img') return { src: b.src, alt: b.alt }
  if (b.t === 'p' && b.inline.length === 1 && b.inline[0].t === 'img') {
    return { src: b.inline[0].src, alt: b.inline[0].alt }
  }
  return null
}

function afterTextOf(kept: Block[]): string {
  const prev = kept[kept.length - 1]
  if (!prev) return ''
  return normalize(blocksToText([prev])).slice(0, 80)
}

function slugOf(doc: Doc): string {
  return (doc.meta.slug || doc.meta.title || 'article').replace(/[\\/:*?"<>|\s]+/g, '-')
}

export function renderXArticle(doc: Doc, _opts: ConvertOptions): RenderOutput {
  const title = doc.meta.title.trim()
  const kept: Block[] = []
  const notes: string[] = []
  const warnings: string[] = []

  let cover: { src: string; alt: string } | null = null
  const contentImages: PositionedImage[] = []
  const dividers: DividerPosition[] = []
  let tables = 0
  let mermaid = 0
  let codeBlocks = 0
  let titleRemoved = false

  for (const b of doc.blocks) {
    // H1 在解析阶段被降成 H2；与标题重复的那一个要从正文里去掉，恢复 skill 的「H1 只作标题」
    if (!titleRemoved && kept.length === 0 && isTitleHeading(b, title)) {
      titleRemoved = true
      continue
    }

    const image = standaloneImage(b)
    if (image) {
      if (!cover) cover = image
      else {
        contentImages.push({
          src: image.src,
          alt: image.alt,
          blockIndex: kept.length,
          afterText: afterTextOf(kept),
        })
      }
      continue
    }

    if (b.t === 'hr') {
      dividers.push({ blockIndex: kept.length, afterText: afterTextOf(kept) })
      continue
    }

    if (b.t === 'code') {
      if (b.lang?.toLowerCase() === 'mermaid') mermaid++
      else codeBlocks++
      kept.push(quoteBlock(b.text, b.raw))
      continue
    }

    if (b.t === 'table') {
      tables++
      kept.push(quoteBlock(b.raw, b.raw))
      continue
    }

    kept.push(b)
  }

  const rendered = renderHtml(kept, {
    theme: doubanTheme,
    linkMode: 'inline',
    target: 'web',
    quoteTag: 'blockquote',
  })

  // 去掉外层 <section>：X 编辑器按顶层块计数，多一层容器会让 block_index 整体偏移
  const html = rendered.html
    .replace(/^<section[^>]*>/, '')
    .replace(/<\/section>\s*$/, '')

  const inlineImages = collectImages(kept).length

  if (titleRemoved) notes.push('与标题重复的 H1 已从正文移除，标题请在 X 标题栏单独粘贴')
  if (cover) notes.push(`首图作封面：${cover.src}`)
  else warnings.push('正文没有独立图片块，封面需在 X 编辑器里手动上传')

  if (dividers.length) {
    warnings.push(
      `有 ${dividers.length} 处分割线：需在 X 编辑器里用 Insert > Divider 插入，粘贴的 <hr> 会被忽略`,
    )
  }
  if (tables) {
    warnings.push(`有 ${tables} 个表格：X 编辑器不支持表格，已降级为引用文本；请手动转成 PNG 再替换`)
  }
  if (mermaid) {
    warnings.push(`有 ${mermaid} 个 Mermaid 图：浏览器里不能渲染，已保留源码；请手动导出 PNG 再插入`)
  }
  if (inlineImages) {
    warnings.push(`有 ${inlineImages} 张行内图片不在块位清单里，请手动插入`)
  }
  if (kept.some((b) => b.t === 'fn')) {
    warnings.push('正文含脚注：注释会被放到文末，图片块位可能随之后移，插图时请核对')
  }
  warnings.push('只保存草稿：发布台只产出格式，不会自动发布')

  const stats: StatItem[] = [
    { label: '标题', value: `${charCount(title)} 字` },
    { label: '正文', value: `${charCount(rendered.text)} 字` },
    { label: '封面', value: cover ? '1' : '0', level: cover ? 'ok' : 'warn' },
    { label: '内容图片', value: `${contentImages.length}` },
    { label: '分割线', value: `${dividers.length}` },
    { label: '表格', value: `${tables}`, level: tables ? 'warn' : undefined },
    { label: 'Mermaid', value: `${mermaid}`, level: mermaid ? 'warn' : undefined },
    { label: '代码块', value: `${codeBlocks}` },
  ]

  const extras: ExtraList[] = [{ title: '标题（粘贴到 X 标题栏）', items: [title] }]

  if (cover) {
    extras.push({ title: '封面图（先上传）', items: [cover.src] })
  }

  if (contentImages.length) {
    extras.push({
      title: '内容图片（从下往上插）',
      items: contentImages
        .map((img, i) => ({ img, i }))
        .sort((a, b) => b.img.blockIndex - a.img.blockIndex || b.i - a.i)
        .map(({ img }) => `第 ${img.blockIndex} 块之后（0 基）：${img.src}${img.alt ? `（${img.alt}）` : ''}`),
    })
  }

  if (dividers.length) {
    extras.push({
      title: '分割线（从下往上插）',
      items: dividers
        .map((d, i) => ({ d, i }))
        .sort((a, b) => b.d.blockIndex - a.d.blockIndex || b.i - a.i)
        .map(({ d }) => `第 ${d.blockIndex} 块之后（0 基）${d.afterText ? `：${d.afterText}` : ''}`),
    })
  }

  return {
    title,
    primary: html,
    html,
    text: rendered.text,
    format: 'html',
    copyMode: 'rich',
    warnings: [...warnings, ...notes],
    stats,
    extras,
    fileName: `${slugOf(doc)}-x-article.html`,
  }
}
