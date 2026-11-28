/**
 * 推特长文格式回归
 *
 * 守的是 x-article-publisher-skill 那套约定的落点：
 * 标题不进正文、首图作封面、内容图按顶层块位、代码块转引用、
 * 分割线不进 HTML、表格 / Mermaid 明确降级并警告、只存草稿。
 * 顺带测 thread 的编号与原文链接拼接。
 */

import { ok, report } from './harness'
import { parseArticle } from '../src/core/parse'
import { renderXArticle } from '../src/renderers/x-article'
import { finalThread, findThreadMeta, threadCopyText, tweetCopyText } from '../src/core/thread'

const SRC = `---
title: "测试：推特长文格式"
slug: "x-article-fixture"
url: "https://hulatu.com/posts/x-article/"
---

# 测试：推特长文格式

首段文字。

![封面](https://img.example.com/cover.jpg)

## 小节一

内容一。

![插图一](https://img.example.com/one.jpg)

---

## 表格

| 列 | 值 |
| --- | --- |
| 甲 | 1 |

## 代码

\`\`\`mermaid
graph TD; A-->B
\`\`\`

\`\`\`ts
const a = 1
\`\`\`

![插图二](https://img.example.com/two.jpg)

结尾。
`

const doc = parseArticle({ source: SRC, fileName: 'x-article-fixture.md' })
const out = renderXArticle(doc, {
  wechatThemeId: 'plain',
})

console.log('推特长文：')

ok(out.title === '测试：推特长文格式', `标题取 front matter（实际：${out.title}）`)
ok(!out.html.includes('测试：推特长文格式'), '标题已从正文 HTML 移除')
ok(out.format === 'html' && out.copyMode === 'rich', '走富文本复制')
ok(!out.html.includes('<img'), '封面与内容图都不在 HTML 里（按块位另插）')
ok(!out.html.includes('<hr'), '分割线不进 HTML（需用编辑器菜单插）')
ok(!out.html.includes('<pre'), '代码块已转成引用，不出现 <pre>')
ok(!/^<section/.test(out.html), '外层 <section> 已剥掉，块位与粘贴结构一致')

const balanced = (html: string, tag: string) =>
  (html.match(new RegExp(`<${tag}[\\s>]`, 'g')) ?? []).length ===
  (html.match(new RegExp(`</${tag}>`, 'g')) ?? []).length

ok(balanced(out.html, 'blockquote'), 'blockquote 配平')
ok(balanced(out.html, 'section'), 'section 配平')
ok((out.html.match(/<blockquote[\s>]/g) ?? []).length === 3, '表格 + Mermaid + 普通代码共 3 个引用块')

ok(out.text.includes('内容一') && !out.text.includes('封面'), '纯文本只含正文')

const cover = out.extras?.find((e) => e.title.includes('封面'))
ok(Boolean(cover?.items.some((i) => i.includes('cover.jpg'))), '首图作封面')

const content = out.extras?.find((e) => e.title.includes('内容图片'))
ok(Boolean(content?.items.length === 2), `内容图片 2 张（实际：${content?.items.length ?? 0}）`)
ok(Boolean(content?.items[0]?.includes('two.jpg') && content.items[0].includes('第 8 块之后')), '从下往上排：插图二在前，块位 8')
ok(Boolean(content?.items[1]?.includes('one.jpg') && content.items[1].includes('第 3 块之后')), '插图一块位 3')

const divider = out.extras?.find((e) => e.title.includes('分割线'))
ok(Boolean(divider?.items.some((i) => i.includes('第 3 块之后'))), '分割线位置正确')

ok(out.warnings.some((w) => w.includes('分割线')), '提示分割线需用菜单插')
ok(out.warnings.some((w) => w.includes('表格')), '提示表格需转 PNG')
ok(out.warnings.some((w) => w.includes('Mermaid')), '提示 Mermaid 需导出 PNG')
ok(out.warnings.some((w) => w.includes('草稿')), '提示只存草稿')

const stat = (label: string) => out.stats.find((s) => s.label === label)?.value
ok(stat('封面') === '1', '统计：封面 1')
ok(stat('内容图片') === '2', '统计：内容图片 2')
ok(stat('分割线') === '1', '统计：分割线 1')
ok(stat('表格') === '1', '统计：表格 1')
ok(stat('Mermaid') === '1', '统计：Mermaid 1')
ok(out.fileName === 'x-article-fixture-x-article.html', `文件名取 slug（实际：${out.fileName}）`)

/* ---------------- thread 拼接 ---------------- */

console.log('\n推特 thread：')

const url = 'https://hulatu.com/posts/thread/'
const tweets = finalThread(['第一条', '第二条'], url)
ok(tweets.length === 2 && tweets[1].endsWith(url), '原文链接追加到末条')
ok(threadCopyText(['第一条', '第二条'], { sourceUrl: url }).includes(`2/2 第二条\n\n${url}`), '完整 thread 末条带链接')
ok(!threadCopyText(['第一条', '第二条'], { numbered: false, sourceUrl: url }).startsWith('1/2'), '纯文本模式不带编号')
ok(tweetCopyText('正文', 0, 3) === '1/3 正文', '单条编号格式正确')

const crowded = finalThread(['引子', '字'.repeat(130)], url)
ok(crowded.length === 3 && crowded[2] === `原文：${url}`, '末条塞不下链接时另起一条')

const already = finalThread([`原文见 ${url}`], url)
ok(already.length === 1 && already[0] === `原文见 ${url}`, '已有链接不重复追加')

ok(finalThread(['第一条'], '/posts/thread/')[0] === '第一条', '相对路径不追加')

ok(findThreadMeta(['往下看，后面更精彩']).includes('往下看'), '识别元话语「往下看」')
ok(findThreadMeta(['这是正文']).length === 0, '普通正文不误判')

process.exit(report('推特长文'))
