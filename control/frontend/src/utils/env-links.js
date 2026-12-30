/**
 * 从控制台打开开发 / 生产环境里的页面时，实际该用哪个地址（TASK-11-CLOSE）。
 *
 * 控制台和应用在同一个主机名上（按 IP 和端口访问）时，浏览器的 Cookie 不分端口，应用页面请求控制台接口时自然带着控制台的登录，
 * 首页读得到应用列表。换成域名之后两边是不同的主机名，浏览器不会把控制台的登录发给应用：开发环境整站要授权，打开时会被公网入口
 * 引导着走一遍授权再回来；生产环境默认公开，首页直接就打开了，应用列表却读不到（401）——这就是首页没有应用列表的原因。
 *
 * 所以两边不是同一个主机名、并且公网入口的授权路径两边都接好了的时候，控制台里指向这两个环境的链接改走控制台的入口
 * /__devforge/entry-<dev|prod>/<原路径>：已登录就直接放行，并在应用的主机名上留下它自己的授权，之后首页的应用列表和
 * 受保护的页面都读得到；没有登录时回到控制台首页（登录页），和原来一样。
 *
 * “两边都接好了”要真的试过才算，试不通就仍然用原来的地址（自己另配了反向代理、没有用公网入口模板的部署不受影响）：
 *   - 控制台这边：/__devforge/entry-…/ 有没有人接到控制台（接到时它一定回答一个跳转）
 *   - 应用那边：  /__devforge/auth 有没有人接到控制台（只有公网入口模板会这样代理；靠它回答的一张探测图片确认）
 */
export const PING_QUERY = 'devforge_ping'
const PROBE_PATH = '__devforge-probe'
export const KINDS = ['dev', 'prod']

/**
 * 控制台和应用不在同一个主机名上时，浏览器才不会把控制台的登录带给应用。
 * 比的是主机名（不含端口）：浏览器的 Cookie 不分端口，同一个主机名上的不同端口本来就共用登录
 */
export function needsEntry(base, consoleHostname) {
  try {
    const url = new URL(String(base))
    return !!url.hostname && url.hostname !== String(consoleHostname || '').trim().toLowerCase()
  } catch {
    return false
  }
}

/**
 * 控制台这边：入口路径有没有接到控制台。
 * 接到了它一定回答跳转（已登录：带着令牌去应用主机名，令牌 60 秒内只能用一次，这里不用它；未登录：回控制台首页）。
 * redirect: 'manual' 时浏览器不跟随，页面只看得到“这是一次跳转”（opaqueredirect），读不到跳去哪里；没有人接时是普通的 404。
 */
export async function consoleHasEntry(kind, fetchImpl) {
  if (!KINDS.includes(kind) || typeof fetchImpl !== 'function') return false
  try {
    const res = await fetchImpl(`/__devforge/entry-${kind}/${PROBE_PATH}`, { redirect: 'manual', cache: 'no-store', credentials: 'same-origin' })
    return !!res && res.type === 'opaqueredirect'
  } catch {
    return false
  }
}

/** 应用那边：/__devforge/auth 有没有接到控制台。接到的话它回答一张 1×1 的图片，图片能画出来才算；超时、报错都算没有 */
export function appHasEntry(origin, ImageImpl, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let img
    try {
      if (typeof ImageImpl !== 'function') throw new Error('no Image')
      img = new ImageImpl()
    } catch {
      resolve(false)
      return
    }
    let done = false
    const finish = (ok) => {
      if (done) return
      done = true
      img.onload = img.onerror = null
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    img.onload = () => finish(true)
    img.onerror = () => finish(false)
    img.src = `${origin}/__devforge/auth?${PING_QUERY}=1`
  })
}
