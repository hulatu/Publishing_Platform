/**
 * 操作条
 *
 * 主区域底部那条：复制 / 打开发布页 / 生成 / 更多。每个分支只关心一种平台，
 * 状态判断留在 App，这里只负责「长什么样、点了调谁」。
 */

import type { MouseEvent, ReactNode, RefObject } from 'react'
import type { Doc } from '../core/ir'
import type { RenderOutput } from '../renderers'

export type ActionKind = 'convert' | 'rewrite' | 'card'

/** 各平台的发布页；没有（比如图文）就是 null */
export interface PublishTarget {
  url: string
  note?: string
}

interface Props {
  kind: ActionKind
  doc: Doc
  output: RenderOutput | null
  /** 当前平台的显示名，用于按钮文案「生成{小红书}文案」 */
  platformName: string
  publishTarget: PublishTarget | null
  /** 已复制但还没确认发布 / 已确认发布 */
  currentPrepared: boolean
  currentPublished: boolean
  /** 当前平台已经有产物（convert 的是 output，rewrite 的是文案） */
  currentGenerated: boolean
  allPublished: boolean
  platformTotal: number
  nextUnpublished: { id: string; name: string } | null

  /** 摘要或文案正在生成 */
  busy: boolean
  /** 当前平台的文案正在生成（决定「重新生成」按钮转不转） */
  aiRunning: boolean
  /** 当前平台有写好的文案（决定「重新生成」出不出现） */
  hasRewriteResult: boolean
  /** 当前平台的文案能直接复制（有结果、也拼得出对应平台的那份） */
  canCopyRewrite: boolean
  /** 「完整 thread」这类标签，用在按钮 title 上 */
  rewriteCopyLabel: string | null

  zipping: boolean
  /** 只在复制按钮上提示「会开新标签」；开关本身在设置面板 */
  openOnCopy: boolean

  onCopyPrimary: () => void
  /** 标题与正文分离的平台（推特长文）单独复制标题 */
  onCopyTitle?: () => void
  onCopySource: () => void
  onDownload: () => void
  onExportAll: () => void
  /** 按 H2 把当前文章拆成多篇导出；通用导出方式，不承担字数上限判定 */
  onSplitExport: () => void
  onGenerateAll: () => void
  onCopyCurrent: () => void
  onGenerateCurrent: () => void
  onMarkPublished: () => void
  onSelectPlatform: (id: string) => void

  /** App 用它量高度，写进 --actionbar-h 给 toast 定位 */
  actionbarRef: RefObject<HTMLDivElement | null>
}

export function ActionBar(props: Props) {
  const { kind, output, currentPrepared, currentPublished, allPublished, platformTotal } = props
  const next = props.nextUnpublished

  return (
    <div className="actionbar" ref={props.actionbarRef}>
      {kind === 'convert' && output ? <ConvertActions {...props} output={output} /> : null}
      {kind === 'rewrite' ? <RewriteActions {...props} /> : null}

      {currentPublished && next ? (
        <button className="btn" onClick={() => props.onSelectPlatform(next.id)}>
          下一个：{next.name}
        </button>
      ) : null}

      {allPublished ? (
        <span className="actionbar-complete">
          <span aria-hidden>✓</span>
          {platformTotal} 个平台已全部发布
        </span>
      ) : null}

      {kind === 'card' ? (
        <span className="muted actionbar-note">正文按 Markdown 层级自动分页，换配色/字号后导出 PNG</span>
      ) : null}

      <div className="actionbar-spacer" />

      {kind !== 'card' ? (
        <div className="actionbar-tools">
          {props.publishTarget && props.currentGenerated && !(currentPrepared && !currentPublished) ? (
            <a
              className="btn btn-sm btn-quiet publish-now"
              href={props.publishTarget.url}
              target="_blank"
              rel="noopener noreferrer"
              title={`在浏览器打开${props.platformName || '该平台'}的发布页${
                props.publishTarget.note ? `（${props.publishTarget.note}）` : ''
              }`}
            >
              打开发布页
              <span className="publish-now-arrow" aria-hidden>
                ↗
              </span>
            </a>
          ) : null}

          {/* 下载 / 导出全平台是转换模式的核心产出动作，提为一级按钮，别藏在「更多」里 */}
          {kind === 'convert' && output ? (
            <button
              className="btn btn-sm"
              onClick={props.onDownload}
              title={`下载当前平台产物（${output.format === 'markdown' ? '.md' : '.html'}）`}
            >
              下载 {output.format === 'markdown' ? '.md' : '.html'}
            </button>
          ) : null}
          {kind === 'convert' ? (
            <button
              className="btn btn-sm"
              aria-label="导出全平台"
              disabled={props.zipping}
              onClick={props.onExportAll}
              title="把当前文章按各平台格式打包成一个 zip"
            >
              {props.zipping ? <span className="spinner" /> : null}
              {props.zipping ? '打包中…' : '导出全平台'}
            </button>
          ) : null}

          {/* 批量生成是改写模式的核心动作（一次出全部平台），别藏在「更多」里 */}
          {kind === 'rewrite' ? (
            <button
              className="btn btn-sm"
              disabled={props.busy}
              onClick={props.onGenerateAll}
              title="一次性生成全部改写平台的文案（并发 2，约一分钟）"
            >
              {props.busy ? <span className="spinner" /> : null}
              {props.busy ? '生成中…' : '批量生成'}
            </button>
          ) : null}

          <ToolsMenu {...props} />
        </div>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ */

/** 「打开发布页」这个链接在操作条里出现三次，文案只有标题不同 */
function PublishLink({
  target,
  title,
  className = 'btn btn-accent',
  children,
}: {
  target: PublishTarget
  title: string
  className?: string
  children: ReactNode
}) {
  return (
    <a className={className} href={target.url} target="_blank" rel="noopener noreferrer" title={title}>
      {children}
      <span aria-hidden>↗</span>
    </a>
  )
}

function ConvertActions({
  output,
  publishTarget,
  platformName,
  openOnCopy,
  currentPrepared,
  currentPublished,
  onCopyPrimary,
  onCopyTitle,
  onMarkPublished,
}: Props & { output: RenderOutput }) {
  const willOpen = openOnCopy && Boolean(publishTarget)
  return (
    <>
      {currentPrepared && !currentPublished && publishTarget ? (
        <PublishLink
          target={publishTarget}
          title={`已复制。在浏览器打开${platformName || '该平台'}发布页`}
        >
          打开发布页
        </PublishLink>
      ) : (
        <button
          className="btn btn-accent"
          onClick={onCopyPrimary}
          title={`复制当前平台产物（⌘Enter）${willOpen ? '，随后打开发布页' : ''}`}
        >
          {output.copyMode === 'rich'
            ? output.htmlOnly
              ? '复制富文本（仅 HTML）'
              : '复制富文本'
            : output.copyMode === 'markdown'
              ? '复制 Markdown'
              : '复制全文'}
          {/* 复制前就告诉用户会多开一个标签，别等新标签抢了焦点才发现 */}
          {willOpen ? (
            <span className="copy-open-mark" aria-hidden>
              ↗
            </span>
          ) : null}
        </button>
      )}
      {output.title && onCopyTitle ? (
        <button
          className="btn btn-quiet"
          onClick={onCopyTitle}
          title={`只复制标题：${output.title}`}
        >
          复制标题
        </button>
      ) : null}
      {currentPrepared && !currentPublished ? (
        <>
          <button className="btn" onClick={onCopyPrimary}>
            再次复制
          </button>
          <button className="btn btn-quiet" onClick={onMarkPublished}>
            标记已发布
          </button>
        </>
      ) : null}
    </>
  )
}

function RewriteActions({
  publishTarget,
  platformName,
  currentPrepared,
  currentPublished,
  busy,
  aiRunning,
  hasRewriteResult,
  canCopyRewrite,
  rewriteCopyLabel,
  onCopyCurrent,
  onGenerateCurrent,
  onMarkPublished,
}: Props) {
  return (
    <>
      {currentPrepared && !currentPublished && publishTarget ? (
        <PublishLink
          target={publishTarget}
          title={`文案已复制。打开${platformName || '该平台'}发布页`}
        >
          打开发布页
        </PublishLink>
      ) : canCopyRewrite ? (
        <button
          className="btn btn-accent"
          onClick={onCopyCurrent}
          title={`复制${rewriteCopyLabel ?? ''}（⌘Enter）`}
        >
          复制{platformName}文案
        </button>
      ) : (
        <button className="btn btn-accent" onClick={onGenerateCurrent} disabled={busy}>
          {busy ? <span className="spinner" /> : null}
          {busy ? '生成中…' : `生成${platformName}文案`}
        </button>
      )}

      {hasRewriteResult ? (
        <button className="btn" onClick={onGenerateCurrent} disabled={busy}>
          {aiRunning ? <span className="spinner" /> : null}
          {aiRunning ? '生成中…' : '重新生成'}
        </button>
      ) : null}

      {currentPrepared && !currentPublished ? (
        <button className="btn btn-quiet" onClick={onMarkPublished}>
          标记已发布
        </button>
      ) : null}
    </>
  )
}

function ToolsMenu({
  kind,
  output,
  onCopySource,
  onSplitExport,
}: Props) {
  /** 菜单项点完就收起：<details> 不会自己关 */
  const closeMenu = (event: MouseEvent<HTMLElement>) => {
    event.currentTarget.closest('details')?.removeAttribute('open')
  }

  return (
    <details
      className="action-more"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          event.currentTarget.removeAttribute('open')
        }
      }}
      onKeyDown={(event) => {
        // 和顶栏「工具」菜单同一套：Esc 收起，焦点回到触发按钮
        if (event.key !== 'Escape' || !event.currentTarget.open) return
        event.preventDefault()
        event.currentTarget.removeAttribute('open')
        event.currentTarget.querySelector('summary')?.focus()
      }}
    >
      <summary className="btn btn-sm">更多</summary>
      <div className="action-more-menu">
        {kind === 'convert' && output ? (
          <>
            {output.format !== 'markdown' ? (
              <button
                aria-label="复制 HTML 源码"
                onClick={(event) => {
                  closeMenu(event)
                  onCopySource()
                }}
              >
                <span>复制 HTML 源码</span>
              </button>
            ) : null}
            <button
              onClick={(event) => {
                closeMenu(event)
                onSplitExport()
              }}
            >
              <span>按 H2 拆成多篇</span>
            </button>
          </>
        ) : null}
      </div>
    </details>
  )
}

