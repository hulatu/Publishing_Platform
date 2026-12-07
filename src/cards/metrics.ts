/**
 * 卡片画布的几何度量
 *
 * 单独放在这里，是因为模板、图文排版主题和 Node 回归检查都要用同一套数字。
 * 之前它埋在 templates.tsx 里，检查脚本没法复用，很容易各算各的。
 */

import { CARD_HEIGHT, CARD_WIDTH, densityGap, getCardFormat, sizeScale, specDensity, specSize } from './types'
import type { CardFormatId, CardSpec } from './types'

export interface Metrics {
  w: number
  h: number
  /** 左右边距 */
  padX: number
  /** 正文区上边界 */
  padTop: number
  /** 正文区下边界：给分隔线 + 页脚留位 */
  padBottom: number
  /** 页脚基线距底 */
  footBottom: number
  /** 正文与页脚之间的分隔线 */
  ruleBottom: number
  /** 几何缩放系数（以 3:4 的 720 高为 1） */
  s: number
  /** 字号系数：size 档位 */
  ts: number
  /** 间距系数：density 档位 */
  gk: number
  /** 正文区净高度 */
  contentH: number
}

export function metricsOf(
  format: CardFormatId,
  spec?: Pick<CardSpec, 'size' | 'density'>,
): Metrics {
  const f = getCardFormat(format)
  const s = f.h / CARD_HEIGHT
  // 横向边距随宽度放宽，但设上限：16:9 的 960 宽如果按比例给 92px 边距，
  // 中间只剩 776，横图会显得又窄又长
  const padX = Math.round(52 * Math.min(1.55, f.w / CARD_WIDTH))
  const padTop = Math.round(56 * s)
  const padBottom = Math.round(104 * s)
  return {
    w: f.w,
    h: f.h,
    padX,
    padTop,
    padBottom,
    footBottom: Math.round(46 * s),
    ruleBottom: Math.round(82 * s),
    s,
    ts: sizeScale[specSize(spec)],
    gk: densityGap[specDensity(spec)],
    contentH: f.h - padTop - padBottom,
  }
}

/** 字号：按画布与 size 档位换算，保留一位小数，避免 subpixel 抖动 */
export const fs = (m: Metrics, n: number) => Math.round(n * m.s * m.ts * 10) / 10
/** 间距：按画布与 density 档位换算 */
export const g = (m: Metrics, n: number) => Math.round(n * m.s * m.gk)

/** 顶栏（分类 + 页码）占掉的高度；和 Shell 里的 marginBottom 同一套算法 */
export function topRowHeight(m: Metrics, visible: boolean): number {
  return visible ? fs(m, 10.5) * 1.2 + g(m, 20) : 0
}

export interface BodyBox {
  /** 正文区宽度 */
  w: number
  /** 正文区高度（已扣掉顶栏） */
  h: number
  /** 顶栏高度，0 表示没有顶栏 */
  top: number
}

/**
 * 正文区尺寸。FlowCard 用它定位多栏流，分页测量也用它，
 * 两边必须从同一个函数取数，否则页数会和实际显示差一栏。
 */
export function bodyBox(
  m: Metrics,
  spec: Pick<CardSpec, 'showKicker' | 'showMark' | 'kicker' | 'mark'>,
): BodyBox {
  const hasTop =
    (spec.showKicker !== false && Boolean(spec.kicker)) ||
    (spec.showMark !== false && Boolean(spec.mark))
  const top = topRowHeight(m, hasTop)
  return { w: m.w - 2 * m.padX, h: m.contentH - top, top }
}
