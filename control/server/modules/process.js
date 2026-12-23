import { exec } from 'child_process';
import { dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// 容器名称
const APP_CONTAINER = process.env.APP_CONTAINER_NAME || 'digital-avatar-app-dev';
const APP_PROD_CONTAINER = process.env.APP_PROD_CONTAINER_NAME || 'digital-avatar-app-prod';
const CONTROL_CONTAINER = process.env.CONTROL_CONTAINER_NAME || 'digital-avatar-control';

// 日志过滤标记：与各容器启动脚本打印的横幅一致。升级前启动的容器，日志里的横幅还是旧名称（Digital Avatar），一并识别
const APP_MARKERS = ['DevForge - 应用容器', 'Digital Avatar - 应用容器'];
const CONTROL_MARKERS = ['DevForge - 控制容器', 'Digital Avatar - 控制容器'];

let isStarting = false;
let isStopping = false;

/**
 * 执行 Docker 命令
 */
function dockerExec(command) {
  return new Promise((resolve, reject) => {
    exec(command, { timeout: 30000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        console.error(`[Docker] 命令失败: ${command}`, stderr);
        reject(new Error(stderr || error.message));
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

/**
 * 从日志中截取最后一次重启后的内容。
 * marker 可以是一个字符串，也可以是多个候选字符串组成的数组（任一出现都算）。
 * 注意：字符串不能直接 for…of 遍历，那样会按单个字符去匹配。
 */
function filterFromLastRestart(logs, marker) {
  const markers = Array.isArray(marker) ? marker : [marker];
  const lines = logs.split('\n');
  let lastMarkerIdx = -1;
  for (let i = lines.length - 1; i >= 0 && lastMarkerIdx === -1; i--) {
    for (const m of markers) {
      if (lines[i].includes(m)) {
      if (lines[i].includes(marker)) {
        lastMarkerIdx = i;
        break;
      }
    }
  }
  if (lastMarkerIdx === -1) return logs;
  return lines.slice(lastMarkerIdx).join('\n');
}

/**
 * 启动应用容器
 */
export async function startAppProject() {
  if (isStarting) return { success: false, message: '正在启动中' };
  if (isStopping) return { success: false, message: '正在停止中' };

  isStarting = true;
  try {
    console.log(`[Process] 启动应用容器: ${APP_CONTAINER}`);
    await dockerExec(`docker start ${APP_CONTAINER}`);
    await new Promise(r => setTimeout(r, 3000));
    return { success: true };
  } catch (error) {
    throw new Error(`启动应用容器失败: ${error.message}`);
  } finally {
    isStarting = false;
  }
}

/**
 * 停止应用容器
 */
export async function stopAppProject() {
  if (isStopping) return { success: false, message: '正在停止中' };
  isStopping = true;
  try {
    console.log(`[Process] 停止应用容器: ${APP_CONTAINER}`);
    await dockerExec(`docker stop ${APP_CONTAINER}`);
    return { success: true };
  } catch (error) {
    throw new Error(`停止应用容器失败: ${error.message}`);
  } finally {
    isStopping = false;
  }
}

/**
 * 重启应用容器
 * 互斥：一次重启还在进行时，再次调用不会再重启一遍，而是等同一次结束（两个任务同时改动页面时不会并发重启同一个服务）
 */
let restartInProgress = null;

export async function restartAppProject() {
  if (restartInProgress) return restartInProgress;
  restartInProgress = (async () => {
    console.log(`[Process] 重启应用容器: ${APP_CONTAINER}`);
    try {
      await dockerExec(`docker restart ${APP_CONTAINER}`);
      await new Promise(r => setTimeout(r, 3000));
      return { success: true };
    } catch (error) {
      throw new Error(`重启应用容器失败: ${error.message}`);
    }
  })();
  try {
    return await restartInProgress;
  } finally {
    restartInProgress = null;
  }
}

/**
 * 应用的前端开发服务器和后端是否真的在响应。
 * 容器在运行不代表服务正常：后端启动失败时 node --watch 会不停地重新启动它，容器状态一直是"运行中"。
 * 请求从应用容器内部发起（不依赖控制容器到应用容器的网络），返回 { frontend, backend }；
 * 无法确认时（命令本身失败，例如容器没有运行）返回 null，调用方退回到只看容器状态。
 */
export async function checkAppServices() {
  const script = "Promise.all(['http://127.0.0.1:3001/api/app/health','http://127.0.0.1:5174/'].map(u=>fetch(u,{signal:AbortSignal.timeout(4000)}).then(r=>r.ok,()=>false))).then(a=>{console.log(JSON.stringify(a))})";
  try {
    const out = await dockerExec(`docker exec ${APP_CONTAINER} node -e "${script}"`);
    const [backend, frontend] = JSON.parse(out.trim().split('\n').pop());
    return { frontend: frontend === true, backend: backend === true };
  } catch {
    return null;
  }
}

/**
 * 获取应用容器日志（从最后一次重启开始）
 */
export async function getAppLogs(tail = 200) {
  try {
    const logs = await dockerExec(`docker logs --tail ${tail} ${APP_CONTAINER} 2>&1`);
    return filterFromLastRestart(logs, APP_MARKERS);
  } catch {
    return '';
  }
}

/**
 * 获取应用容器增量日志
 */
export async function getAppLogsSince(sinceSeconds = 5) {
  try {
    const logs = await dockerExec(`docker logs --since ${sinceSeconds}s ${APP_CONTAINER} 2>&1`);
    return logs;
  } catch {
    return '';
  }
}

/**
 * 获取控制容器日志（从最后一次重启开始）
 */
export async function getControlLogs(tail = 200) {
  try {
    const logs = await dockerExec(`docker logs --tail ${tail} ${CONTROL_CONTAINER} 2>&1`);
    return filterFromLastRestart(logs, CONTROL_MARKERS);
  } catch {
    return '';
  }
}

/**
 * 获取控制容器增量日志
 */
export async function getControlLogsSince(sinceSeconds = 5) {
  try {
    const logs = await dockerExec(`docker logs --since ${sinceSeconds}s ${CONTROL_CONTAINER} 2>&1`);
    return logs;
  } catch {
    return '';
  }
}

/**
 * 获取应用容器状态
 */
export async function getAppStatus() {
  try {
    const running = await dockerExec(
      `docker inspect --format '{{.State.Running}}' ${APP_CONTAINER}`
    );
    const isRunning = running.replace(/'/g, '') === 'true';

    return {
      frontend: { running: isRunning, port: 5174 },
      server: { running: isRunning, port: 3001 },
      isStarting,
      isStopping
    };
  } catch {
    return {
      frontend: { running: false, port: 5174 },
      server: { running: false, port: 3001 },
      isStarting,
      isStopping
    };
  }
}

// ==================== 生产容器管理 ====================

let isProdStarting = false;
let isProdStopping = false;

/**
 * 启动生产容器
 */
export async function startAppProd() {
  if (isProdStarting) return { success: false, message: '正在启动中' };
  if (isProdStopping) return { success: false, message: '正在停止中' };

  isProdStarting = true;
  try {
    console.log(`[Process] 启动生产容器: ${APP_PROD_CONTAINER}`);
    await dockerExec(`docker start ${APP_PROD_CONTAINER}`);
    await new Promise(r => setTimeout(r, 5000));
    return { success: true };
  } catch (error) {
    throw new Error(`启动生产容器失败: ${error.message}`);
  } finally {
    isProdStarting = false;
  }
}

/**
 * 停止生产容器
 */
export async function stopAppProd() {
  if (isProdStopping) return { success: false, message: '正在停止中' };
  isProdStopping = true;
  try {
    console.log(`[Process] 停止生产容器: ${APP_PROD_CONTAINER}`);
    await dockerExec(`docker stop ${APP_PROD_CONTAINER}`);
    return { success: true };
  } catch (error) {
    throw new Error(`停止生产容器失败: ${error.message}`);
  } finally {
    isProdStopping = false;
  }
}

/**
 * 重启生产容器（重新构建前端并启动）
 */
export async function restartAppProd() {
  console.log(`[Process] 重启生产容器: ${APP_PROD_CONTAINER}`);
  try {
    await dockerExec(`docker restart ${APP_PROD_CONTAINER}`);
    await new Promise(r => setTimeout(r, 5000));
    return { success: true };
  } catch (error) {
    throw new Error(`重启生产容器失败: ${error.message}`);
  }
}

/**
 * 获取生产容器日志
 */
export async function getAppProdLogs(tail = 200) {
  try {
    const logs = await dockerExec(`docker logs --tail ${tail} ${APP_PROD_CONTAINER} 2>&1`);
    return filterFromLastRestart(logs, '应用容器（生产模式）');
  } catch {
    return '';
  }
}

/**
 * 获取生产容器状态
 */
export async function getAppProdStatus() {
  try {
    const running = await dockerExec(
      `docker inspect --format '{{.State.Running}}' ${APP_PROD_CONTAINER}`
    );
    const isRunning = running.replace(/'/g, '') === 'true';

    return {
      running: isRunning,
      port: 3001,
      isStarting: isProdStarting,
      isStopping: isProdStopping
    };
  } catch {
    return {
      running: false,
      port: 3001,
      isStarting: isProdStarting,
      isStopping: isProdStopping
    };
  }
}
