/**
 * AI 编排回归：状态迁移 + 并发/限流队列
 *
 * 这两块是唯一没被其他检查覆盖的付费逻辑：
 * - 取消要还原上一版，被新任务顶掉不能误还原
 * - 失败必须把所有 running 收成 error，否则按钮永远停在「生成中」
 * - 并发 2；一旦有人撞 429，剩下的必须退回串行
 *
 * 用假 runner 和纯 reducer 跑，不联网、不开浏览器。
 */

import { ok, report } from './harness'
import {
  aiJobsReducer,
  initialAIJobsState,
  type AIJobsState,
} from '../src/ai/job-state'
import { REWRITE_CONCURRENCY, runRewriteQueue } from '../src/ai/job-queue'
import {
  emptyDigestState,
  type AIState,
  type DigestState,
  type MetaLabState,
} from '../src/ai/types'
import { rewriteIds } from '../src/ai/types'

/* ------------------------------------------------------------------ */
/* 1. 摘要状态                                                          */
/* ------------------------------------------------------------------ */

console.log('\n摘要状态：')

let s = initialAIJobsState()
ok(s.digest.status === 'idle' && s.platformStates.weibo.status === 'idle', '初始全部 idle')
ok(rewriteIds.every((id) => Boolean(s.platformStates[id])), '四个改写平台都有独立状态')

s = aiJobsReducer(s, { type: 'digest:start' })
ok(s.digest.status === 'running', '开始后 digest 是 running')
ok(s.digest.digest === null && s.digest.streaming === '', '开始时清掉上一版结果')

s = aiJobsReducer(s, { type: 'digest:stream', text: '半截摘要' })
ok(s.digest.status === 'running' && s.digest.streaming === '半截摘要', '流式文本写进 streaming')

const doneDigest: DigestState = {
  ...emptyDigestState,
  status: 'done',
  digest: { sections: [{ index: 0, heading: '一', summary: '摘要' }], oneLiner: '一句话' },
  providerLabel: 'deepseek',
}
s = aiJobsReducer(s, { type: 'digest:finish', state: doneDigest })
ok(s.digest.status === 'done' && s.digest.digest?.oneLiner === '一句话', '完成后落盘结果')

const beforeCancel = aiJobsReducer(s, { type: 'digest:start' })
const afterCancel = aiJobsReducer(beforeCancel, { type: 'cancel:generate' })
ok(afterCancel.digest.status === 'idle' && afterCancel.digest.streaming === '', '取消 running → idle')
ok(afterCancel.digest.digest === null, '取消不会凭空造出结果')
ok(aiJobsReducer(s, { type: 'cancel:generate' }) === s, '已完成的摘要不受取消影响')

const restored = aiJobsReducer(beforeCancel, { type: 'digest:restore', state: doneDigest })
ok(restored.digest === doneDigest, '取消时能还原上一版摘要')

s = aiJobsReducer(s, { type: 'digest:edit-summary', index: 0, summary: '手改摘要' })
ok(s.digest.digest?.sections[0].summary === '手改摘要', '手改第 0 节摘要')
s = aiJobsReducer(s, { type: 'digest:edit-one-liner', oneLiner: '手改一句话' })
ok(s.digest.digest?.oneLiner === '手改一句话', '手改全篇一句话')
ok(
  aiJobsReducer(initialAIJobsState(), { type: 'digest:edit-summary', index: 0, summary: 'x' }).digest
    .digest === null,
  '没有摘要时手改不崩溃、不造数据',
)

/* ------------------------------------------------------------------ */
/* 2. 平台状态                                                          */
/* ------------------------------------------------------------------ */

console.log('\n平台状态：')

let p = initialAIJobsState()
const otherBefore = p.platformStates.twitter
p = aiJobsReducer(p, { type: 'platform:start', id: 'xiaohongshu' })
ok(p.platformStates.xiaohongshu.status === 'running', '小红书开始生成')
ok(p.platformStates.twitter === otherBefore, '其他平台状态对象没被牵连')

p = aiJobsReducer(p, { type: 'platform:stream', id: 'xiaohongshu', text: '半截文案' })
ok(p.platformStates.xiaohongshu.streaming === '半截文案', '流式文本按平台隔离')

const xhsDone: AIState = {
  status: 'done',
  streaming: '',
  result: { xhs: { title: '标题', body: '正文', tags: [] } },
  error: null,
  fallback: false,
  retries: 0,
  providerLabel: 'deepseek',
}
p = aiJobsReducer(p, { type: 'platform:finish', id: 'xiaohongshu', state: xhsDone })
ok(p.platformStates.xiaohongshu.result?.xhs?.title === '标题', '平台结果落盘')

let allRunning = aiJobsReducer(p, { type: 'platform:start', id: 'twitter' })
allRunning = aiJobsReducer(allRunning, { type: 'cancel:generate' })
ok(allRunning.platformStates.twitter.status === 'idle', '取消把 running 的平台收成 idle')
ok(allRunning.platformStates.xiaohongshu.status === 'done', '取消不影响已完成的平台')
ok(
  aiJobsReducer(p, { type: 'platform:restore', id: 'twitter', state: xhsDone }).platformStates.twitter ===
    xhsDone,
  '取消时能还原上一版平台文案',
)

/* ------------------------------------------------------------------ */
/* 3. 标题实验室 + 失败兜底                                             */
/* ------------------------------------------------------------------ */

console.log('\n标题实验室与失败兜底：')

let m = initialAIJobsState()
m = aiJobsReducer(m, { type: 'meta:start' })
ok(m.metaLab.status === 'running', '标题实验室开始')
m = aiJobsReducer(m, { type: 'meta:stream', text: '标题候选' })
ok(m.metaLab.streaming === '标题候选', '标题实验室流式文本')
m = aiJobsReducer(m, { type: 'cancel:meta' })
ok(m.metaLab.status === 'idle' && m.metaLab.streaming === '', '取消标题实验室')
ok(aiJobsReducer(initialAIJobsState(), { type: 'cancel:meta' }).metaLab.status === 'idle', '空闲时取消无副作用')

const metaDone: MetaLabState = {
  status: 'done',
  streaming: '',
  result: { titles: [{ text: '候选', style: 'statement' }], tags: [] },
  error: null,
  fallback: false,
  retries: 0,
  providerLabel: 'deepseek',
}
m = aiJobsReducer(m, { type: 'meta:restore', state: metaDone })
ok(m.metaLab.result?.titles[0].text === '候选', '标题实验室能还原上一版')

let f = initialAIJobsState()
f = aiJobsReducer(f, { type: 'digest:start' })
f = aiJobsReducer(f, { type: 'platform:start', id: 'weibo' })
f = aiJobsReducer(f, { type: 'meta:start' })
f = aiJobsReducer(f, { type: 'failure', message: '浏览器扩展拦截了请求' })
ok(f.digest.status === 'error' && f.digest.error === '浏览器扩展拦截了请求', '失败收掉 running 的摘要')
ok(f.platformStates.weibo.status === 'error', '失败收掉 running 的平台')
ok(f.metaLab.status === 'error', '失败收掉 running 的标题实验室')
ok(
  aiJobsReducer(f, { type: 'failure', message: '再来一次' }) === f,
  '没有 running 时失败不产生新对象',
)

/* ------------------------------------------------------------------ */
/* 4. adopt / reset / tone                                             */
/* ------------------------------------------------------------------ */

console.log('\n整包接手与重置：')

let a = initialAIJobsState()
a = aiJobsReducer(a, { type: 'tone', tone: 'native' })
ok(a.tone === 'native', '语气可以切换')
const adopted: AIJobsState = {
  tone: 'light',
  digest: doneDigest,
  platformStates: { ...initialAIJobsState().platformStates, weibo: xhsDone },
  metaLab: metaDone,
}
a = aiJobsReducer(a, { type: 'adopt', next: adopted })
ok(a.tone === 'light' && a.digest === doneDigest && a.metaLab === metaDone, '打开草稿整包接手')
a = aiJobsReducer(a, { type: 'reset' })
ok(a.digest.digest === null && a.platformStates.weibo.status === 'idle' && a.metaLab.result === null, '重置清空 AI 产物')
ok(a.tone === 'light', '重置保留用户选择的语气')

/* ------------------------------------------------------------------ */
/* 5. 并发与限流队列                                                    */
/* ------------------------------------------------------------------ */

console.log('\n并发与限流队列：')

interface JobResult {
  id: string
  error?: string
}

/** 记录每个任务的起止时间和同时在跑的数量 */
function tracker() {
  const log: { id: string; start: number; end: number }[] = []
  let inFlight = 0
  let maxInFlight = 0
  return {
    log,
    max: () => maxInFlight,
    run: async (id: string, ms: number, error?: string): Promise<JobResult> => {
      const start = Date.now()
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, ms))
      inFlight--
      log.push({ id, start, end: Date.now() })
      return error ? { id, error } : { id }
    },
  }
}

const t1 = tracker()
const r1 = await runRewriteQueue({
  ids: ['a', 'b', 'c', 'd'],
  run: (id) => t1.run(id, 20),
  isThrottle: () => false,
})
ok(r1.started.length === 4, '四个平台都跑到')
ok(new Set(r1.started).size === 4, '没有重复派活')
ok(t1.max() === REWRITE_CONCURRENCY, `正常情况并发上限为 ${REWRITE_CONCURRENCY}`)
ok(t1.log.length === 4, '四个任务都收尾')

const t2 = tracker()
const r2 = await runRewriteQueue({
  ids: ['a', 'b', 'c', 'd'],
  run: (id) =>
    id === 'a'
      ? t2.run('a', 5, '429 触发限流')
      : t2.run(id, id === 'b' ? 30 : 5),
  isThrottle: (r) => /429|限流/.test(r.error ?? ''),
})
ok(r2.throttled, '识别出 429 限流')
ok(r2.started.length === 4, '限流后剩下的仍会跑完（只是改串行）')
const c = t2.log.find((x) => x.id === 'c')!
const d = t2.log.find((x) => x.id === 'd')!
const b = t2.log.find((x) => x.id === 'b')!
ok(!(c.start < d.end && d.start < c.end), '限流后 c、d 不再重叠（串行）')
ok(c.start >= b.end && d.start >= b.end, '串行收尾等手头的 b 跑完才开始')

const t3 = tracker()
let aborted = false
const r3 = await runRewriteQueue({
  ids: ['a', 'b', 'c', 'd'],
  run: async (id) => {
    const result = await t3.run(id, 10)
    if (id === 'a' || id === 'b') aborted = true
    return result
  },
  isThrottle: () => false,
  isAborted: () => aborted,
})
ok(r3.started.length === 2, '取消后不再派新活')
ok(!r3.started.includes('c') && !r3.started.includes('d'), '取消后 c、d 没开始')

let emptyCalls = 0
const r4 = await runRewriteQueue({
  ids: [],
  run: async () => {
    emptyCalls++
    return { id: 'x' }
  },
  isThrottle: () => false,
})
ok(emptyCalls === 0 && r4.started.length === 0, '空队列不启动任何 worker')

process.exit(report('AI 编排'))
