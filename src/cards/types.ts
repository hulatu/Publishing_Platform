/** 卡片数据模型 */

export type CardLayout = 'cover' | 'flow' | 'end'

/** 字号档位：同一套版式整体放大或收小，不改排版骨架 */
export type CardSize = 'sm' | 'md' | 'lg'
/** 纵向密度：段落间距与行距的疏密 */
export type CardDensity = 'compact' | 'normal' | 'airy'

export interface CardSpec {
  id: string
  layout: CardLayout
  /** 主文字：封面标题 / 正文小节标题 / 结尾总结 */
  title: string
  /** 副文字：封面摘要 / 结尾标签 */
  subtitle?: string
  /**
   * 封面页配图（data URL）。
   * 取文章第一张图，等 useFlowImages 取回并解码后再装配，导出时不会裂图。
   */
  coverImage?: string
  /** 封面配图的 alt，用作无障碍文本 */
  coverAlt?: string
  /**
   * 正文页：该大节的完整 HTML。
   * 同一大节的所有页共享同一个字符串，页码只移动多栏流的 left 偏移。
   */
  groupHtml?: string
  /** 正文页：在大节内的第几页（从 0 开始）/ 共几页 */
  groupPage?: number
  groupPages?: number
  /** 正文页：大节标题，用于文件名、aria 和续页小标签 */
  sectionTitle?: string
  /** 左上角小标签，通常是分类 */
  kicker?: string
  /** 右上角页码，形如 03 / 08；一套图连起来读时知道进度 */
  mark?: string
  /** 底部左侧署名 */
  footer?: string
  /** 底部右侧日期 */
  date?: string
  themeId: string

  /* ---- 排版档位（都可留空，留空即默认） ---- */
  size?: CardSize
  density?: CardDensity
  /** 显示开关：默认全开，关掉就不画那一块 */
  showKicker?: boolean
  showMark?: boolean
  showFooter?: boolean
}

export const sizeScale: Record<CardSize, number> = { sm: 0.88, md: 1, lg: 1.12 }
export const densityGap: Record<CardDensity, number> = { compact: 0.82, normal: 1, airy: 1.2 }

export function specSize(spec?: Pick<CardSpec, 'size'>): CardSize {
  return spec?.size ?? 'md'
}

export function specDensity(spec?: Pick<CardSpec, 'density'>): CardDensity {
  return spec?.density ?? 'normal'
}

/* ------------------------------------------------------------------ */
/* 导出尺寸                                                            */
/* ------------------------------------------------------------------ */

/**
 * 导出尺寸：只保留 3:4 小红书竖图。
 *
 * 成品像素 = CSS 尺寸 × 2（导出 pixelRatio: 2），模板按 CSS 像素排版。
 * 3:4 → 1080×1440，是卡片最常用的场景；方图和横版封面使用频率低，不再提供切换。
 */
export type CardFormatId = '3:4'

export interface CardFormat {
  id: CardFormatId
  label: string
  hint: string
  /** CSS 宽度（导出时 ×2） */
  w: number
  /** CSS 高度（导出时 ×2） */
  h: number
}

export const CARD_FORMATS: CardFormat[] = [
  { id: '3:4', label: '3:4', hint: '小红书竖图 1080×1440', w: 540, h: 720 },
]

export function getCardFormat(id: CardFormatId): CardFormat {
  return CARD_FORMATS.find((f) => f.id === id) ?? CARD_FORMATS[0]
}

/** 默认尺寸，模板与预览的基准 */
export const CARD_WIDTH = 540
export const CARD_HEIGHT = 720

export const layoutNames: Record<CardLayout, string> = {
  cover: '封面',
  flow: '正文',
  end: '结尾',
}

/**
 * 按字数自动收缩标题字号。
 * 不做真实测量（那需要 canvas 或 DOM 回流，代价高且不稳定），
 * 用分段阈值已经足够 —— 中文标题的字宽很均匀，阈值法误差很小。
 */
export function fitFontSize(
  text: string,
  base: number,
  min: number,
  thresholds: { len: number; scale: number }[],
): number {
  const len = [...text].length
  for (const t of thresholds) {
    if (len <= t.len) return Math.round(base * t.scale)
  }
  return min
}

export const TITLE_THRESHOLDS = [
  { len: 9, scale: 1 },
  { len: 14, scale: 0.88 },
  { len: 20, scale: 0.76 },
  { len: 28, scale: 0.66 },
  { len: 38, scale: 0.56 },
]

export const QUOTE_THRESHOLDS = [
  { len: 16, scale: 1 },
  { len: 26, scale: 0.88 },
  { len: 40, scale: 0.76 },
  { len: 60, scale: 0.64 },
  { len: 90, scale: 0.54 },
]
