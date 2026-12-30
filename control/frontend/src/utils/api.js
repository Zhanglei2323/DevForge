/**
 * 控制台接口请求的统一结果（TASK-11）。
 *
 * 每次请求都不会抛出异常，只返回两种结果之一：
 *   成功  { ok: true,  status, data, raw }                     raw 是接口的完整应答，data 是其中的 data 字段
 *   失败  { ok: false, status, kind, label, error, raw }       kind 见 ERROR_KIND，error 是可以直接显示给用户的原因
 *
 * 区分失败的原因，是为了让界面如实说明“没有读到”，而不是显示成“没有数据”：
 *   network       网络异常       请求没有发出去、没有等到应答，或浏览器报告已断网
 *   unauthorized  登录已失效     401（登录接口本身除外：那里的 401 表示账号或密码不对）
 *   forbidden     请求被拒绝     403（例如来源校验没有通过）
 *   rate          操作过于频繁   429（公网入口对登录的限速）
 *   server        服务器异常     5xx
 *   parse         数据解析异常   应答不是预期的 JSON，或者格式不对
 *   request       请求未被接受   其余 4xx，以及接口用 success:false 说明的业务原因（如“项目不存在”）
 *   browser       浏览器不兼容   当前浏览器缺少发起请求所需的能力
 *
 * 这里只整理结果，不弹提示、不改界面：怎么显示由调用它的模块决定。
 * 原因文字里只有状态码和接口自己给出的说明，不附带请求内容、地址或内部细节。
 */
const API = ''

export const ERROR_KIND = {
  network: '网络异常',
  unauthorized: '登录已失效',
  forbidden: '请求被拒绝',
  rate: '操作过于频繁',
  server: '服务器异常',
  parse: '数据解析异常',
  request: '请求未被接受',
  browser: '浏览器不兼容'
}

const fail = (kind, error, status = 0, raw = null) => ({ ok: false, kind, label: ERROR_KIND[kind], error, status, raw })
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false

/**
 * 发一个请求。
 *   options.method      默认 GET
 *   options.body        请求体：普通对象按 JSON 发送；FormData 原样发送（不设置 Content-Type）
 *   options.headers     追加的请求头
 *   options.timeoutMs   最长等待时间；默认 GET 20 秒、其余 60 秒，传 0 表示一直等
 *   options.plain       成功时 data 取整个应答（/api/config 这类不带 success / data 结构的接口）
 *   options.login       这是登录接口：401 按“账号或密码不对”处理，而不是“登录已失效”
 */
export async function request(path, options = {}) {
  if (typeof fetch !== 'function') return fail('browser', '当前浏览器不支持发起接口请求')
  const method = (options.method || 'GET').toUpperCase()
  const hasBody = options.body !== undefined && options.body !== null
  const isForm = typeof FormData !== 'undefined' && hasBody && options.body instanceof FormData
  const init = { method }
  if (hasBody) init.body = isForm ? options.body : JSON.stringify(options.body)
  const headers = {}
  if (hasBody && !isForm) headers['Content-Type'] = 'application/json'
  Object.assign(headers, options.headers || {})
  if (Object.keys(headers).length) init.headers = headers
  // 接口数据一律不进浏览器缓存：同一账号在任何设备上看到的都是控制台此刻的数据
  if (method === 'GET') init.cache = 'no-store'

  // 等待上限：超时按网络异常处理（请求可能还在服务端继续，界面提示“没有及时应答”）
  let timer = null
  if (options.timeoutMs !== 0 && typeof AbortController === 'function') {
    const limit = options.timeoutMs !== undefined ? options.timeoutMs : (method === 'GET' ? 20000 : 60000)
    const controller = new AbortController()
    timer = setTimeout(() => controller.abort(), limit)
    init.signal = controller.signal
  }

  let res
  try {
    res = await fetch(`${API}${path}`, init)
  } catch (e) {
    if (timer) clearTimeout(timer)
    // 界面上显示为“类别：原因”（label：error），原因文字里不再重复类别名
    if (e && e.name === 'AbortError') return fail('network', '控制台没有及时应答（请求超时）')
    return fail('network', isOffline() ? '网络已断开' : '连不上控制台')
  }

  let data = null
  let jsonOk = false
  try {
    data = await res.json()
    jsonOk = true
  } catch {
    jsonOk = false
  }
  if (timer) clearTimeout(timer)

  const status = res.status
  const body = data && typeof data === 'object' ? data : null
  const said = body && typeof body.error === 'string' ? body.error : ''

  if (status === 401) {
    if (options.login) return fail('request', said || '用户名或密码错误', status, body)
    return fail('unauthorized', '登录已失效，请重新登录', status, body)
  }
  if (status === 403) return fail('forbidden', said || '请求被控制台拒绝', status, body)
  if (status === 429) return fail('rate', said || '操作太频繁，请稍后再试', status, body)
  // 5xx 的说明文字里带有服务端内部的报错信息：只告诉用户状态码，不带回界面
  if (status >= 500) return fail('server', `服务器异常（HTTP ${status}）`, status, body)
  // 登录接口的限速页、被代理改写的应答等：状态码正常但内容不是接口的数据
  if (!jsonOk || !body || typeof body !== 'object') return fail('parse', '控制台返回的内容无法解析（不是预期的数据格式）', status, null)
  if (body.success === false) return fail('request', said || `请求未被接受（HTTP ${status}）`, status, body)

  return { ok: true, status, data: options.plain ? body : body.data, raw: body }
}

/**
 * 一行原因文字，用于提示：“类别：说明”（如“网络异常：连不上控制台”）；
 * 说明文字本身已经带着类别时（如“服务器异常（HTTP 500）”）不再重复类别名
 */
export const reasonOf = (res) => {
  if (!res || !res.label) return ''
  const error = res.error || ''
  return error.startsWith(res.label) ? error : `${res.label}：${error}`
}
