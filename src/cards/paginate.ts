/**
 * 全文分页：按 `##` 分组 + 脚注编号
 *
 * 页数不在这里算 —— 它需要 DOM 多栏布局的 `scrollWidth`。这个文件保持纯函数，
 * 浏览器传真实的量页函数，Node 回归检查传按字数估算的函数。
 */

import type { Block, Inline } from '../core/ir'
import { inlineText, walkBlocks, walkInlines } from '../core/ir'

export interface SectionGroup {
  /** H2 标题；第一个 H2 之前的内容为空串 */
  title: string
  blocks: Block[]
}

/**
 * 遇到 H2 开新组。第一个 H2 之前的内容单独成组（开篇）；
 * 没有任何 H2 时整篇一组。空组直接丢掉。
 */
export function groupSections(blocks: Block[]): SectionGroup[] {
  const groups: SectionGroup[] = []
  let current: SectionGroup | null = null

  for (const b of blocks) {
    if (b.t === 'heading' && b.level === 2) {
      current = { title: inlineText(b.inline).trim(), blocks: [b] }
      groups.push(current)
      continue
    }
    if (!current) {
      current = { title: '', blocks: [] }
      groups.push(current)
    }
    current.blocks.push(b)
  }

  return groups.filter((group) => group.blocks.length > 0)
}

export interface FootnoteNumbering {
  /** fnref.id → 全文序号（从 1 开始） */
  fnNumbers: Map<string, number>
  /** 文末脚注定义顺序；编号 i + 1 与 fnNumbers 对齐 */
  footnoteOrder: string[]
}

/**
 * 脚注编号按全文首次出现顺序算，而不是每个大节各自从 1 开始。
 * 没被引用的定义排在末尾，避免解析器兜底保留的注释消失。
 */
export function collectFootnotes(blocks: Block[]): FootnoteNumbering {
  const fnNumbers = new Map<string, number>()
  const referenced: string[] = []

  const visitInline = (arr: Inline[]) => {
    walkInlines(arr, (node) => {
      if (node.t !== 'fnref' || fnNumbers.has(node.id)) return
      fnNumbers.set(node.id, fnNumbers.size + 1)
      referenced.push(node.id)
    })
  }

  const visit = (list: Block[]) => {
    for (const b of list) {
      switch (b.t) {
        case 'heading':
        case 'p':
          visitInline(b.inline)
          break
        case 'table':
          for (const cell of b.head) visitInline(cell)
          for (const row of b.rows) for (const cell of row) visitInline(cell)
          break
        case 'quote':
          visit(b.children)
          break
        case 'list':
          for (const item of b.items) visit(item)
          break
        case 'fn':
          visit(b.children)
          break
        default:
          break
      }
    }
  }

  visit(blocks)

  const defined: string[] = []
  walkBlocks(blocks, (b) => {
    if (b.t === 'fn' && !defined.includes(b.id)) defined.push(b.id)
  })

  return {
    fnNumbers,
    footnoteOrder: [...referenced, ...defined.filter((id) => !fnNumbers.has(id))],
  }
}
