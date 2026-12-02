/**
 * 回归检查的统一入口
 *
 * 检查清单就是下面的 CHECKS 数组；命令行参数按名字过滤：
 *   npm run check / npm run check -- cards / npm run check -- img
 * 每个检查跑独立子进程：脚本大量使用 process.exit，隔离后一个崩了不影响其他；
 * 跑完统一报总账，一次看到所有失败项。
 */

import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** 新增检查只要往这里加一行 */
const CHECKS = [
  'parse',
  'roundtrip',
  'captions',
  'digest',
  'themes',
  'darkmode',
  'cards',
  'cardstore',
  'ledger',
  'compliance',
  'titles',
  'tail',
  'aiexport',
  'backup',
  'platforms',
  'xarticle',
  'drafts',
  'review',
  'network',
  'imgproxy',
  'imgaudit',
  'imgexport',
  'cover',
  'contrast',
  'spacing',
  'paper',
] as const

/**
 * 打包产物目录。
 *
 * 只清这个子目录，不动 `.tmp/` 本身：那里还躺着开发时截的图（home.png / mobile.png），
 * 而且这个 runner 自己就是被打包到 `.tmp/run-checks.mjs` 再执行的 —— 删掉整个
 * `.tmp` 等于在跑的时候把自己的文件删了。
 */
const OUT_DIR = '.tmp/checks'

async function main(): Promise<void> {
  const filters = process.argv.slice(2).filter((arg) => !arg.startsWith('-'))
  const selected =
    filters.length === 0 ? [...CHECKS] : CHECKS.filter((name) => filters.some((f) => name.includes(f)))

  if (selected.length === 0) {
    console.error(`没有匹配的检查：${filters.join('、')}`)
    console.error(`可用：${CHECKS.join('、')}`)
    process.exit(1)
  }

  rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })

  // 先一次性全部打包：避免「跑了一半才发现某个脚本编译不过」
  await build({
    entryPoints: selected.map((name) => `scripts/check-${name}.ts`),
    outdir: OUT_DIR,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  })

  const failed: string[] = []
  for (const name of selected) {
    console.log(`\n──────── ${name} ────────`)
    const run = spawnSync(process.execPath, [join(OUT_DIR, `check-${name}.mjs`)], {
      stdio: 'inherit',
    })
    if (run.status !== 0) failed.push(name)
  }

  const passed = selected.length - failed.length
  console.log(`\n════════ ${passed}/${selected.length} 通过 ════════`)
  if (failed.length > 0) {
    console.error(`失败：${failed.join('、')}`)
    process.exit(1)
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
