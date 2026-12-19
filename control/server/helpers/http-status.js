/**
 * 从错误对象取 HTTP 状态码（TASK-05）。
 *
 * 业务代码用 `Object.assign(new Error(message), { status: 404 })` 标明应答的状态码。
 * 但别的来源的错误也可能带 status 字段，含义完全不同 —— 例如 execSync / spawn 失败时 error.status 是子进程的退出码（1、3、125…）。
 * 把退出码直接交给 res.status() 会抛 RangeError，没人接住就会让整个服务退出（TASK-05 隔离实例测试里实际出现过：
 * 模型配置的安装脚本以 3 退出，接口应答时崩溃）。
 * 所以只接受 400–599 的整数，其余一律按 500 处理。
 */
export function httpStatusOf(error) {
  const status = error?.status;
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}
