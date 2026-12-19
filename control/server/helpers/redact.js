/**
 * 敏感字段脱敏 —— 用于会整体返回设置内容的接口。
 *
 * 各类模型配置的专用接口（/api/settings/claude-config 等）一直是脱敏返回的，
 * 但通用的 /api/settings 会把整份设置原样返回，其中包括明文的模型密钥。
 * 这里按字段名识别密钥类的字符串字段并统一替换为掩码。
 */

// 字段名以此结尾的视为密钥：apiKey、proxyKey、accessToken、password、secret …
const SECRET_KEY = /(key|token|secret|password|passwd|credential)s?$/i;

/**
 * 脱敏格式与专用接口保持一致：空值保持为空，其余只保留末 4 位。
 * 非字符串（如 hasApiKey: true）原样返回。
 */
export function maskSecret(value) {
  if (typeof value !== 'string' || !value) return value;
  return value.length <= 4 ? '****' : '****' + value.slice(-4);
}

/**
 * 返回深拷贝后的结果：所有名字像密钥的字符串字段都被替换为掩码，其余内容不变。
 */
export function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? maskSecret(item) : redactSecrets(item);
    }
    return out;
  }
  return value;
}

/**
 * 页面记录通过接口返回之前，去掉访问口令（TASK-04A 的 U12）。
 * 口令仍按原样保存在数据库里，导出模块在服务端内部照常使用；这里只是不再把明文发给浏览器。
 * 用 hasAuthPassword 告知是否已经设置过口令。
 */
export function withoutPageSecret(page) {
  if (!page || typeof page !== 'object') return page;
  const { auth_password, ...rest } = page;
  return { ...rest, hasAuthPassword: !!auth_password };
}
