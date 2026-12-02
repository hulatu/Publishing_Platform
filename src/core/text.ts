/**
 * 文本解码
 *
 * File.text() 只按 UTF-8 解且不报错，GBK 的 .md 会变成乱码正文。
 * 顺序：UTF-8 BOM → 严格 UTF-8 → 失败按 GB18030 解。
 */

export type TextEncoding = 'utf-8' | 'gb18030'

export interface DecodeResult {
  text: string
  encoding: TextEncoding
  /** 原文带 UTF-8 BOM。留着它会把 front matter 的 `---` 顶成 `\uFEFF---`，必须去掉 */
  hadBom: boolean
}

const BOM = [0xef, 0xbb, 0xbf]

function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && BOM.every((b, i) => bytes[i] === b)
}

export function decodeText(bytes: Uint8Array): DecodeResult {
  const bom = hasUtf8Bom(bytes)
  const body = bom ? bytes.subarray(3) : bytes

  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true }).decode(body),
      encoding: 'utf-8',
      hadBom: bom,
    }
  } catch {
    // 不是合法 UTF-8，按中文 Windows 的默认编码再试一次
  }

  try {
    return {
      text: new TextDecoder('gb18030').decode(body),
      encoding: 'gb18030',
      hadBom: bom,
    }
  } catch {
    // 运行环境不支持 gb18030（极少见）：退回宽松 UTF-8，
    // 有乱码但至少不丢内容，也不让导入直接失败
    return {
      text: new TextDecoder('utf-8').decode(body),
      encoding: 'utf-8',
      hadBom: bom,
    }
  }
}

/**
 * 粗略判断一段文本像不像「被错当成 UTF-8 解的 GBK」。
 *
 * 备用信号：某些浏览器 / 旧环境没有 gb18030 解码器，
 * 或者文件本身是 UTF-8 但混了几行 GBK（复制粘贴拼出来的）。
 * 特征是大量 U+FFFD 替换符，或连续出现拉丁扩展区字母（æ å ç）。
 */
export function looksMojibake(text: string): boolean {
  if (!text) return false
  const sample = text.slice(0, 4000)
  const bad = (sample.match(/\uFFFD/g) ?? []).length
  if (bad > 0) return true
  const latin = (sample.match(/[ÃÂåæçèéêëìíîïðñòóôõöøùúûüýþ]/g) ?? []).length
  // 中文文章里正常不会出现成片的西欧重音字母
  return latin > sample.length * 0.05
}
