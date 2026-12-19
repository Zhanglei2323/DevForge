/**
 * 流式文本块的拼接 —— 区分"新的文本块"与"同一文本块的后续内容"。
 *
 * Claude Code 的 stream-json 输出里，每个 assistant 事件带一个或多个文本块（content 里 type 为 text 的项）。
 * 上游把各个文本块直接首尾相接，中间没有任何分隔：模型先说一句"我先读取说明文件"，再输出以
 * "## 标题"开头的正文时，标题会接在前一句的句号后面，不再被识别为标题。
 *
 * 这里的规则：
 *  - 不同事件里的文本块，以及同一事件里的不同文本块，都是各自独立的文本块：在前一块之后补一个空行
 *    （Markdown 的块间分隔）。前一块末尾已有的换行会被计入，不会多出空行。
 *  - 同一个文本块如果被分几次累计输出（不同事件、同一个 message.id，后一次的内容以前一次的内容开头），
 *    只取新增的部分，不加分隔。同一个事件里的几个文本块一定是各自独立的，不按这条处理——
 *    否则"好的"后面跟着"好的，我来处理"时，后一块会被当成前一块的续写，重复的前缀就丢了。
 */
export function createTextBlockJoiner() {
  let prev = null;                 // 上一个文本块：{ key, text }

  return {
    /**
     * 收到一个文本块，返回这次应当对外输出的文本（已含必要的分隔，或已去掉重复的前缀）。
     * key：事件里的第几个文本块；messageId：所属消息；eventId：所属事件（同一事件内的文本块不按续写处理）。
     */
    push(text, key, messageId = '', eventId = '') {
      let out = text;
      if (prev) {
        const isMoreOfSameBlock = prev.eventId !== eventId && prev.messageId === messageId && prev.key !== key
          && text.length > prev.text.length && text.startsWith(prev.text);
        if (isMoreOfSameBlock) {
          out = text.slice(prev.text.length);
        } else if (!prev.text.endsWith('\n\n')) {
          out = (prev.text.endsWith('\n') ? '\n' : '\n\n') + text;
        }
      }
      prev = { key, messageId, eventId, text };
      return out;
    },
  };
}
