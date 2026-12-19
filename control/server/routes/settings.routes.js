import { httpStatusOf } from '../helpers/http-status.js';
import express from 'express';
import { resolve as pathResolve, dirname } from 'path';
import { readFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { sqliteDb } from '../modules/sqlite.js';
import { redactSecrets } from '../helpers/redact.js';
import {
  getDefaultProfile, createProfile, updateProfile, deleteProfile, setProfileEnabled, countProfileUsage, scrubDetail
} from '../modules/model-profiles.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const router = express.Router();

// ==================== 健康检查 ====================

router.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ==================== 前端配置 ====================

router.get('/api/config', (req, res) => {
  res.json({
    appExternalUrl: process.env.APP_EXTERNAL_URL || 'http://localhost:5174',
    appProdExternalUrl: process.env.APP_PROD_EXTERNAL_URL || ''
  });
});

// ==================== 设置 API（DB 持久化） ====================

const DEFAULT_SETTINGS = {
  uiStyle: '黑白新粗野风格（Neo-Brutalism），使用 Tailwind CSS 4。纯黑白配色为主，粗黑边框（2-4px solid black），无圆角或极小圆角，粗体大字排版，强对比色块，按钮带实色阴影偏移（shadow-[4px_4px_0_black]），布局大胆直接，留白克制。响应式设计，移动端友好。'
};

// 从旧 settings.json 迁移数据到 DB（仅执行一次）
const settingsJsonPath = pathResolve(__dirname, '..', 'settings.json');

async function migrateFromJsonIfNeeded() {
  try {
    if (!existsSync(settingsJsonPath)) return;
    const fileData = JSON.parse(readFileSync(settingsJsonPath, 'utf8'));
    // 检查 DB 中是否已有数据
    const existing = await readSettings();
    const hasDbData = Object.keys(existing).some(k => k !== 'uiStyle' || existing[k] !== DEFAULT_SETTINGS.uiStyle);
    if (hasDbData) return; // DB 已有自定义数据，不覆盖

    for (const [key, value] of Object.entries(fileData)) {
      await writeSetting(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
    console.log('[Settings] 已从 settings.json 迁移到数据库');
  } catch (e) {
    console.error('[Settings] 迁移失败:', e.message);
  }
}

async function readSettings() {
  const result = { ...DEFAULT_SETTINGS };
  const applyRows = (rows) => {
    rows.forEach(row => {
      try { result[row.key] = JSON.parse(row.value); } catch { result[row.key] = row.value; }
    });
  };
  try {
    applyRows(sqliteDb.prepare('SELECT key, value FROM settings').all());
  } catch (e) {
    console.error('[Settings] 读取失败:', e.message);
  }
  return result;
}

async function writeSetting(key, value) {
  const strValue = typeof value === 'string' ? value : JSON.stringify(value);
  sqliteDb.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime(\'now\')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime(\'now\')'
  ).run(key, strValue);
}

// 启动时迁移
migrateFromJsonIfNeeded();

// 导出供其他模块使用
export { readSettings };

// 注意：readSettings() 的原始结果含有明文的模型密钥，只能由服务端自己使用。
// 对外返回（包括这个通用接口）一律先经 redactSecrets() 脱敏；密钥的读写请走下面各自的专用接口。
router.get('/api/settings', async (req, res) => {
  res.json({ success: true, data: redactSecrets(await readSettings()) });
});

router.post('/api/settings', async (req, res) => {
  try {
    const current = await readSettings();
    const merged = { ...current, ...req.body };
    for (const [key, value] of Object.entries(req.body)) {
      await writeSetting(key, value);
    }
    res.json({ success: true, data: redactSecrets(merged) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ==================== Claude Code 配置 API（兼容旧接口） ====================
// 模型配置从 TASK-05 起是多份独立的配置（modules/model-profiles.js）。
// 下面三个接口保留原有的地址和返回结构，读写的是其中的"默认配置"：旧版界面、脚本，以及回滚后的旧代码不受影响。
// 密钥的写入和脱敏规则都在 model-profiles.js 里，这里不直接碰密钥。

function maskKey(key) {
  if (!key || key.length <= 4) return key ? '****' : '';
  return '****' + key.slice(-4);
}

router.get('/api/settings/claude-config', (req, res) => {
  try {
    const def = getDefaultProfile();
    if (!def) return res.json({ success: true, data: null });
    res.json({
      success: true,
      data: {
        provider: def.provider,
        apiKey: maskKey(def.apiKey),
        hasApiKey: !!def.apiKey,
        model: def.model,
        baseUrl: def.baseUrl,
        proxyUrl: def.proxyUrl,
        proxyKey: maskKey(def.proxyKey),
        hasProxyKey: !!def.proxyKey
      }
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/api/settings/claude-config', async (req, res) => {
  try {
    const { provider, apiKey, model, baseUrl, proxyUrl, proxyKey } = req.body;
    if (!provider) return res.status(400).json({ success: false, error: '请选择提供商' });

    // 合并规则不变：前端没发送密钥（或发来的是掩码）时保留原密钥
    const payload = { provider, apiKey, model, baseUrl, proxyUrl, proxyKey };
    const def = getDefaultProfile();
    if (def) await updateProfile(def.id, payload);
    else await createProfile({ ...payload, name: '默认配置' });

    res.json({ success: true });
  } catch (e) {
    // 配置文件 / 安装脚本的报错里可能带着命令原文（含密钥），抹掉后再记录和返回
    console.error('[Settings] Claude 配置保存失败:', scrubDetail(e.message));
    res.status(httpStatusOf(e)).json({ success: false, error: scrubDetail(e.message) });
  }
});

router.delete('/api/settings/claude-config', async (req, res) => {
  try {
    const def = getDefaultProfile();
    if (def) {
      // 有会话在用时保留这份配置（会话历史要能对上当时用的模型），只停用它并取消默认
      if (countProfileUsage(def.id) > 0) await setProfileEnabled(def.id, false);
      else await deleteProfile(def.id);
    }
    res.json({ success: true });
  } catch (e) {
    console.error('[Settings] Claude 配置清除失败:', scrubDetail(e.message));
    res.status(httpStatusOf(e)).json({ success: false, error: scrubDetail(e.message) });
  }
});
// ==================== LLM 配置 API ====================

router.get('/api/settings/llm-config', async (req, res) => {
  try {
    // 优先读 DB（新 key），其次旧 key，最后环境变量
    const settings = await readSettings();
    const dbConfig = settings.llmConfig;
    if (dbConfig && dbConfig.apiKey) {
      return res.json({
        success: true,
        data: {
          apiKey: maskKey(dbConfig.apiKey),
          hasApiKey: true,
          model: dbConfig.model || 'google/gemini-2.5-flash',
          baseUrl: dbConfig.baseUrl || '',
          source: 'db'
        }
      });
    }
    // 环境变量（兼容新旧变量名）
    const envKey = process.env.LLM_API_KEY;
    if (envKey) {
      return res.json({
        success: true,
        data: {
          apiKey: maskKey(envKey),
          hasApiKey: true,
          model: process.env.LLM_MODEL || 'google/gemini-2.5-flash',
          baseUrl: process.env.LLM_BASE_URL || '',
          source: 'env'
        }
      });
    }
    res.json({ success: true, data: null });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/api/settings/llm-config', async (req, res) => {
  try {
    const { apiKey, model, baseUrl } = req.body;
    const settings = await readSettings();
    const oldConfig = settings.llmConfig || {};

    const newConfig = {
      apiKey: (apiKey && !apiKey.startsWith('****')) ? apiKey : oldConfig.apiKey || '',
      model: model || 'google/gemini-2.5-flash',
      baseUrl: baseUrl || ''
    };

    await writeSetting('llmConfig', newConfig);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.delete('/api/settings/llm-config', async (req, res) => {
  try {
    sqliteDb.prepare('DELETE FROM settings WHERE key = ?').run('llmConfig');
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ==================== UI 风格生成 AI 配置 API ====================

router.get('/api/settings/stylegen-config', async (req, res) => {
  try {
    const settings = await readSettings();
    const config = settings.styleGenConfig;
    if (config && config.apiKey) {
      return res.json({
        success: true,
        data: {
          apiKey: maskKey(config.apiKey),
          hasApiKey: true,
          model: config.model || 'gemini-3.1-pro-preview',
          baseUrl: config.baseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai'
        }
      });
    }
    res.json({ success: true, data: null });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/api/settings/stylegen-config', async (req, res) => {
  try {
    const { apiKey, model, baseUrl } = req.body;
    const settings = await readSettings();
    const oldConfig = settings.styleGenConfig || {};

    const newConfig = {
      apiKey: (apiKey && !apiKey.startsWith('****')) ? apiKey : oldConfig.apiKey || '',
      model: model || 'gemini-3.1-pro-preview',
      baseUrl: baseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai'
    };

    await writeSetting('styleGenConfig', newConfig);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.delete('/api/settings/stylegen-config', async (req, res) => {
  try {
    sqliteDb.prepare('DELETE FROM settings WHERE key = ?').run('styleGenConfig');
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ==================== Flow 配置 API ====================

router.get('/api/settings/flow-config', async (req, res) => {
  try {
    const settings = await readSettings();
    const config = settings.flowConfig || { enabled: false, plannerModel: 'openai/gpt-5.4' };
    res.json({ success: true, data: redactSecrets(config) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/api/settings/flow-config', async (req, res) => {
  try {
    const current = await readSettings();
    const oldConfig = current.flowConfig || {};
    const newConfig = { ...oldConfig, ...req.body };
    await writeSetting('flowConfig', newConfig);
    res.json({ success: true, data: newConfig });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ==================== 智创分析 AI 配置 API ====================

router.get('/api/settings/cocreate-config', async (req, res) => {
  try {
    const settings = await readSettings();
    const config = settings.cocreateConfig || { model: 'gpt-4o', baseUrl: 'https://api.openai.com/v1' };
    res.json({
      success: true,
      data: {
        apiKey: maskKey(config.apiKey),
        hasApiKey: !!config.apiKey,
        model: config.model || 'gpt-4o',
        baseUrl: config.baseUrl || 'https://api.openai.com/v1',
      }
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/api/settings/cocreate-config', async (req, res) => {
  try {
    const { apiKey, model, baseUrl } = req.body;
    const current = await readSettings();
    const oldConfig = current.cocreateConfig || {};
    const newConfig = {
      apiKey: (apiKey && !apiKey.startsWith('****')) ? apiKey : oldConfig.apiKey || '',
      model: model || oldConfig.model || 'gpt-4o',
      baseUrl: baseUrl || oldConfig.baseUrl || 'https://api.openai.com/v1',
    };
    await writeSetting('cocreateConfig', newConfig);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.delete('/api/settings/cocreate-config', async (req, res) => {
  try {
    sqliteDb.prepare('DELETE FROM settings WHERE key = ?').run('cocreateConfig');
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ==================== 导出域名配置 API ====================

router.get('/api/settings/export-domain', async (req, res) => {
  const settings = await readSettings();
  res.json({ success: true, data: { domain: settings.exportDomain || '' } });
});

router.post('/api/settings/export-domain', async (req, res) => {
  try {
    const { domain } = req.body;
    await writeSetting('exportDomain', domain || '');
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

export default router;
