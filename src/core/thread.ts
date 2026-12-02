/**
 * 推特 thread 的最终拼接
 *
 * AI 只负责写每条的正文：不带编号、不带链接。编号和原文链接都在这里统一拼，
 * 避免 UI、复制、zip 导出、回归脚本各拼一套，改一处漏四处。
 *
 * 原文链接按 skill 的「末条附原文」规则处理：能塞进末条就塞，塞不下就单起一条。
 * 链接只认 http(s) 绝对地址 —— 相对路径不猜站点域名。
 */

import { splitThread, weightedLength } from './cjk'
import { LIMITS } from '../ai/types'

/** 链接只认绝对地址；返回去掉首尾空白的原值，不合法返回 null */
export function absoluteHttpUrl(value: string | undefined | null): string | null {
  const url = (value ?? '').trim()
  return /^https?:\/\/\S+$/i.test(url) ? url : null
}

/**
 * 把原文链接接到 thread 末尾。
 *
 * - 任一条已经包含该链接：原样返回，避免重复。
 * - 末条 + 空行 + 链接仍在单条预算内：追加到末条。
 * - 否则：新起一条「原文：链接」，不硬塞导致超长。
 *
 * 进入这里的每条先按 280 加权字符拆一遍：旧草稿或本地兜底可能带着超长条目，
 * 展示和复制都必须落到平台能接受的范围内。
 */
export function finalThread(thread: string[], sourceUrl?: string): string[] {
  const tweets = thread
    .map((t) => t.trim())
    .filter(Boolean)
    .flatMap((t) => splitThread(t, LIMITS.twitterBudget).tweets)
  if (tweets.length === 0) return []

  const url = absoluteHttpUrl(sourceUrl)
  if (!url) return tweets
  if (tweets.some((t) => t.includes(url))) return tweets

  const last = tweets[tweets.length - 1]
  const joined = `${last}\n\n${url}`
  if (weightedLength(joined) <= LIMITS.twitterBudget) {
    return [...tweets.slice(0, -1), joined]
  }
  return [...tweets, `原文：${url}`]
}

/** 单条推文的复制文本：带「1/7」编号 */
export function tweetCopyText(tweet: string, index: number, total: number): string {
  return `${index + 1}/${total} ${tweet.trim()}`
}

/** 完整 thread 的复制文本；默认带编号，也可导出纯文本 */
export function threadCopyText(
  thread: string[],
  opts: { numbered?: boolean; sourceUrl?: string } = {},
): string {
  const tweets = finalThread(thread, opts.sourceUrl)
  const total = tweets.length
  return tweets
    .map((t, i) => (opts.numbered === false ? t : tweetCopyText(t, i, total)))
    .join('\n\n')
}

/** 线程里不该出现的元话语；返回命中的词 */
const THREAD_META_WORDS = [
  '往下看',
  '往下翻',
  '评论区见',
  '欢迎关注',
  '求转发',
  '求扩散',
  '点个赞',
  '一键三连',
  '求关注',
  '点个关注',
]

export function findThreadMeta(tweets: string[]): string[] {
  const text = tweets.join('\n')
  return THREAD_META_WORDS.filter((w) => text.includes(w))
}
