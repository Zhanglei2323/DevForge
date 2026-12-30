import express from 'express';
import { getSetting } from '../modules/settings-db.js';
import {
  PROVIDERS, listProfiles, getProfile, publicProfile, getDefaultProfile, createProfile, updateProfile, deleteProfile,
  setDefaultProfile, setProfileEnabled, testApiConnection, saveTestResult, scrubDetail, getConversationModelInfo, resumeCheckInfo
} from '../modules/model-profiles.js';
import { testCliConnection } from '../modules/model-test.js';
import { httpStatusOf } from '../helpers/http-status.js';
import { openAICompatGatewayInfo } from '../modules/openai-compat-gateway.js';

/**
 * 多模型配置接口（TASK-05）。全部需要控制台登录（authMiddleware）。
 * 密钥只进不出：写入用 POST / PUT，读取一律是脱敏后的形态（见 publicProfile）。
 */
const router = express.Router();

// 这次操作涉及的密钥：配置里已保存的 + 请求里新提交的
const secretsOf = (...sources) => sources.flatMap((s) => [s?.apiKey, s?.proxyKey]).filter(Boolean);

const fail = (res, error, secrets = []) => {
  // 配置文件 / 安装脚本的报错里可能带着命令原文或脚本的输出（含密钥）：先抹掉密钥再记录和返回
  const message = scrubDetail(error?.message || String(error), secrets);
  // error.status 可能是外部命令的退出码，不能直接当 HTTP 状态码用（见 helpers/http-status.js）
  const status = httpStatusOf(error);
  if (status >= 500) console.error('[ModelProfiles] 操作失败:', message);
  return res.status(status).json({ success: false, error: message });
};

const respondProfile = (res, profile) => res.json({ success: true, data: publicProfile(profile) });

// 提供方清单与固定参数（界面据此渲染表单）
router.get('/api/model-profiles/meta', (req, res) => {
  res.json({
    success: true,
    data: {
      providers: Object.values(PROVIDERS).map((p) => ({
        key: p.key, label: p.label, envBased: !!p.envBased, hasBaseUrl: !!p.hasBaseUrl, hasProxy: !!p.hasProxy,
        fixedBaseUrl: p.hasBaseUrl ? '' : (p.fixedBaseUrl || ''), defaultModel: p.defaultModel || '', hint: p.hint || '',
        apiTestSupported: !!p.envBased || !!p.hasProxy,
        // TASK-12 追加的“OpenAI 兼容接口”用到的三项：请求经由协议转换网关（wire）；密钥可以不填；接口地址输入框的示例文字
        wire: p.wire || '', apiKeyOptional: !!p.apiKeyOptional, baseUrlPlaceholder: p.baseUrlPlaceholder || 'https://api.anthropic.com'
      })),
      // “OpenAI 兼容接口”的协议转换网关有没有在运行（只影响这类提供方的配置）
      openaiCompatGateway: openAICompatGatewayInfo()
    }
  });
});

router.get('/api/model-profiles', (req, res) => {
  try {
    const data = listProfiles();
    const def = data.find((p) => p.isDefault && p.enabled) || null;
    res.json({ success: true, data: data.map((p) => publicProfile(p)), defaultId: def ? def.id : null });
  } catch (error) { fail(res, error); }
});

router.post('/api/model-profiles', async (req, res) => {
  try {
    respondProfile(res, await createProfile(req.body || {}));
  } catch (error) { fail(res, error, secretsOf(req.body)); }
});

router.put('/api/model-profiles/:id', async (req, res) => {
  try {
    respondProfile(res, await updateProfile(req.params.id, req.body || {}));
  } catch (error) { fail(res, error, secretsOf(getProfile(req.params.id), req.body)); }
});

router.delete('/api/model-profiles/:id', async (req, res) => {
  try {
    res.json(await deleteProfile(req.params.id));
  } catch (error) { fail(res, error, secretsOf(getProfile(req.params.id))); }
});

router.post('/api/model-profiles/:id/default', async (req, res) => {
  try {
    respondProfile(res, await setDefaultProfile(req.params.id));
  } catch (error) { fail(res, error, secretsOf(getProfile(req.params.id))); }
});

router.post('/api/model-profiles/:id/enabled', async (req, res) => {
  try {
    const enabled = req.body?.enabled === true || req.body?.enabled === 'true';
    respondProfile(res, await setProfileEnabled(req.params.id, enabled));
  } catch (error) { fail(res, error, secretsOf(getProfile(req.params.id))); }
});

// ==================== 连接测试 ====================
// 每次测试都是一次真实的调用（有费用）：限制频率；CLI 测试同一时间只跑一个
const lastTestAt = new Map();
const API_INTERVAL_MS = 3000;
const CLI_INTERVAL_MS = 15000;
let cliTestRunning = false;

const tooFrequent = (key, intervalMs) => {
  const last = lastTestAt.get(key) || 0;
  if (Date.now() - last < intervalMs) return Math.ceil((intervalMs - (Date.now() - last)) / 1000);
  lastTestAt.set(key, Date.now());
  return 0;
};

router.post('/api/model-profiles/:id/test-api', async (req, res) => {
  const profile = getProfile(req.params.id);
  if (!profile) return res.status(404).json({ success: false, error: '模型配置不存在' });
  const wait = tooFrequent(`api:${profile.id}`, API_INTERVAL_MS);
  if (wait) return res.status(429).json({ success: false, error: `测试太频繁，请 ${wait} 秒后再试` });
  try {
    const result = await testApiConnection(profile.id);
    saveTestResult(profile.id, 'api', result);
    res.json({ success: true, data: result, profile: publicProfile(getProfile(profile.id)) });
  } catch (error) { fail(res, error, secretsOf(profile)); }
});

router.post('/api/model-profiles/:id/test-cli', async (req, res) => {
  const profile = getProfile(req.params.id);
  if (!profile) return res.status(404).json({ success: false, error: '模型配置不存在' });
  // 脚本类提供商（智谱 / 代理模式）用的是全局配置：不是当前生效的那一份时，测出来的是别的配置的结果，没有意义
  if (!PROVIDERS[profile.provider].envBased && getSetting('modelGlobalProfileId') !== profile.id) {
    return res.status(400).json({ success: false, error: '这份配置通过官方安装脚本配置，只有设为默认配置后才能用 CLI 测试（现在生效的是另一份配置）' });
  }
  const wait = tooFrequent(`cli:${profile.id}`, CLI_INTERVAL_MS);
  if (wait) return res.status(429).json({ success: false, error: `测试太频繁，请 ${wait} 秒后再试` });
  if (cliTestRunning) return res.status(409).json({ success: false, error: '已有一个 CLI 测试正在进行，请稍候' });
  cliTestRunning = true;
  try {
    const result = await testCliConnection(profile.id);
    saveTestResult(profile.id, 'cli', result);
    res.json({ success: true, data: result, profile: publicProfile(getProfile(profile.id)) });
  } catch (error) {
    fail(res, error, secretsOf(profile));
  } finally {
    cliTestRunning = false;
  }
});

/** 当前会话选用的模型（发送消息前界面展示用）：会话选定的配置 → 默认配置 → CLI 全局配置 */
router.get('/api/model-profiles/runtime', (req, res) => {
  try {
    const info = getConversationModelInfo(typeof req.query.conversationId === 'string' ? req.query.conversationId : '');
    res.json({
      success: true,
      data: {
        selected: publicProfile(info.selected),
        default: publicProfile(info.default),
        effective: publicProfile(info.effective),
        usesFallback: info.usesFallback,
        usesGlobalConfig: info.usesGlobalConfig,
        resumeCheck: resumeCheckInfo(typeof req.query.conversationId === 'string' ? req.query.conversationId : '')
      }
    });
  } catch (error) { fail(res, error); }
});

export default router;
