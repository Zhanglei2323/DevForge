/**
 * 界面上显示的日期时间。
 *
 * `toLocaleTimeString` / `toLocaleDateString` / `toLocaleString` 每调用一次都新建一个格式化器（几十到几百微秒）。
 * 列表里每一行都调用的话，几百行的列表每次渲染都要多花上百毫秒，所以每种格式只建一次、反复使用。
 * 输出与直接调用对应的 toLocale… 方法完全相同。
 */
const formatters = new Map()
const formatter = (kind, options) => {
  const key = kind + '|' + JSON.stringify(options)
  let f = formatters.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat('zh-CN', options)
    formatters.set(key, f)
  }
  return f
}

const CLOCK = { hour: '2-digit', minute: '2-digit', hour12: false }
const DAY = { month: '2-digit', day: '2-digit' }
const STAMP = { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }

/** 时刻，如 23:15 */
export const clock = (date) => formatter('time', CLOCK).format(date)
/** 日期，如 12/19 */
export const day = (date) => formatter('date', DAY).format(date)
/** 日期加时刻，如 12/19 23:15；withSeconds 时带秒 */
export const stamp = (date, withSeconds = false) => formatter('time', withSeconds ? { ...STAMP, second: '2-digit' } : STAMP).format(date)
