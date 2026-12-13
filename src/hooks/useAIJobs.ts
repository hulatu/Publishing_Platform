/**
 * AI 编排
 *
 * 三段流水线的状态、并发 2、取消语义与异常兜底。这是唯一没有测试覆盖的付费逻辑：
 * 取消要还原上一版，被新任务顶掉不能误还原；撞 429 立刻退回串行。
 *
 * 状态迁移在 `ai/job-state.ts`（纯 reducer），并发/限流调度在 `ai/job-queue.ts`
 * （纯队列），两者都有 Node 回归（scripts/check-aijobs.ts）。这里只留
 * AbortController 的身份判断、网络调用和 UI 提示。
 */

import { useCallback, useEffect, useReducer, useRef } from 'react'
import type { Doc } from '../core/ir'
import type { ArticleSection } from '../core/sections'
import {
  initialAIJobsState,
  aiJobsReducer,
  type AIAdopted,
  type AIJobsState,
} from '../ai/job-state'
import { runRewriteQueue } from '../ai/job-queue'
import {
  isRewriteId,
  rewriteIds,
  type AIState,
  type DigestSet,
  type DigestState,
  type MetaLabState,
  type PlatformAIStates,
  type RewriteId,
  type RewriteTone,
} from '../ai/types'

type Notify = (text: string, kind?: 'info' | 'success' | 'error') => void

interface Options {
  doc: Doc | null
  sections: ArticleSection[]
  /** 当前停在哪个平台。generateCurrent 只生成这一个 */
  platform: string
  toast: Notify
}

/**
 * 管线模块按需加载。
 *
 * 首屏只需要「能不能用 AI」和设置项；prompts / schemas / fallback / 流水线
 * 加起来约 15 KB gzip，只有真的点「生成」才用得上。模块级缓存和 parse 一样，
 * 整个会话只加载一次；离线时 import 失败会被 failJob 收成错误状态。
 */
type PipelineModule = typeof import('../ai/pipeline')
type MetaLabModule = typeof import('../ai/meta-lab')

let pipelinePromise: Promise<PipelineModule> | null = null
let metaLabPromise: Promise<MetaLabModule> | null = null

function loadPipeline(): Promise<PipelineModule> {
  pipelinePromise ??= import('../ai/pipeline')
  return pipelinePromise
}

function loadMetaLab(): Promise<MetaLabModule> {
  metaLabPromise ??= import('../ai/meta-lab')
  return metaLabPromise
}

export interface AIJobs {
  tone: RewriteTone
  digest: DigestState
  platformStates: PlatformAIStates
  metaLab: MetaLabState
  setTone: (tone: RewriteTone) => void

  /** 导入 / 打开草稿时整包接手（四件套总是一起换，分开设容易漏一个） */
  adopt: (next: AIAdopted) => void
  /** 换了一篇正文结构对不上的文章：清空 AI 产物，不动 tone */
  reset: () => void

  generateDigest: () => Promise<void>
  generateCurrent: () => Promise<void>
  generateAll: () => Promise<void>
  cancelGenerate: () => void
  generateMetaLab: () => Promise<void>
  cancelMetaLab: () => void

  /** 摘要里的两条手动修改。改完要重新落盘，所以走 state 而不是就地改对象 */
  editSummary: (index: number, summary: string) => void
  editOneLiner: (oneLiner: string) => void
}

export function useAIJobs({ doc, sections, platform, toast }: Options): AIJobs {
  const [state, dispatch] = useReducer(aiJobsReducer, undefined, initialAIJobsState)
  const { tone, digest, platformStates, metaLab } = state

  const abortRef = useRef<AbortController | null>(null)

  /**
   * 本帧的 AI 状态快照。
   *
   * 中断时流水线返回的是「空状态」，直接落盘会让用户按一下「停止」
   * 就把已经花钱生成好的摘要 / 文案一起抹掉 —— 所以取消时要用它还原上一版。
   */
  const aiSnapshot = useRef<AIJobsState>(state)
  aiSnapshot.current = state

  const startJob = useCallback(() => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    return controller
  }, [])

  /**
   * 这次中断是不是「用户按了停止」。
   *
   * 被新任务顶掉时 abortRef 已经指向新任务，那种情况不能还原 ——
   * 否则旧任务收尾时会把新任务刚写进去的「生成中」状态盖回去。
   */
  const isUserAbort = useCallback((controller: AbortController) => {
    return controller.signal.aborted && abortRef.current === controller
  }, [])

  /**
   * 意料之外的异常兜底。
   *
   * 流水线内部已经把能处理的错误都转成状态了，走到这里说明是真没料到的
   * （prompt 拼装抛错、浏览器扩展拦截之类）。必须把 running 收掉，
   * 否则按钮永远停在「生成中」，用户只能刷新页面。
   */
  const failJob = useCallback(
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      dispatch({ type: 'failure', message })
      toast(`生成失败：${message}`, 'error')
    },
    [toast],
  )

  /**
   * Stage 1 本身。取消时返回 null 并且不写状态 ——
   * 「被取消」和「失败」是两件完全不同的事，不能都弹一条红字。
   */
  const runDigestStage = useCallback(
    async (controller: AbortController): Promise<DigestState | null> => {
      if (!doc) return null
      const prev = aiSnapshot.current.digest
      dispatch({ type: 'digest:start' })

      const { runDigest } = await loadPipeline()
      const out = await runDigest(doc, sections, tone, controller.signal, {
        onStream: (text) => dispatch({ type: 'digest:stream', text }),
      })

      if (controller.signal.aborted) {
        if (isUserAbort(controller)) dispatch({ type: 'digest:restore', state: prev })
        return null
      }

      dispatch({ type: 'digest:finish', state: out.state })
      return out.state
    },
    [doc, sections, tone, isUserAbort],
  )

  /** Stage 1：逐节摘要（用户显式点「生成摘要 / 重新摘要」） */
  const generateDigest = useCallback(async () => {
    if (!doc || sections.length === 0) {
      toast('没有可切分的正文', 'error')
      return
    }
    const controller = startJob()
    try {
      const jobState = await runDigestStage(controller)
      if (!jobState) return
      if (jobState.error) {
        toast(jobState.error, jobState.fallback ? 'info' : 'error')
      }
    } catch (err) {
      failJob(err)
    }
  }, [doc, sections.length, startJob, runDigestStage, failJob, toast])

  /** 有摘要就直接用，没有才跑 Stage 1。返回 null 表示被取消或失败（已提示过） */
  const ensureDigest = useCallback(
    async (controller: AbortController): Promise<DigestSet | null> => {
      if (digest.digest) return digest.digest
      const jobState = await runDigestStage(controller)
      // 取消不是失败，别在这里再补一条「摘要生成失败」
      if (controller.signal.aborted) return null
      if (!jobState?.digest) {
        toast(jobState?.error ?? '摘要生成失败', 'error')
        return null
      }
      return jobState.digest
    },
    [digest.digest, runDigestStage, toast],
  )

  const setOnePlatform = useCallback((id: RewriteId, next: AIState) => {
    dispatch({ type: 'platform:finish', id, state: next })
  }, [])

  /** Stage 2：单个平台。取消时把上一版文案放回去，并返回 null */
  const runOnePlatform = useCallback(
    async (id: RewriteId, dg: DigestSet, controller: AbortController): Promise<AIState | null> => {
      if (!doc) return null
      const prev = aiSnapshot.current.platformStates[id]
      dispatch({ type: 'platform:start', id })

      const { runPlatform } = await loadPipeline()
      const out = await runPlatform(id, doc, dg, tone, controller.signal, {
        onStream: (text) => dispatch({ type: 'platform:stream', id, text }),
      })

      if (controller.signal.aborted) {
        // 「重新生成」跑到一半点停止，上一版不该跟着消失
        if (isUserAbort(controller)) dispatch({ type: 'platform:restore', id, state: prev })
        return null
      }

      setOnePlatform(id, out.state)
      return out.state
    },
    [doc, tone, setOnePlatform, isUserAbort],
  )

  /** 生成当前平台：缺摘要就先跑 Stage 1 */
  const generateCurrent = useCallback(async () => {
    if (!doc || !isRewriteId(platform)) return
    const controller = startJob()
    try {
      const dg = await ensureDigest(controller)
      if (!dg) return

      const jobState = await runOnePlatform(platform, dg, controller)
      if (!jobState) return
      if (jobState.error) toast(jobState.error, jobState.fallback ? 'info' : 'error')
      else if (jobState.fallback) toast('已用本地组装生成（未调用大模型）')
    } catch (err) {
      failJob(err)
    }
  }, [doc, platform, startJob, ensureDigest, runOnePlatform, failJob, toast])

  /** 生成全部改写平台 */
  const generateAll = useCallback(async () => {
    if (!doc) return
    const controller = startJob()

    try {
      const dg = await ensureDigest(controller)
      if (!dg) return

      // 并发 2；撞上 429 后剩下的自动退回串行。调度细节见 ai/job-queue.ts。
      await runRewriteQueue({
        ids: rewriteIds,
        run: (id) => runOnePlatform(id, dg, controller),
        isThrottle: (st) => Boolean(st.error && /429|限流/.test(st.error)),
        isAborted: () => controller.signal.aborted,
      })

      if (controller.signal.aborted) return
    } catch (err) {
      failJob(err)
    }
  }, [doc, startJob, ensureDigest, runOnePlatform, failJob])

  const cancelGenerate = useCallback(() => {
    abortRef.current?.abort()
    dispatch({ type: 'cancel:generate' })
  }, [])

  const generateMetaLab = useCallback(async () => {
    if (!doc) return
    const controller = startJob()
    const prev = aiSnapshot.current.metaLab
    dispatch({ type: 'meta:start' })

    try {
      const { runMetaLab } = await loadMetaLab()
      const out = await runMetaLab(doc, digest.digest, sections, controller.signal, {
        onStream: (text) => dispatch({ type: 'meta:stream', text }),
      })

      if (controller.signal.aborted) {
        if (isUserAbort(controller)) dispatch({ type: 'meta:restore', state: prev })
        return
      }

      dispatch({ type: 'meta:finish', state: out.state })
      if (out.state.error) toast(out.state.error, out.state.fallback ? 'info' : 'error')
    } catch (err) {
      failJob(err)
    }
  }, [doc, digest.digest, sections, startJob, isUserAbort, failJob, toast])

  const cancelMetaLab = useCallback(() => {
    abortRef.current?.abort()
    dispatch({ type: 'cancel:meta' })
  }, [])

  const editSummary = useCallback((index: number, summary: string) => {
    dispatch({ type: 'digest:edit-summary', index, summary })
  }, [])

  const editOneLiner = useCallback((oneLiner: string) => {
    dispatch({ type: 'digest:edit-one-liner', oneLiner })
  }, [])

  const adopt = useCallback((next: AIAdopted) => {
    dispatch({ type: 'adopt', next })
  }, [])

  const reset = useCallback(() => {
    dispatch({ type: 'reset' })
  }, [])

  const setTone = useCallback((next: RewriteTone) => {
    dispatch({ type: 'tone', tone: next })
  }, [])

  // 关掉页面 / 卸载时把在跑的请求掐掉，别让它在后台继续烧 token
  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  return {
    tone,
    digest,
    platformStates,
    metaLab,
    setTone,
    adopt,
    reset,
    generateDigest,
    generateCurrent,
    generateAll,
    cancelGenerate,
    generateMetaLab,
    cancelMetaLab,
    editSummary,
    editOneLiner,
  }
}
