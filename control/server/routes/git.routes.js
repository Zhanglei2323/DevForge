import express from 'express';
import { getGitStatus, getCommitHistory, getGitRemoteConfig, updateGitRemoteConfig, pushToRemote } from '../modules/git.js';
import { planRollback, executeRollback } from '../modules/version-rollback.js';
import { httpStatusOf } from '../helpers/http-status.js';
import { restartAppProject } from '../modules/process.js';
import { searchCommitHistory, isCommitHash } from '../modules/git-history.js';
import { getVersionOverview } from '../modules/publish.js';

const router = express.Router();

// ==================== Git API ====================

router.get('/api/git/status', async (req, res) => {
  try {
    const data = await getGitStatus();
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 提交历史。TASK-05 起支持按提交信息搜索（q）和分页（limit / offset）；不传参数时返回最近 30 条，
// 每项的原有字段（hash、message、date、current）不变，另带完整提交号和作者
router.get('/api/git/commits', async (req, res) => {
  try {
    const result = await searchCommitHistory({ q: req.query.q, limit: req.query.limit, offset: req.query.offset });
    if (result.data.length || !result.error) return res.json({ success: true, ...result });
    // 新的查询方式没有拿到结果（例如 git 版本不支持某个参数）：退回原来的查询，返回的字段保持一致
    const data = await getCommitHistory(result.limit);
    res.json({ success: true, data: result.offset ? [] : data, total: data.length, limit: result.limit, offset: result.offset, q: result.q });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// DEV 与 PROD 各自运行的版本（TASK-05）
router.get('/api/git/versions', async (req, res) => {
  try {
    res.json({ success: true, data: await getVersionOverview() });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 版本回退（TASK-12 重做） ====================
// 所有应用共用同一个代码仓库，这里是“整体回退”：受版本管理的代码和文件结构回到指定版本，会影响每一个应用。
// 只回退 DEV 的代码；PROD 要重新发布后才会变化。
// 怎么做在 modules/version-rollback.js 与 helpers/version-rollback.js：
//   还原被修改和被删除的文件、移走目标版本之后新增的受管文件、同步应用登记（代码里没有的撤销、缺的补回）；
//   业务数据、上传文件、密钥与环境配置、没有被版本管理的文件一律不动；不用 git clean / reset --hard；
//   回退之前先自动保存未提交的改动、另记一个恢复点；中途失败时恢复到回退之前的状态。

// 回退之前的影响范围。界面先展示它，用户确认后把其中的 token 带回来执行：
// 执行时会重新计算一遍，和用户刚才看到的不一致就拒绝（代码或登记在这期间有了变化）
router.get('/api/git/rollback-plan', async (req, res) => {
  try {
    const hash = typeof req.query.hash === 'string' ? req.query.hash : '';
    // 提交号会被拼进 git 命令：只接受十六进制的提交号
    if (!isCommitHash(hash)) return res.status(400).json({ success: false, error: '提交号格式不正确' });
    res.json({ success: true, data: await planRollback(hash) });
  } catch (error) {
    res.status(httpStatusOf(error)).json({ success: false, error: error.message });
  }
});

router.post('/api/git/checkout', async (req, res) => {
  try {
    const { hash } = req.body;
    if (!hash) return res.status(400).json({ success: false, error: 'hash 必填' });
    if (!isCommitHash(hash)) return res.status(400).json({ success: false, error: '提交号格式不正确' });
    const result = await executeRollback(hash, req.body?.token);
    // 回滚后重启应用容器。重启没有成功时如实告诉界面：预览可能还是回退之前的代码，依赖清单有变化时也没有重新安装
    let devRestart = 'ok';
    try {
      await restartAppProject();
    } catch (e) {
      devRestart = 'failed';
      console.error('[Git] Restart after checkout failed:', e.message);
    }
    res.json({ success: true, data: { ...result, devRestart } });
  } catch (error) {
    // 不能回退的原因（可能有几条）、回退失败后有没有恢复到回退之前，都如实带回给界面
    res.status(httpStatusOf(error)).json({
      success: false,
      error: error.message,
      ...(Array.isArray(error.reasons) ? { reasons: error.reasons } : {}),
      ...(error.rolledBack === undefined ? {} : { rolledBack: error.rolledBack, rollbackNote: error.rollbackNote || '' })
    });
  }
});

// ==================== Git 远程配置 API ====================

router.get('/api/git/remote-config', (req, res) => {
  try {
    const data = getGitRemoteConfig();
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/git/remote-config', async (req, res) => {
  try {
    const { repoUrl, token } = req.body;
    await updateGitRemoteConfig(repoUrl, token);
    res.json({ success: true, data: getGitRemoteConfig() });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/git/push', async (req, res) => {
  try {
    await pushToRemote();
    res.json({ success: true, message: 'Push 成功' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
