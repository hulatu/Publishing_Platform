/**
 * 改写平台队列（纯调度）
 *
 * 并发 2 是上限不是目标：同一个 Key 同时打四个请求很容易撞限流。
 * 一旦有一批里出现 429，立刻停止派新活，等手头这一两个收尾后，
 * 剩下的全部串行 —— 把「限流」打成「封禁」的代价太高。
 *
 * 这个模块不关心改写结果长什么样，只通过 `isThrottle` 知道「这批里有没限流」。
 * 测试用假 runner 就能量出真实并发、限流后的串行和取消行为
 * （scripts/check-aijobs.ts），不需要浏览器或大模型。
 */

export const REWRITE_CONCURRENCY = 2

export interface RewriteQueueOptions<T, R> {
  ids: readonly T[]
  /** 跑一个 id；返回 null 表示被取消 / 没有结果 */
  run: (id: T) => Promise<R | null>
  /** 这次结果是不是「撞限流了」 */
  isThrottle: (result: R) => boolean
  /** 用户取消，或被新任务顶掉 */
  isAborted?: () => boolean
  /** 默认 2；测试会传 1 验证纯串行 */
  concurrency?: number
}

export interface RewriteQueueResult<T> {
  /** 是否有人撞上限流（调用方目前不用，留给日志与测试） */
  throttled: boolean
  /** 实际开始过的 id，按开始顺序 */
  started: T[]
}

export async function runRewriteQueue<T, R>(
  options: RewriteQueueOptions<T, R>,
): Promise<RewriteQueueResult<T>> {
  const queue = [...options.ids]
  const limit = Math.max(1, options.concurrency ?? REWRITE_CONCURRENCY)
  const started: T[] = []
  const aborted = () => options.isAborted?.() ?? false
  let cursor = 0
  let throttled = false

  const worker = async (): Promise<void> => {
    for (;;) {
      // 取消 / 限流后不再派新活；已经在跑的会在自己的 run 里收尾
      if (throttled || aborted()) return
      if (cursor >= queue.length) return
      const id = queue[cursor++]
      started.push(id)
      const result = await options.run(id)
      if (result !== null && options.isThrottle(result)) throttled = true
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, () => worker()),
  )

  // 有人撞限流：剩下的串行收尾。串行阶段不再开启第二个 worker，
  // 即使再次 429 也只是继续一个一个跑。
  if (throttled && !aborted()) {
    while (cursor < queue.length) {
      if (aborted()) break
      const id = queue[cursor++]
      started.push(id)
      await options.run(id)
    }
  }

  return { throttled, started }
}
