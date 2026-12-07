/**
 * 正文排版的 HtmlTheme
 *
 * `core/html-inline.ts` 已经能把 IR 的每种块渲染成带 inline style 的 HTML。
 * 这里只负责把卡片配色和画布度量翻译成它认识的那套 style map：
 * 字号、行高、层级、缩进、边框、图片上限都在这里定。
 *
 * 用 inline style 而不是 class，是为了让量页数的隐藏容器和最终导出的页面
 * 拿到完全相同的字符串 —— 两边只要共享 `renderHtml()` 的输出，排版就不会漂。
 */

import type { HtmlRenderOptions, HtmlTheme, StyleMap } from '../core/html-inline'
import type { CardTheme } from './themes'
import { fs, g, type Metrics } from './metrics'

const SERIF = '"Songti SC", "Source Han Serif SC", "Noto Serif CJK SC", Georgia, serif'
const SANS = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
const MONO = '"SF Mono", Menlo, Consolas, monospace'

export function flowHtmlTheme(theme: CardTheme, m: Metrics, bodyH: number): HtmlTheme {
  const p = (n: number) => `${n}px`
  const line = `${theme.line}`
  const imgMax = Math.max(140, Math.round(bodyH - 90))

  /**
   * 2026-12-07：正文图片与文字同宽，且一律块级。
   * 原来 width:auto 会按原图尺寸显示，小图缩在版心中间、和正文不齐；
   * 改成撑满一栏后，横图与段落左右边缘对齐。
   * 超高图由 max-height 兜住，object-fit: contain 保证不变形。
   */
  const imgStyle: StyleMap = {
    display: 'block',
    width: '100%',
    height: 'auto',
    'max-height': `${imgMax}px`,
    'object-fit': 'contain',
    margin: `0 0 ${p(g(m, 12))}`,
    'border-radius': '4px',
  }

  const listStyle: StyleMap = {
    margin: `0 0 ${p(g(m, 12))}`,
    'padding-left': '1.35em',
    'line-height': '1.85',
    color: theme.ink,
  }

  return {
    id: `flow-${theme.id}`,
    name: `${theme.name}正文`,
    root: {
      'font-family': SERIF,
      'font-size': p(fs(m, 14.5)),
      'line-height': '1.9',
      'letter-spacing': '0.01em',
      color: theme.ink,
      'word-break': 'break-word',
      'overflow-wrap': 'anywhere',
    },
    heading: {
      2: {
        'font-family': SERIF,
        'font-size': p(fs(m, 25)),
        'line-height': '1.35',
        'font-weight': '700',
        'letter-spacing': '0.01em',
        color: theme.ink,
        margin: `0 0 ${p(g(m, 14))}`,
        'padding-left': p(g(m, 12)),
        'border-left': `3px solid ${theme.accent}`,
      },
      3: {
        'font-family': SERIF,
        'font-size': p(fs(m, 18)),
        'line-height': '1.45',
        'font-weight': '700',
        color: theme.ink,
        margin: `${p(g(m, 20))} 0 ${p(g(m, 8))}`,
      },
      4: {
        'font-family': SANS,
        'font-size': p(fs(m, 15.5)),
        'line-height': '1.5',
        'font-weight': '700',
        color: theme.accent,
        margin: `${p(g(m, 14))} 0 ${p(g(m, 6))}`,
      },
    },
    p: {
      margin: `0 0 ${p(g(m, 12))}`,
      'line-height': '1.9',
      /* 左对齐：与公众号主题同一口径。图文正文是多栏流，栏底被截断的
         行仍会被 justify 撑满，换行点不同时字距忽宽忽窄；中文没有单词
         边界，无法靠词间距吸收这些差异，只能整体退到左对齐。 */
      'text-align': 'left',
    },
    strong: { 'font-weight': '650' },
    em: { 'font-style': 'italic' },
    del: { 'text-decoration': 'line-through', color: theme.muted },
    inlineCode: {
      'font-family': MONO,
      'font-size': '0.88em',
      background: theme.tint,
      color: theme.ink,
      padding: '1px 4px',
      'border-radius': '3px',
    },
    link: {
      color: theme.accent,
      'text-decoration': 'underline',
      'text-underline-offset': '2px',
    },
    linkMark: {
      color: theme.accent,
      'font-family': SANS,
      'font-size': '0.72em',
      'font-weight': '600',
    },
    imgBlock: imgStyle,
    /* 段落内的图片也按块级、整栏宽处理。
       典型写法是 `![截图](x)` 下一行紧跟 `[链接](y)`：Markdown 里两者仍在
       同一段，图片若是 inline，链接就会挤在图片右边（周刊里的「Dia 浏览器」
       就是这样）。display:block 让图片独占一行，后面的文字自然落到下一行。 */
    imgInline: imgStyle,
    caption: {
      'text-align': 'center',
      'font-size': p(fs(m, 11.5)),
      color: theme.muted,
      'line-height': '1.7',
      margin: `${p(g(m, 6))} 0 ${p(g(m, 14))}`,
    },
    quote: {
      margin: `0 0 ${p(g(m, 14))}`,
      padding: `${p(g(m, 10))} ${p(g(m, 12))}`,
      'border-left': `3px solid ${theme.accent}`,
      background: theme.tint,
      color: theme.ink,
      'border-radius': '0 4px 4px 0',
    },
    quoteP: {
      margin: `0 0 ${p(g(m, 6))}`,
      'line-height': '1.85',
    },
    list: listStyle,
    listItem: { margin: `0 0 ${p(g(m, 5))}` },
    codeBlock: {
      'font-family': MONO,
      'font-size': p(fs(m, 12)),
      'line-height': '1.65',
      color: theme.ink,
      background: theme.tint,
      padding: `${p(g(m, 10))} ${p(g(m, 12))}`,
      'border-radius': '5px',
      margin: `0 0 ${p(g(m, 12))}`,
      'white-space': 'pre-wrap',
      'word-break': 'break-word',
      'overflow-wrap': 'anywhere',
    },
    codeLine: { 'font-family': MONO },
    table: {
      width: '100%',
      'border-collapse': 'collapse',
      'table-layout': 'fixed',
      'font-size': p(fs(m, 12.5)),
      'line-height': '1.6',
      margin: `0 0 ${p(g(m, 12))}`,
      'word-break': 'break-word',
    },
    th: {
      background: theme.tint,
      border: `1px solid ${line}`,
      padding: `${p(g(m, 5))} ${p(g(m, 6))}`,
      'text-align': 'left',
      'font-weight': '600',
      'vertical-align': 'top',
    },
    td: {
      border: `1px solid ${line}`,
      padding: `${p(g(m, 5))} ${p(g(m, 6))}`,
      'vertical-align': 'top',
    },
    hr: {
      border: 'none',
      'border-top': `1px solid ${line}`,
      margin: `${p(g(m, 18))} 0`,
    },
    refsTitle: { 'font-size': p(fs(m, 13)), 'font-weight': '600', color: theme.muted },
    refsItem: { 'font-size': p(fs(m, 11.5)), color: theme.muted, 'line-height': '1.7' },
    fnTitle: {
      'font-size': p(fs(m, 13)),
      'font-weight': '600',
      color: theme.muted,
      margin: `${p(g(m, 18))} 0 ${p(g(m, 6))}`,
    },
    fnItem: {
      'font-size': p(fs(m, 11.5)),
      color: theme.muted,
      'line-height': '1.7',
      margin: `0 0 ${p(g(m, 4))}`,
    },
  }
}

/** 图文分页统一的渲染选项：标准 HTML 标签 + 保留链接 + 图注跟图 */
export function flowHtmlOptions(
  theme: CardTheme,
  m: Metrics,
  bodyH: number,
  extra?: Pick<HtmlRenderOptions, 'fnNumbers' | 'footnoteOrder'>,
): HtmlRenderOptions {
  return {
    theme: flowHtmlTheme(theme, m, bodyH),
    linkMode: 'inline',
    target: 'web',
    figureImages: true,
    // 正文页只放图片，不再把 alt 渲染成图注
    imageCaptions: false,
    quoteTag: 'blockquote',
    fnTitle: '注释',
    fnNumbers: extra?.fnNumbers,
    footnoteOrder: extra?.footnoteOrder,
  }
}
