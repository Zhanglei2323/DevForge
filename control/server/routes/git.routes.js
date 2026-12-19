import express from 'express';
import { getGitStatus, getCommitHistory, checkoutCommit, getGitRemoteConfig, updateGitRemoteConfig, pushToRemote } from '../modules/git.js';
import { restartAppProject } from '../modules/process.js';
import { searchCommitHistory, isCommitHash, sameAsWorkingTree } from '../modules/git-history.js';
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

// 回退：所有应用共用同一个代码仓库，这里是"整体回退"，会影响每一个应用（不存在只回退其中一个应用的版本）。
// 只回退 DEV 的代码；PROD 要重新发布后才会变化
router.post('/api/git/checkout', async (req, res) => {
  try {
    const { hash } = req.body;
    if (!hash) return res.status(400).json({ success: false, error: 'hash 必填' });
    // 提交号会被拼进 git 命令：只接受十六进制的提交号
    if (!isCommitHash(hash)) return res.status(400).json({ success: false, error: '提交号格式不正确' });

    // 要回退到的版本和当前代码内容完全一样：如实说明，不让 git 报一条"没有可提交的改动"的原始错误
    if (await sameAsWorkingTree(hash).catch(() => false)) {
      return res.status(409).json({ success: false, error: '当前代码已经与这个版本一致，不需要回退' });
    }
    const result = await checkoutCommit(hash);
    if (!result.success) return res.status(500).json({ success: false, error: result.error });

    // 回滚后重启应用容器
    try {
      await restartAppProject();
    } catch (e) {
      console.error('[Git] Restart after checkout failed:', e.message);
    }

    // scope：明确告知这是整体仓库的回退（界面据此说明影响范围，不冒充单个项目的回退）
    res.json({ success: true, data: { ...result, scope: 'repository', affects: 'all-apps', prodNeedsPublish: true } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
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
