/**
 * 头条号
 *
 * 富文本编辑器 + 手动上传图片，用标准 HTML 标签。正文外链会被清掉，抽到文末
 * 「参考链接」；代码块只提示粘贴后检查格式。图片走外链，实测自建图床正常。
 */

import type { Doc } from '../core/ir'
import { collectImages, collectLinks } from '../core/ir'
import { renderHtml } from '../core/html-inline'
import { charCount } from '../core/cjk'
import { doubanTheme } from '../themes/wechat'
import type { ConvertOptions, RenderOutput } from './index'

export function renderToutiao(doc: Doc, _opts: ConvertOptions): RenderOutput {
  const result = renderHtml(doc.blocks, {
    theme: doubanTheme,
    linkMode: 'refs',
    target: 'web',
    refsTitle: '参考链接',
    fnTitle: '注释',
  })

  const images = collectImages(doc.blocks)
  const links = collectLinks(doc.blocks)
  const hasCode = doc.blocks.some((b) => b.t === 'code')

  const warnings: string[] = []
  if (hasCode) warnings.push('代码块在头条编辑器里会被清洗成普通文字')
  if (links.length > 0) {
    warnings.push(`${links.length} 个外链已抽成文末参考链接（正文外链会被清除）`)
  }

  return {
    primary: result.html,
    html: result.html,
    text: result.text,
    format: 'html',
    copyMode: 'rich',
    warnings: [
      ...warnings,
      '头条号粘贴后会把字号、行距、颜色全部归一化，这里排的样式只作参考',
      '正文里的外链会被清除，已抽成文末「参考链接」纯文本',
      ...result.warnings,
    ],
    stats: [
      { label: '正文', value: `${charCount(result.text)} 字` },
      { label: 'HTML', value: `${result.charCount} 字符` },
      { label: '图片', value: `${images.length} 张` },
      { label: '外链', value: `${links.length} 个转文末` },
    ],
    fileName: `${doc.meta.slug || 'article'}.html`,
  }
}
