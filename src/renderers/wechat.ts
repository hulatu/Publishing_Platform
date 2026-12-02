/**
 * 微信公众号
 *
 * 四条硬约束：全局样式写外层 section 靠继承，正文只写差异以控制 HTML 体积；
 * 正文图可用自建图床外链，不提示逐张重传；未认证号的外链会失效，抽成文末参考；
 * 不能用 <pre>，代码改为逐行 section（移动端不支持横向滚动）。
 */

import type { Doc } from '../core/ir'
import { collectImages, collectLinks } from '../core/ir'
import { renderHtml } from '../core/html-inline'
import { charCount } from '../core/cjk'
import { getWechatTheme } from '../themes/wechat'
import { activeBlocks, buildTailHtml } from '../core/tail'
import type { ConvertOptions, RenderOutput } from './index'

export function renderWechat(doc: Doc, opts: ConvertOptions): RenderOutput {
  // 深色只在预览链路传入；复制 / 导出走默认亮色，避免把预览色带进产物。
  const theme = getWechatTheme(opts.wechatThemeId, opts.wechatThemeDark)
  const result = renderHtml(doc.blocks, {
    theme,
    linkMode: 'refs',
    target: 'wechat',
    refsTitle: '参考链接',
    fnTitle: '注释',
  })

  const images = collectImages(doc.blocks)
  const links = collectLinks(doc.blocks)
  const warnings: string[] = []

  // 文末三块拼在正文（含参考链接）之后：关注引导放最后是公众号的惯例
  const tail = opts.tail ? buildTailHtml(opts.tail, theme, opts.account ?? '') : null
  const html = tail?.html ? result.html + tail.html : result.html
  // 纯文本通道也要带上文末 —— 富文本那条一旦降级成纯文本，少了它整块内容就没了
  const text = tail?.text ? `${result.text}\n\n${tail.text}` : result.text
  // 字符数只作为「粘进去要传多大一坨」的参考
  const charTotal = [...html].length
  const bodyWords = charCount(result.text)
  const tailBlocks = opts.tail ? activeBlocks(opts.tail) : 0

  if (tail && tail.droppedLinks > 0) {
    warnings.push(
      `往期推荐有 ${tail.droppedLinks} 条链接不是公众号文章（mp.weixin.qq.com），粘贴后无法点击；可改成纯文本、二维码，或放到「阅读原文」。`,
    )
  }

  // 公众号文章链接会写成 <a>，粘贴后保留可点击；这个计数只做正反馈，不是待办
  const linkedNote =
    tail && tail.linkedCount > 0
      ? [`往期推荐 ${tail.linkedCount} 条公众号文章链接已写成可点击的超链接`]
      : []

  if (links.length > 0) {
    warnings.push(`${links.length} 个外链已抽成文末「参考链接」编号表（未认证号正文链接会失效）`)
  }

  return {
    primary: html,
    html,
    text,
    format: 'html',
    copyMode: 'rich',
    warnings: [...warnings, ...result.warnings],
    extras: linkedNote.length > 0 ? [{ title: '往期推荐链接', items: linkedNote }] : undefined,
    stats: [
      { label: '正文', value: `${bodyWords} 字` },
      { label: 'HTML', value: `${charTotal} 字符` },
      // 只是一个计数，不是待办：外链图在公众号里能正常显示，不需要重传
      { label: '图片', value: `${images.length} 张` },
      { label: '外链', value: `${links.length} 个已转文末` },
      // 和顶部「文末 2/3」小按钮同一口径，别一边写「2 块」一边写「2/3」
      { label: '文末', value: tailBlocks > 0 ? `${tailBlocks}/3` : '未启用' },
    ],
    fileName: `${doc.meta.slug || 'article'}.html`,
  }
}
