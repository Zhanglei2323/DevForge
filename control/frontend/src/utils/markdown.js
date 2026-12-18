import { marked } from 'marked'
import DOMPurify from 'dompurify'

marked.setOptions({ breaks: true, gfm: true })

/**
 * 把 Markdown 渲染成可以直接交给 v-html 的安全 HTML。
 *
 * 模型输出属于不可信内容：marked 会原样透传其中的 HTML，
 * 所以渲染结果必须先经 DOMPurify 消毒（去掉脚本、事件属性、javascript: 链接等）再使用。
 * 这是对话消息与流式输出唯一的 Markdown 渲染入口。
 */
export function renderMd(text) {
  if (!text) return ''
  return DOMPurify.sanitize(marked.parse(text))
}
