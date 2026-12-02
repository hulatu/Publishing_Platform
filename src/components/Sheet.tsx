/**
 * 弹层的统一挂载点
 *
 * 调用方只声明「我是哪个 sheet」，Suspense 和「同时只开一个」由这里统一处理。
 * id 是字面量联合，写错名字是编译错误，而不是「点了没反应」。
 * 侧栏抽屉不在里面 —— 它是布局的一部分，不是遮罩层。
 */

import { Suspense, type ReactNode } from 'react'

/** 能弹出来的面板。 */
export type SheetId =
  | 'filter'
  | 'readiness'
  | 'settings'
  | 'ledger'
  | 'images'
  | 'cover'
  | 'meta'
  | 'tail'
  | 'drafts'
  | 'review'
  | 'recovery'

export function Sheet<T extends string>({
  id,
  current,
  children,
}: {
  id: T
  current: T | null
  children: ReactNode
}) {
  if (current !== id) return null
  return <Suspense fallback={null}>{children}</Suspense>
}
