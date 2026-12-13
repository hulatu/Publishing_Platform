/**
 * AI 任务状态机（纯函数）
 *
 * 只做状态迁移：开始 / 流式 / 完成 / 还原 / 取消 / 失败 / 手改。
 * AbortController 的身份判断、网络调用和 UI 提示留在 `useAIJobs` —— 那些依赖
 * React 生命周期与运行时对象，纯函数测不到，也不该测。
 *
 * 单独抽出来的理由：取消要还原上一版、被新任务顶掉不能误还原、失败必须把所有
 * running 收成 error。这些是付费路径上最容易写错、又最难在浏览器里复现的部分，
 * 抽成 reducer 后可以在 Node 里把完整状态序列跑一遍（scripts/check-aijobs.ts）。
 */

import {
  emptyAIState,
  emptyDigestState,
  emptyMetaLabState,
  emptyPlatformStates,
  rewriteIds,
  type AIState,
  type DigestState,
  type MetaLabState,
  type PlatformAIStates,
  type RewriteId,
  type RewriteTone,
} from './types'

/** 一次「接着上次继续」时整包恢复的东西 */
export interface AIAdopted {
  digest: DigestState
  platformStates: PlatformAIStates
  metaLab: MetaLabState
  tone: RewriteTone
}

export interface AIJobsState {
  tone: RewriteTone
  digest: DigestState
  platformStates: PlatformAIStates
  metaLab: MetaLabState
}

export function initialAIJobsState(tone: RewriteTone = 'original'): AIJobsState {
  return {
    tone,
    digest: emptyDigestState,
    platformStates: emptyPlatformStates(),
    metaLab: emptyMetaLabState,
  }
}

export type AIJobsAction =
  | { type: 'tone'; tone: RewriteTone }
  | { type: 'adopt'; next: AIAdopted }
  | { type: 'reset' }
  | { type: 'digest:start' }
  | { type: 'digest:stream'; text: string }
  | { type: 'digest:finish'; state: DigestState }
  | { type: 'digest:restore'; state: DigestState }
  | { type: 'digest:edit-summary'; index: number; summary: string }
  | { type: 'digest:edit-one-liner'; oneLiner: string }
  | { type: 'platform:start'; id: RewriteId }
  | { type: 'platform:stream'; id: RewriteId; text: string }
  | { type: 'platform:finish'; id: RewriteId; state: AIState }
  | { type: 'platform:restore'; id: RewriteId; state: AIState }
  | { type: 'meta:start' }
  | { type: 'meta:stream'; text: string }
  | { type: 'meta:finish'; state: MetaLabState }
  | { type: 'meta:restore'; state: MetaLabState }
  | { type: 'cancel:generate' }
  | { type: 'cancel:meta' }
  | { type: 'failure'; message: string }

/** 把 running 的任务收成 idle；没有 running 时返回原对象，避免无意义重渲染 */
function cancelRunning<T extends { status: string; streaming: string }>(state: T): T {
  if (state.status !== 'running') return state
  return { ...state, status: 'idle', streaming: '' }
}

export function aiJobsReducer(state: AIJobsState, action: AIJobsAction): AIJobsState {
  switch (action.type) {
    case 'tone':
      return state.tone === action.tone ? state : { ...state, tone: action.tone }

    case 'adopt':
      return {
        tone: action.next.tone,
        digest: action.next.digest,
        platformStates: action.next.platformStates,
        metaLab: action.next.metaLab,
      }

    case 'reset':
      // 换文章只清 AI 产物，语气是用户偏好，留着
      return {
        ...state,
        digest: emptyDigestState,
        platformStates: emptyPlatformStates(),
        metaLab: emptyMetaLabState,
      }

    case 'digest:start':
      return { ...state, digest: { ...emptyDigestState, status: 'running' } }

    case 'digest:stream':
      return { ...state, digest: { ...state.digest, status: 'running', streaming: action.text } }

    case 'digest:finish':
      return { ...state, digest: action.state }

    case 'digest:restore':
      return { ...state, digest: action.state }

    case 'digest:edit-summary': {
      if (!state.digest.digest) return state
      return {
        ...state,
        digest: {
          ...state.digest,
          digest: {
            ...state.digest.digest,
            sections: state.digest.digest.sections.map((s) =>
              s.index === action.index ? { ...s, summary: action.summary } : s,
            ),
          },
        },
      }
    }

    case 'digest:edit-one-liner':
      if (!state.digest.digest) return state
      return {
        ...state,
        digest: {
          ...state.digest,
          digest: { ...state.digest.digest, oneLiner: action.oneLiner },
        },
      }

    case 'platform:start':
      return {
        ...state,
        platformStates: {
          ...state.platformStates,
          [action.id]: { ...emptyAIState, status: 'running' },
        },
      }

    case 'platform:stream':
      return {
        ...state,
        platformStates: {
          ...state.platformStates,
          [action.id]: { ...state.platformStates[action.id], status: 'running', streaming: action.text },
        },
      }

    case 'platform:finish':
      return {
        ...state,
        platformStates: { ...state.platformStates, [action.id]: action.state },
      }

    case 'platform:restore':
      return {
        ...state,
        platformStates: { ...state.platformStates, [action.id]: action.state },
      }

    case 'meta:start':
      return { ...state, metaLab: { ...emptyMetaLabState, status: 'running' } }

    case 'meta:stream':
      return { ...state, metaLab: { ...state.metaLab, status: 'running', streaming: action.text } }

    case 'meta:finish':
      return { ...state, metaLab: action.state }

    case 'meta:restore':
      return { ...state, metaLab: action.state }

    case 'cancel:generate': {
      const digest = cancelRunning(state.digest)
      let platformStates = state.platformStates
      let changed = false
      for (const id of rewriteIds) {
        const next = cancelRunning(platformStates[id])
        if (next !== platformStates[id]) {
          if (!changed) {
            platformStates = { ...platformStates }
            changed = true
          }
          platformStates[id] = next
        }
      }
      if (digest === state.digest && !changed) return state
      return { ...state, digest, platformStates }
    }

    case 'cancel:meta': {
      const metaLab = cancelRunning(state.metaLab)
      return metaLab === state.metaLab ? state : { ...state, metaLab }
    }

    case 'failure': {
      // 流水线内部已经把能处理的错误转成状态；走到这里说明是真没料到的异常。
      // 必须把 running 全部收掉，否则按钮永远停在「生成中」。
      let digest = state.digest
      if (digest.status === 'running') {
        digest = { ...digest, status: 'error', error: action.message }
      }

      let platformStates = state.platformStates
      let platformsChanged = false
      for (const id of rewriteIds) {
        if (platformStates[id].status !== 'running') continue
        if (!platformsChanged) {
          platformStates = { ...platformStates }
          platformsChanged = true
        }
        platformStates[id] = {
          ...platformStates[id],
          status: 'error',
          error: action.message,
        }
      }

      let metaLab = state.metaLab
      if (metaLab.status === 'running') {
        metaLab = { ...metaLab, status: 'error', error: action.message }
      }

      if (digest === state.digest && !platformsChanged && metaLab === state.metaLab) {
        return state
      }
      return { ...state, digest, platformStates, metaLab }
    }
  }
}
