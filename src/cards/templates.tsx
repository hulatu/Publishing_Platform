/**
 * 图文卡片版式（Kami 纸感一系）
 *
 * 导出约束：只用纯色 / 渐变 / 圆角 / 阴影 / 绝对定位；禁用 filter、blend、mask、
 * fixed；不引用外链图；只用系统字体。任何一条破了，html-to-image 会空白或抛错。
 *
 * 正文不再按摘要生成，而是把每个 `##` 大节渲染成一列横向溢出的多栏流：
 * 一栏就是一页，翻页只移动 left 偏移。浏览器负责在行与行之间断页，
 * 段落跨页自然续排，不需要自己切句或算行高。
 */

import type { ReactNode } from 'react'
import { bodyBox, fs, g, metricsOf, type Metrics } from './metrics'
import { fitFontSize, QUOTE_THRESHOLDS, TITLE_THRESHOLDS, type CardFormatId } from './types'
import type { CardSpec } from './types'
import type { CardTheme } from './themes'

const SERIF = '"Songti SC", "Source Han Serif SC", "Noto Serif CJK SC", Georgia, serif'
const SANS = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
const MONO = '"SF Mono", Menlo, Consolas, monospace'

/* ------------------------------------------------------------------ */
/* 装饰                                                               */
/* ------------------------------------------------------------------ */

function Ornament({ theme, m, showRule = true }: { theme: CardTheme; m: Metrics; showRule?: boolean }) {
  if (theme.ornament === 'none') return null

  if (theme.ornament === 'band') {
    return (
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: Math.round(10 * m.s),
          background: theme.accent,
        }}
      />
    )
  }

  if (theme.ornament === 'corner') {
    // 右上角的大圆：往画布外推得足够远，只留一小片弧在角上，不进入文字行
    const d = Math.round(340 * m.s)
    return (
      <div
        style={{
          position: 'absolute',
          top: -Math.round(170 * m.s),
          right: -Math.round(170 * m.s),
          width: d,
          height: d,
          borderRadius: '50%',
          background: theme.ornamentColor,
          opacity: 0.55,
        }}
      />
    )
  }

  // rule：顶部一段强调短横 + 正文与页脚之间一条细线
  // 两者都落在正文区上下边界之外，不会压字
  return (
    <>
      <div
        style={{
          position: 'absolute',
          top: Math.round(34 * m.s),
          left: m.padX,
          width: Math.round(44 * m.s),
          height: Math.max(2, Math.round(2.5 * m.s)),
          borderRadius: 1,
          background: theme.ornamentColor,
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: m.padX,
          right: m.padX,
          bottom: m.ruleBottom,
          height: 1,
          background: theme.line,
          display: showRule ? undefined : 'none',
        }}
      />
    </>
  )
}

function Frame({
  theme,
  m,
  showRule,
  children,
}: {
  theme: CardTheme
  m: Metrics
  showRule?: boolean
  children: ReactNode
}) {
  return (
    <div
      style={{
        width: m.w,
        height: m.h,
        background: theme.bg,
        color: theme.ink,
        position: 'relative',
        overflow: 'hidden',
        fontFamily: SANS,
        boxSizing: 'border-box',
      }}
    >
      <Ornament theme={theme} m={m} showRule={showRule} />
      {children}
    </div>
  )
}

function Kicker({ text, theme, m }: { text: string; theme: CardTheme; m: Metrics }) {
  if (!text) return null
  return (
    <div
      style={{
        fontSize: fs(m, 10.5),
        lineHeight: 1.2,
        letterSpacing: 0.22 * 10.5 * m.s * m.ts,
        color: theme.accent,
        fontWeight: 600,
        textTransform: 'uppercase',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </div>
  )
}

function Foot({ left, right, theme, m }: { left?: string; right?: string; theme: CardTheme; m: Metrics }) {
  if (!left && !right) return null
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: 16,
        fontSize: fs(m, 11.5),
        lineHeight: 1.2,
        color: theme.muted,
        letterSpacing: 0.06 * 11.5 * m.s,
        whiteSpace: 'nowrap',
      }}
    >
      <span style={{ fontFamily: SANS, overflow: 'hidden', textOverflow: 'ellipsis' }}>{left}</span>
      <span style={{ fontFamily: MONO, fontSize: fs(m, 10.5), flexShrink: 0, letterSpacing: 0.06 * 10.5 * m.s }}>
        {right}
      </span>
    </div>
  )
}

/**
 * 所有页共用的骨架：顶部小标签 + 正文区 + 分隔线 + 页脚。
 * 页脚是绝对定位的，所以不管正文多长多短，所有页的页脚永远在同一条基线上。
 * 顶栏用 flex 一行放「分类」和「页码」，两者共享基线，永远不会叠在一起。
 */
function Shell({
  spec,
  theme,
  m,
  children,
}: {
  spec: CardSpec
  theme: CardTheme
  m: Metrics
  children: ReactNode
}) {
  const kicker = spec.showKicker === false ? '' : (spec.kicker ?? '')
  const mark = spec.showMark === false ? '' : (spec.mark ?? '')
  const hasTop = Boolean(kicker || mark)
  const showFoot = spec.showFooter !== false
  return (
    <Frame theme={theme} m={m} showRule={showFoot}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          padding: `${m.padTop}px ${m.padX}px ${m.padBottom}px`,
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
        }}
      >
        {hasTop ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: 14,
              marginBottom: g(m, 20),
              flexShrink: 0,
            }}
          >
            <Kicker text={kicker} theme={theme} m={m} />
            {mark ? (
              <span
                style={{
                  fontFamily: MONO,
                  fontSize: fs(m, 10.5),
                  lineHeight: 1.2,
                  letterSpacing: 0.1 * 10.5 * m.s,
                  color: theme.muted,
                  flexShrink: 0,
                }}
              >
                {mark}
              </span>
            ) : null}
          </div>
        ) : null}
        {children}
      </div>
      {showFoot ? (
        <div style={{ position: 'absolute', left: m.padX, right: m.padX, bottom: m.footBottom }}>
          <Foot left={spec.footer} right={spec.date} theme={theme} m={m} />
        </div>
      ) : null}
    </Frame>
  )
}

/* ------------------------------------------------------------------ */
/* 封面                                                               */
/* ------------------------------------------------------------------ */

/**
 * 封面：有配图时是「图片 + 标题」的简约版，没有图才退回标题 + 摘要。
 *
 * 图片占正文区的大部分高度，标题压在图片下方；摘要不再上封面 ——
 * 封面只留「一张图 + 一句话」，读者扫一眼就知道这篇讲什么。
 * 图用 object-fit: cover 裁切填满，不同比例的图都不会把版心撑破。
 */
function CoverCard({ spec, theme, m }: { spec: CardSpec; theme: CardTheme; m: Metrics }) {
  if (spec.coverImage) {
    const titleSize = fitFontSize(spec.title, fs(m, 34), fs(m, 21), TITLE_THRESHOLDS)
    return (
      <Shell spec={spec} theme={theme} m={m}>
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              flex: 1,
              minHeight: 0,
              borderRadius: 6,
              overflow: 'hidden',
              background: theme.tint,
            }}
          >
            <img
              src={spec.coverImage}
              alt={spec.coverAlt ?? ''}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                display: 'block',
              }}
            />
          </div>
          <div
            style={{
              flexShrink: 0,
              marginTop: g(m, 22),
              maxHeight: Math.round(m.contentH * 0.34),
              overflow: 'hidden',
              fontFamily: SERIF,
              fontSize: titleSize,
              lineHeight: 1.3,
              letterSpacing: 0.02 * titleSize,
              fontWeight: 500,
              color: theme.ink,
              textWrap: 'balance',
            }}
          >
            {spec.title}
          </div>
        </div>
      </Shell>
    )
  }

  const titleSize = fitFontSize(spec.title, fs(m, 45), fs(m, 26), TITLE_THRESHOLDS)
  return (
    <Shell spec={spec} theme={theme} m={m}>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            fontFamily: SERIF,
            fontSize: titleSize,
            lineHeight: 1.32,
            letterSpacing: 0.02 * titleSize,
            fontWeight: 500,
            color: theme.ink,
            textWrap: 'balance',
          }}
        >
          {spec.title}
        </div>
        {spec.subtitle ? (
          <div
            style={{
              marginTop: g(m, 22),
              fontFamily: SERIF,
              fontSize: fs(m, 15),
              lineHeight: 1.85,
              color: theme.muted,
              letterSpacing: 0.02 * 15,
              maxHeight: Math.round(m.contentH * 0.3),
              overflow: 'hidden',
            }}
          >
            {spec.subtitle}
          </div>
        ) : null}
      </div>
    </Shell>
  )
}

/* ------------------------------------------------------------------ */
/* 正文：一个大节一条横向多栏流                                         */
/* ------------------------------------------------------------------ */

function FlowCard({ spec, theme, m }: { spec: CardSpec; theme: CardTheme; m: Metrics }) {
  const box = bodyBox(m, spec)
  const page = spec.groupPage ?? 0
  return (
    <Shell spec={spec} theme={theme} m={m}>
      <div style={{ position: 'relative', flex: 1, minHeight: 0, width: box.w, overflow: 'hidden' }}>
        <div
          className="card-flow"
          style={{
            position: 'absolute',
            top: 0,
            left: -page * box.w,
            width: box.w,
            height: box.h,
            columnWidth: box.w,
            columnGap: 0,
            columnFill: 'auto',
          }}
          dangerouslySetInnerHTML={{ __html: spec.groupHtml ?? '' }}
        />
      </div>
    </Shell>
  )
}

/* ------------------------------------------------------------------ */
/* 结尾                                                               */
/* ------------------------------------------------------------------ */

function EndCard({ spec, theme, m }: { spec: CardSpec; theme: CardTheme; m: Metrics }) {
  const size = fitFontSize(spec.title, fs(m, 28), fs(m, 17), QUOTE_THRESHOLDS)
  return (
    <Shell spec={spec} theme={theme} m={m}>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          textAlign: 'center',
        }}
      >
        <div
          style={{
            width: Math.round(36 * m.s),
            height: 2,
            background: theme.accent,
            marginBottom: g(m, 26),
            borderRadius: 1,
          }}
        />
        <div
          style={{
            fontFamily: SERIF,
            fontSize: size,
            lineHeight: 1.72,
            letterSpacing: 0.03 * size,
            fontWeight: 500,
            color: theme.ink,
            maxHeight: Math.round(m.contentH * 0.68),
            overflow: 'hidden',
            textWrap: 'balance',
          }}
        >
          {spec.title}
        </div>
        {spec.subtitle ? (
          <div
            style={{
              marginTop: g(m, 22),
              fontSize: fs(m, 13),
              color: theme.muted,
              lineHeight: 1.8,
              maxHeight: Math.round(m.contentH * 0.22),
              overflow: 'hidden',
            }}
          >
            {spec.subtitle}
          </div>
        ) : null}
      </div>
    </Shell>
  )
}

/* ------------------------------------------------------------------ */

export function CardRenderer({
  spec,
  theme,
  format = '3:4',
}: {
  spec: CardSpec
  theme: CardTheme
  format?: CardFormatId
}) {
  const m = metricsOf(format, spec)
  switch (spec.layout) {
    case 'cover':
      return <CoverCard spec={spec} theme={theme} m={m} />
    case 'flow':
      return <FlowCard spec={spec} theme={theme} m={m} />
    case 'end':
      return <EndCard spec={spec} theme={theme} m={m} />
  }
}
