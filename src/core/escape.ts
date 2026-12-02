/**
 * HTML 转义
 *
 * 集中一份，避免哪天有人只在某处补上 `'` 的转义（单引号在 `attr='…'`
 * 这种写法里会截断属性），导致不同平台的产物悄悄不同。
 *
 * 只转 `& < > "`：本工具的产物一律用双引号包属性值，单引号不构成逃逸。
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
