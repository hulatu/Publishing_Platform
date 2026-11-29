/**
 * 把会变的数字写进 README。2026-11-29 新增。
 *
 * 为什么需要它：平台增删、主题新增、常见问题补充、fixtures 变多之后，
 * README 里手写的「N 个平台」「N 套主题」「N 条常见问题」「N 篇文章」
 * 会一个个过期，而且没人会记得同步。数字一错，读者对整份文档的信任就没了。
 *
 * 约定：**会随代码 / 内容变化的数字只出现在自动区块和徽章里**，正文不手写。
 *   · README.md 的 `<!-- stats:begin -->` … `<!-- stats:end -->`
 *   · README.md 顶部「平台」徽章的 message
 *
 * 单一真值：
 *   · 平台数量   ← src/renderers 的 convertPlatforms / rewritePlatforms / cardPlatform
 *   · 主题数量   ← src/themes/wechat.ts 的 wechatThemes（doubanTheme 不进选择器，不算）
 *   · 常见问题   ← USAGE.md「## 常见问题」下的三级标题数
 *   · fixtures   ← scripts/fixtures/*.md
 *   · 真实文章   ← ~/Blog/content/posts（本机才有；CI 里保留 README 里的旧值）
 *
 * 用法：
 *   npm run stats           # 更新 README（没变化就一个字节都不写）
 *   npm run stats:check     # 只检查，过期退出码 1（CI 用）
 *
 * ⚠️ 区块里整段重写，别在标记之间手改，改了也会被覆盖。
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cardPlatform, convertPlatforms, rewritePlatforms } from '../src/renderers'
import { wechatThemes } from '../src/themes/wechat'

const ROOT = process.cwd()
const README = join(ROOT, 'README.md')
const USAGE = join(ROOT, 'USAGE.md')
const FIXTURES = join(ROOT, 'scripts', 'fixtures')
const BLOG_POSTS = join(homedir(), 'Blog', 'content', 'posts')

const BEGIN = '<!-- stats:begin（scripts/sync-readme-stats.ts 自动生成，别手改） -->'
const END = '<!-- stats:end -->'
const BLOCK_RE = /<!-- stats:begin[^>]*-->\n.*?\n<!-- stats:end -->/s

interface Stats {
  convert: number
  rewrite: number
  cards: number
  themes: number
  faq: number
  fixtures: number
  posts: number | null
}

function mdCount(dir: string): number {
  if (!existsSync(dir)) return 0
  return readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('_')).length
}

function faqCount(): number {
  const lines = readFileSync(USAGE, 'utf8').split('\n')
  let inside = false
  let n = 0
  for (const line of lines) {
    if (/^##\s/.test(line)) {
      if (inside) break
      inside = line.includes('常见问题')
      continue
    }
    if (inside && /^###\s/.test(line)) n++
  }
  return n
}

function collect(): Stats {
  return {
    convert: convertPlatforms.length,
    rewrite: rewritePlatforms.length,
    cards: cardPlatform ? 1 : 0,
    themes: wechatThemes.length,
    faq: faqCount(),
    fixtures: mdCount(FIXTURES),
    posts: existsSync(BLOG_POSTS) ? mdCount(BLOG_POSTS) : null,
  }
}

/** 从旧区块里取「回归样本」那一行，CI 里没有 ~/Blog 时沿用 */
function oldSampleCell(text: string): string | null {
  const m = BLOCK_RE.exec(text)
  if (!m) return null
  const row = m[0].split('\n').find((line) => line.startsWith('| 回归样本 |'))
  return row ? row.replace(/^\| 回归样本 \| /, '').replace(/ \|$/, '') : null
}

function render(s: Stats, oldSample: string | null): string {
  const total = s.convert + s.rewrite
  const sample = s.posts === null
    ? (oldSample ?? '本机真实文章（CI 跳过） / 仓库 fixtures —')
    : `本机真实文章 **${s.posts}** 篇 / 仓库 fixtures **${s.fixtures}** 篇`
  return [
    BEGIN,
    '当前规模：',
    '',
    '| 项 | 当前值 |',
    '| --- | --- |',
    `| 平台 | **${total}** 个：直接转换 ${s.convert} + AI 改写 ${s.rewrite}${s.cards ? '，另有配图卡片工坊' : ''} |`,
    `| 公众号主题 | **${s.themes}** 套 |`,
    `| 常见问题 | **${s.faq}** 条（[USAGE.md](USAGE.md)） |`,
    `| 回归样本 | ${sample} |`,
    END,
  ].join('\n')
}

export function updatedReadme(text: string, s: Stats): string {
  const block = render(s, oldSampleCell(text))
  let next = BLOCK_RE.test(text)
    ? text.replace(BLOCK_RE, () => block)
    : text.replace('## 📑 目录', `${block}\n\n## 📑 目录`)
  // 顶部「平台」徽章：只改 label 是「平台」的那一枚
  next = next.replace(/(label=%E5%B9%B3%E5%8F%B0&message=)\d+/, (_m, p: string) => `${p}${s.convert + s.rewrite}`)
  return next
}

function main(): number {
  const check = process.argv.includes('--check')
  const s = collect()
  const text = readFileSync(README, 'utf8')
  const next = updatedReadme(text, s)
  const changed = next !== text
  const total = s.convert + s.rewrite

  if (check) {
    if (changed) {
      console.error(`README 统计过期了。跑一次 npm run stats。`)
      console.error(`  平台 ${total}（转换 ${s.convert} / 改写 ${s.rewrite}）· 主题 ${s.themes} · 常见问题 ${s.faq} · fixtures ${s.fixtures}` +
        (s.posts === null ? ' · 本机文章目录不存在，保留旧值' : ` · 本机文章 ${s.posts}`))
      return 1
    }
    console.log('README 统计是最新的')
    return 0
  }

  if (!changed) {
    console.log('README 统计没有变化')
    return 0
  }
  writeFileSync(README, next, 'utf8')
  console.log(`README 统计已更新：平台 ${total}（转换 ${s.convert} / 改写 ${s.rewrite}）· 主题 ${s.themes} · 常见问题 ${s.faq} · fixtures ${s.fixtures}` +
    (s.posts === null ? '（本机文章目录不存在，沿用旧值）' : ` · 本机文章 ${s.posts}`))
  return 0
}

process.exit(main())
