/**
 * 图文分页的图片准备
 *
 * html-to-image 不能引用外链图（会触发 CORS，导出空白或抛错）。
 * 这里先把正文里的所有图片通过现有的 /api/img 代理取回来，转成 data URL，
 * 等 decode 完成后再量页数 —— 否则图片尺寸晚到，分页会少算一栏。
 *
 * 失败不阻塞排版：换成一张同样比例的灰色占位图，并回报失败清单。
 */

import { useEffect, useMemo, useState } from 'react'
import type { Block, Inline } from '../core/ir'
import { collectImages } from '../core/ir'
import { fetchImage } from '../core/image-export'

export interface ResolvedImage {
  dataUrl: string
  width: number
  height: number
}

export interface FlowImageFailure {
  src: string
  alt: string
}

export interface FlowImageState {
  status: 'idle' | 'loading' | 'ready'
  /** 原始 src → data URL（失败时是占位图） */
  map: Map<string, string>
  failures: FlowImageFailure[]
  /** 需要准备的图片总数 */
  total: number
  done: number
}

const EMPTY: FlowImageState = {
  status: 'idle',
  map: new Map(),
  failures: [],
  total: 0,
  done: 0,
}

/** 同一次会话里换主题/字号不需要重新下载 */
const cache = new Map<string, Promise<ResolvedImage | null>>()

const HTML_IMG_SRC = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi
const HTML_IMG_TAG = /<img\b[^>]*>/gi
const HTML_ALT = /\balt\s*=\s*["']([^"']*)["']/i

function collectHtmlImages(blocks: Block[]): { src: string; alt: string }[] {
  const out: { src: string; alt: string }[] = []
  const visit = (list: Block[]) => {
    for (const b of list) {
      if (b.t === 'html') {
        for (const tag of b.raw.match(HTML_IMG_TAG) ?? []) {
          const src = new RegExp(HTML_IMG_SRC.source, 'i').exec(tag)?.[1]
          if (!src) continue
          out.push({ src, alt: HTML_ALT.exec(tag)?.[1] ?? '' })
        }
      } else if (b.t === 'quote' || b.t === 'fn') {
        visit(b.children)
      } else if (b.t === 'list') {
        for (const item of b.items) visit(item)
      }
    }
  }
  visit(blocks)
  return out
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 占位图：3:2 灰底 + 一行说明，尺寸固定，不影响分页稳定性 */
export function placeholderImage(alt: string): string {
  const label = escapeXml((alt || '图片未能载入').slice(0, 24))
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400">` +
    `<rect width="600" height="400" fill="#e7e4da"/>` +
    `<text x="300" y="190" text-anchor="middle" font-family="PingFang SC, sans-serif" font-size="24" fill="#8a867c">图片未能载入</text>` +
    `<text x="300" y="230" text-anchor="middle" font-family="PingFang SC, sans-serif" font-size="18" fill="#a8a49a">${label}</text>` +
    `</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'))
    reader.readAsDataURL(blob)
  })
}

async function decode(dataUrl: string): Promise<{ width: number; height: number }> {
  if (typeof Image === 'undefined') return { width: 600, height: 400 }
  const img = new Image()
  img.src = dataUrl
  try {
    await img.decode()
  } catch {
    // decode 失败仍然可能有一张可渲染的图；下面按 0 处理
  }
  return { width: img.naturalWidth || 600, height: img.naturalHeight || 400 }
}

async function resolveOne(src: string): Promise<ResolvedImage | null> {
  try {
    const blob = src.startsWith('data:')
      ? await (await fetch(src)).blob()
      : await fetchImage(src, { preferProxy: true })
    const dataUrl = await blobToDataUrl(blob)
    const size = await decode(dataUrl)
    return { dataUrl, ...size }
  } catch {
    return null
  }
}

function cached(src: string): Promise<ResolvedImage | null> {
  const hit = cache.get(src)
  if (hit) return hit
  const task = resolveOne(src)
  cache.set(src, task)
  return task
}

/** 小并发池：图床不喜欢同时被开满连接 */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  })
  await Promise.all(workers)
  return out
}

/** 收集正文里的全部图片（IR 图片 + raw HTML 里的 `<img>`），去重 */
export function collectFlowImages(blocks: Block[]): { src: string; alt: string }[] {
  const seen = new Set<string>()
  const out: { src: string; alt: string }[] = []
  const add = (src: string, alt: string) => {
    if (!src || seen.has(src)) return
    seen.add(src)
    out.push({ src, alt })
  }
  for (const img of collectImages(blocks)) add(img.src, img.alt)
  for (const img of collectHtmlImages(blocks)) add(img.src, img.alt)
  return out
}

/**
 * 把 data URL 写回块。纯函数，Node 检查也可以直接用。
 * raw HTML 里的 `<img src>` 同样替换。
 */
export function resolveImages(blocks: Block[], map: Map<string, string>): Block[] {
  const src = (value: string) => map.get(value) ?? value

  const inline = (nodes: Inline[]): Inline[] =>
    nodes.map((node) => {
      if (node.t === 'img') return { ...node, src: src(node.src) }
      if (node.t === 'strong' || node.t === 'em' || node.t === 'del' || node.t === 'link') {
        return { ...node, c: inline(node.c) }
      }
      return node
    })

  const block = (b: Block): Block => {
    switch (b.t) {
      case 'heading':
      case 'p':
        return { ...b, inline: inline(b.inline) }
      case 'img':
        return { ...b, src: src(b.src) }
      case 'quote':
        return { ...b, children: b.children.map(block) }
      case 'list':
        return { ...b, items: b.items.map((item) => item.map(block)) }
      case 'table':
        return {
          ...b,
          head: b.head.map(inline),
          rows: b.rows.map((row) => row.map(inline)),
        }
      case 'fn':
        return { ...b, children: b.children.map(block) }
      case 'html': {
        const raw = b.raw.replace(
          /(<img\b[^>]*\bsrc\s*=\s*["'])([^"']+)(["'])/gi,
          (_m, head: string, value: string, tail: string) => `${head}${src(value)}${tail}`,
        )
        return { ...b, raw }
      }
      default:
        return b
    }
  }

  return blocks.map(block)
}

/** 按文章加载图片；返回可直接用于渲染的 map 和失败清单 */
export function useFlowImages(blocks: Block[]): FlowImageState {
  const images = useMemo(() => collectFlowImages(blocks), [blocks])
  const [state, setState] = useState<FlowImageState>(EMPTY)

  useEffect(() => {
    let cancelled = false
    if (images.length === 0) {
      setState({ ...EMPTY, status: 'ready' })
      return
    }

    setState({ status: 'loading', map: new Map(), failures: [], total: images.length, done: 0 })
    let done = 0
    const map = new Map<string, string>()
    const failures: FlowImageFailure[] = []

    mapLimit(images, 3, async (img) => {
      const resolved = await cached(img.src)
      if (cancelled) return
      if (resolved) {
        map.set(img.src, resolved.dataUrl)
      } else {
        const placeholder = placeholderImage(img.alt)
        // 占位图也要等 decode：量页数时图片还没布局，会把内容少算一栏
        await decode(placeholder)
        map.set(img.src, placeholder)
        failures.push({ src: img.src, alt: img.alt })
      }
      done++
      setState({
        status: 'loading',
        map: new Map(map),
        failures,
        total: images.length,
        done,
      })
    }).then(() => {
      if (cancelled) return
      setState({ status: 'ready', map, failures, total: images.length, done: images.length })
    })

    return () => {
      cancelled = true
    }
  }, [images])

  return state
}
