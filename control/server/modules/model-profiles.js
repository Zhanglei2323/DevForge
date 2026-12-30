import { randomUUID } from 'crypto';
import { sqliteDb } from './sqlite.js';
import { getSetting, setSetting } from './settings-db.js';
import { maskSecret } from '../helpers/redact.js';
import { writeClaudeCliConfig, execSetupScript } from '../helpers/claude-cli-config.js';
import { OPENAI_OFFICIAL_BASE_URL } from '../helpers/openai-compat.js';
import { openAICompatGatewayUrl, callOpenAICompatible, UpstreamError } from './openai-compat-gateway.js';

/**
 * 多模型配置（TASK-05）。
 *
 * 每份配置 = 名称 + 服务提供方 + 接口地址 + 密钥 + 模型（+ 必要的其他参数）。任务执行时按会话选定的配置（没有则用默认配置）
 * 解析出一份运行时配置 { 模型, 环境变量 }，由 claude.js 写进该任务专属的临时设置文件交给 CLI（见 helpers/model-runtime-file.js）：
 *   - 并发任务各用各的密钥和模型，不经过共享的全局配置，不会串用；
 *   - 任务一旦开始，运行时配置就固定了，之后修改配置不影响它；
 *   - 密钥只存在数据库和 0600 的临时文件里，接口返回一律脱敏。
 *
 * 真实 CLI（2.1.350）实测得到的三条结论，决定了下面环境变量的写法：
 *   1. 命令行 --settings 里的值优先级最高（用户级 settings.json 的 env 块次之，进程环境变量最低）；
 *   2. 全局配置里残留的另一种凭据会被串用：只要 ANTHROPIC_AUTH_TOKEN 有值，正确的 ANTHROPIC_API_KEY 也用不了；
 *   3. 把残留项设为空字符串即可清掉（空值按"未设置"处理）。
 * 所以每份任务配置都会写明用哪一种凭据，并把另一种置空，同时把各个模型别名都指向本配置的模型。
 *
 * 智谱 / 代理模式通过官方安装脚本写入 CLI 的全局配置，无法按任务隔离：同一时间只有"默认配置"的那一份可用。
 *
 * “OpenAI 兼容接口”（TASK-12 期间追加）：CLI 只会说 Anthropic 协议，所以这类配置的接口地址指向控制服务里的协议转换网关
 * （modules/openai-compat-gateway.js，只监听容器内的 127.0.0.1），由它转换成 OpenAI Chat Completions 再转发到配置里填的地址。
 */

const nowIso = () => new Date().toISOString();
const all = (sql, ...params) => sqliteDb.prepare(sql).all(...params);
const one = (sql, ...params) => sqliteDb.prepare(sql).get(...params);
const run = (sql, ...params) => sqliteDb.prepare(sql).run(...params);

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,127}$/;
const URL_RE = /^https?:\/\/[^\s"'<>\\]+$/i;

export const PROVIDERS = {
  anthropic: {
    key: 'anthropic', label: 'Anthropic 兼容接口', envBased: true, auth: 'apiKey', hasBaseUrl: true, fixedBaseUrl: '',
    defaultModel: 'claude-sonnet-4-20250514', testPath: '/v1/messages',
    hint: 'Anthropic 官方接口，以及兼容 Anthropic Messages 接口的网关 / 中转服务（可填自定义接口地址）'
  },
  // OpenAI Chat Completions 格式的服务。请求经过控制服务里的协议转换网关（见文件头部的说明）；
  // apiKeyOptional：本地的 Ollama、LM Studio 这类服务不需要密钥，可以留空；baseUrlPlaceholder 给界面当输入框的示例
  openai: {
    key: 'openai', label: 'OpenAI 兼容接口', envBased: true, auth: 'apiKey', hasBaseUrl: true, fixedBaseUrl: '',
    defaultModel: '', testPath: '/chat/completions', apiKeyOptional: true, wire: 'openai',
    baseUrlPlaceholder: 'https://api.openai.com/v1',
    hint: 'OpenAI 官方接口，以及任何提供 /v1/chat/completions 的服务（中转、网关、本地的 Ollama / LM Studio 等）。'
      + '接口地址填到 /v1 这一级，例如 https://api.openai.com/v1，留空用 OpenAI 官方地址。'
      + 'Claude Code 只认 Anthropic 协议，控制台会在本机把请求转换成 OpenAI 格式再转发；模型的思考过程不会显示。'
  },
  qwen: {
    key: 'qwen', label: '通义千问 Qwen', envBased: true, auth: 'token', hasBaseUrl: false,
    fixedBaseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic', defaultModel: 'qwen3.5-plus', testPath: '/v1/messages',
    hint: '阿里云百炼的 Claude Code 兼容接口'
  },
  minimax: {
    key: 'minimax', label: 'MiniMax', envBased: true, auth: 'token', hasBaseUrl: false,
    fixedBaseUrl: 'https://api.minimaxi.com/anthropic', defaultModel: 'MiniMax-M2.5', testPath: '/v1/messages',
    hint: 'MiniMax 的 Claude Code 兼容接口'
  },
  zhipu: {
    key: 'zhipu', label: '智谱 GLM（官方安装脚本）', envBased: false, defaultModel: '',
    hint: '通过官方安装脚本写入 CLI 全局配置，只有设为默认配置的那一份可用'
  },
  proxy: {
    key: 'proxy', label: '代理模式（安装脚本）', envBased: false, hasProxy: true, auth: 'token', testPath: '/v1/messages',
    hint: '通过代理服务的安装脚本写入 CLI 全局配置，只有设为默认配置的那一份可用'
  }
};

// CLI 用这些环境变量名给不同用途的调用指定模型；不覆盖的话会落到提供商的默认模型上
export const MODEL_ALIAS_KEYS = ['ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'];

const httpError = (status, message) => Object.assign(new Error(message), { status });

const parseJson = (value, fallback = null) => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : fallback; } catch { return fallback; }
};

// ==================== 读取 ====================

// 查不到时返回 null（不是 undefined），调用方统一按 null 判断
const rowToProfile = (row) => (row ? {
  id: row.id,
  name: row.name,
  provider: row.provider,
  baseUrl: row.base_url || '',
  apiKey: row.api_key || '',
  proxyUrl: row.proxy_url || '',
  proxyKey: row.proxy_key || '',
  model: row.model || '',
  extraEnv: parseJson(row.extra_env, {}),
  isDefault: !!row.is_default,
  enabled: !!row.enabled,
  lastApiTest: parseJson(row.last_api_test, null),
  lastApiTestAt: row.last_api_test_at || null,
  lastCliTest: parseJson(row.last_cli_test, null),
  lastCliTestAt: row.last_cli_test_at || null,
  createdAt: row.created_at,
  updatedAt: row.updated_at
} : null);

export function listProfiles() {
  return all('SELECT * FROM model_profiles ORDER BY is_default DESC, created_at ASC').map(rowToProfile);
}

export function getProfile(id) {
  if (typeof id !== 'string' || !id) return null;
  return rowToProfile(one('SELECT * FROM model_profiles WHERE id = ?', id));
}

/** 当前生效的默认配置（已启用且标记为默认）；没有则返回 null */
export function getDefaultProfile() {
  return rowToProfile(one('SELECT * FROM model_profiles WHERE is_default = 1 AND enabled = 1 ORDER BY created_at ASC LIMIT 1'));
}

/** 有多少个会话选定了这份配置（删除前用它判断是否"未被使用"） */
export function countProfileUsage(id) {
  return one('SELECT COUNT(*) AS n FROM conversations WHERE model_profile_id = ?', id)?.n || 0;
}

/**
 * 其他参数里名字像密钥的（apiKey、token、secret…）值脱敏返回；其余参数（如超时时长）原样返回，界面上能看到实际值。
 * 纯数字的值不是密钥（例如 CLAUDE_CODE_MAX_OUTPUT_TOKENS 的 32000），即使名字里带 token 也原样返回。
 */
const SECRET_LIKE = /(key|token|secret|password|passwd|credential)s?$/i;
const publicExtraEnv = (extraEnv) => Object.fromEntries(
  Object.entries(extraEnv || {}).map(([key, value]) => {
    const text = String(value ?? '');
    return [key, SECRET_LIKE.test(key) && !/^\d+$/.test(text) ? maskSecret(text) : text];
  })
);

// 这些由各自的字段（密钥、接口地址、模型）设置，不允许通过"其他参数"覆盖 —— 否则任务实际用的会和记录的对不上
const RESERVED_ENV = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', ...MODEL_ALIAS_KEYS]);

/** 对外返回的形态：不含密钥明文，只告知是否已设置以及末 4 位 */
export function publicProfile(p, { withUsage = true } = {}) {
  if (!p) return null;
  const meta = PROVIDERS[p.provider] || {};
  return {
    id: p.id,
    name: p.name,
    provider: p.provider,
    providerLabel: meta.label || p.provider,
    envBased: !!meta.envBased,
    baseUrl: p.baseUrl,
    model: p.model,
    proxyUrl: p.proxyUrl,
    extraEnv: publicExtraEnv(p.extraEnv),
    hasApiKey: !!p.apiKey,
    apiKeyMasked: p.apiKey ? maskSecret(p.apiKey) : '',
    hasProxyKey: !!p.proxyKey,
    proxyKeyMasked: p.proxyKey ? maskSecret(p.proxyKey) : '',
    isDefault: p.isDefault,
    enabled: p.enabled,
    lastApiTest: p.lastApiTest,
    lastApiTestAt: p.lastApiTestAt,
    lastCliTest: p.lastCliTest,
    lastCliTestAt: p.lastCliTestAt,
    usageCount: withUsage ? countProfileUsage(p.id) : undefined,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt
  };
}

// ==================== 环境变量 ====================

const baseUrlOf = (p) => (p.baseUrl || p.proxyUrl || PROVIDERS[p.provider].fixedBaseUrl || '').trim().replace(/\/+$/, '');
const modelOf = (p) => (p.model || PROVIDERS[p.provider].defaultModel || '').trim();

// 各提供商的官方接口地址。配置里没有填接口地址时也要把它显式写进任务配置 ——
// 真实 CLI（2.1.350）实测：任务配置里不写接口地址，CLI 会沿用全局配置（也就是默认配置）里的接口地址，
// 这份配置的密钥就会被发到默认配置的接口上；显式写明之后才各走各的。
const OFFICIAL_BASE_URL = { anthropic: 'https://api.anthropic.com', openai: OPENAI_OFFICIAL_BASE_URL };
// OpenAI 兼容接口没有填密钥时交给 CLI 的占位值：CLI 需要有一个密钥才会发请求；网关对没填密钥的配置不校验，转发时也不带 Authorization
const OPENAI_COMPAT_PLACEHOLDER = 'devforge-openai-compat-local';
// 同样决定"请求发到哪里、走哪个后端"的设置：本配置没有指定的一律显式置空，不继承全局配置
const ROUTING_KEYS_ALWAYS_SET = ['ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

/** 与旧版 settings.json 里的 env 块逐项一致的写法：用来让全局配置与默认配置保持同步（回滚兼容） */
export function legacyEnvBlock(p) {
  const model = modelOf(p);
  if (p.provider === 'anthropic') {
    const env = { ANTHROPIC_API_KEY: p.apiKey, ANTHROPIC_MODEL: model };
    if (p.baseUrl) env.ANTHROPIC_BASE_URL = baseUrlOf(p);
    return env;
  }
  if (p.provider === 'qwen') {
    return { ANTHROPIC_AUTH_TOKEN: p.apiKey, ANTHROPIC_BASE_URL: baseUrlOf(p), ANTHROPIC_MODEL: model };
  }
  if (p.provider === 'openai') {
    return { ANTHROPIC_API_KEY: p.apiKey || OPENAI_COMPAT_PLACEHOLDER, ANTHROPIC_BASE_URL: openAICompatGatewayUrl(p.id), ANTHROPIC_MODEL: model };
  }
  const env = {
    ANTHROPIC_BASE_URL: baseUrlOf(p), ANTHROPIC_AUTH_TOKEN: p.apiKey,
    API_TIMEOUT_MS: '3000000', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: 1, ANTHROPIC_MODEL: model
  };
  for (const key of MODEL_ALIAS_KEYS) env[key] = model;
  return env;
}

/**
 * 任务运行时用的环境变量（基于环境变量的提供商）。不基于环境变量的提供商返回 null。
 * 写入顺序：凭据与地址 → 把另一种凭据置空 → 模型与全部别名 → 用户填的其他参数 → 其余的路由类设置置空。
 * 凡是决定"用哪个密钥、发到哪个地址、用哪个模型"的设置，这里都写明，不留给全局配置。
 */
export function taskEnvFor(p) {
  if (!PROVIDERS[p.provider]?.envBased) return null;
  const meta = PROVIDERS[p.provider];
  const model = modelOf(p);
  const env = meta.auth === 'apiKey'
    ? { ANTHROPIC_API_KEY: p.apiKey, ANTHROPIC_AUTH_TOKEN: '' }
    : { ANTHROPIC_AUTH_TOKEN: p.apiKey, ANTHROPIC_API_KEY: '' };
  env.ANTHROPIC_BASE_URL = baseUrlOf(p) || OFFICIAL_BASE_URL[p.provider] || '';
  if (p.provider === 'openai') {
    // 请求发给控制服务里的协议转换网关，由它转成 OpenAI 格式再转发到配置里填的地址：上游地址不经过 CLI
    env.ANTHROPIC_BASE_URL = openAICompatGatewayUrl(p.id);
    if (!env.ANTHROPIC_API_KEY) env.ANTHROPIC_API_KEY = OPENAI_COMPAT_PLACEHOLDER;
  }
  env.ANTHROPIC_MODEL = model;
  for (const key of MODEL_ALIAS_KEYS) env[key] = model;
  for (const [key, value] of Object.entries(p.extraEnv || {})) {
    if (!ENV_NAME.test(key)) continue;
    if (value === undefined || value === null || value === '') continue;
    env[key] = String(value);
  }
  for (const key of ROUTING_KEYS_ALWAYS_SET) if (env[key] === undefined) env[key] = '';
  return env;
}

const legacyConfigOf = (p) => ({ provider: p.provider, apiKey: p.apiKey, model: p.model, baseUrl: p.baseUrl, proxyUrl: p.proxyUrl, proxyKey: p.proxyKey });

/**
 * 让 CLI 的全局配置与默认配置保持一致（兼容用：回滚到旧镜像后旧代码仍按原来的方式读全局配置）。
 * 没有默认配置时不动现有文件和旧配置项。
 */
export async function syncLegacyDefault() {
  const def = getDefaultProfile();
  if (!def) return;
  if (PROVIDERS[def.provider]?.envBased) await writeClaudeCliConfig(legacyEnvBlock(def));
  setSetting('claudeConfig', legacyConfigOf(def));
}

/** 执行官方安装脚本，让全局配置对应这份配置（智谱 / 代理模式）；失败时抛错，调用方不要把默认配置切换过去 */
async function ensureScriptProfileActive(p) {
  await execSetupScript(p.provider, { apiKey: p.apiKey, proxyUrl: p.proxyUrl, proxyKey: p.proxyKey });
  setSetting('modelGlobalProfileId', p.id);
}

// ==================== 校验 ====================

const isMasked = (value) => typeof value === 'string' && value.startsWith('****');
const cleanText = (value, max) => (typeof value === 'string' ? value.trim() : '').slice(0, max);
const hasControlChars = (value) => /[\x00-\x1f\x7f]/.test(value);

/** 合并新旧值并校验。掩码或留空的密钥表示"不修改"，沿用原值。 */
export function validateProfileInput(input = {}, current = null) {
  const provider = cleanText(input.provider, 40) || current?.provider;
  const meta = PROVIDERS[provider];
  if (!meta) throw httpError(400, '请选择有效的服务提供方');

  const name = cleanText(input.name, 60) || current?.name;
  if (!name) throw httpError(400, '请填写配置名称');

  const pickSecret = (value, oldValue, label) => {
    if (value === undefined || value === null || value === '' || isMasked(value)) return oldValue || '';
    if (typeof value !== 'string') throw httpError(400, `${label}格式不正确`);
    const trimmed = value.trim();
    if (!trimmed) return oldValue || '';
    if (trimmed.length > 512 || hasControlChars(trimmed)) throw httpError(400, `${label}格式不正确`);
    return trimmed;
  };

  // 编辑时的字段含义：没有传 = 不修改（沿用原值）；传了（哪怕是空字符串）= 按传来的值设置。
  // 例如把接口地址清空后保存，就回到官方接口地址
  const sameProvider = !!current && provider === current.provider;
  const keep = (fallback) => (sameProvider ? fallback : '');
  const profile = {
    id: current?.id,
    name,
    provider,
    baseUrl: '',
    apiKey: pickSecret(input.apiKey, current?.apiKey, 'API Key'),
    proxyUrl: '',
    proxyKey: pickSecret(input.proxyKey, current?.proxyKey, '代理密钥'),
    model: input.model === undefined ? keep(current?.model || '') : cleanText(input.model, 120),
    // 没有传 extraEnv = 保留已有的其他参数；换了提供方就从空开始
    extraEnv: input.extraEnv === undefined && sameProvider ? { ...(current.extraEnv || {}) } : {},
    isDefault: !!current?.isDefault,
    enabled: current ? current.enabled !== false : input.enabled !== false
  };

  if (meta.hasBaseUrl) {
    profile.baseUrl = (input.baseUrl === undefined ? keep(current?.baseUrl || '') : cleanText(input.baseUrl, 300)).replace(/\/+$/, '');
    if (profile.baseUrl && !URL_RE.test(profile.baseUrl)) throw httpError(400, '接口地址必须是以 http:// 或 https:// 开头的地址');
  }
  if (meta.hasProxy) {
    const proxyUrl = cleanText(input.proxyUrl, 300) || (provider === current?.provider ? current?.proxyUrl : '');
    if (!URL_RE.test(proxyUrl)) throw httpError(400, '请填写有效的代理服务地址（http:// 或 https://）');
    profile.proxyUrl = proxyUrl.replace(/\/+$/, '');
    if (!profile.proxyKey) throw httpError(400, '请填写代理密钥');
  }
  if (meta.envBased) {
    if (!profile.apiKey && !meta.apiKeyOptional) throw httpError(400, '请填写 API Key');
    profile.model = profile.model || meta.defaultModel;
    // 没有默认模型的提供方（“OpenAI 兼容接口”）必须自己填模型名称
    if (!profile.model) throw httpError(400, '请填写模型名称');
    if (/\s/.test(profile.model)) throw httpError(400, '模型名称不能包含空格');
  }

  const extra = input.extraEnv;
  if (extra !== undefined && extra !== null) {
    if (typeof extra !== 'object' || Array.isArray(extra)) throw httpError(400, '其他参数格式不正确');
    const entries = Object.entries(extra);
    if (entries.length > 30) throw httpError(400, '其他参数最多 30 项');
    for (const [key, value] of entries) {
      if (!ENV_NAME.test(key)) throw httpError(400, `环境变量名不合法：${key.slice(0, 40)}`);
      if (RESERVED_ENV.has(key)) throw httpError(400, `参数 ${key} 请通过对应的字段设置（密钥、接口地址、模型），不能放在其他参数里`);
      if (value === undefined || value === null || value === '') continue;
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw httpError(400, `参数 ${key} 的值格式不正确`);
      const text = String(value);
      if (text.length > 500 || hasControlChars(text)) throw httpError(400, `参数 ${key} 的值格式不正确`);
      if (isMasked(text) && current?.extraEnv?.[key] !== undefined) { profile.extraEnv[key] = String(current.extraEnv[key]); continue; }
      profile.extraEnv[key] = text;
    }
  }
  return profile;
}

// ==================== 增删改 ====================

const writeRow = (p) => {
  run(`INSERT INTO model_profiles (id, name, provider, base_url, api_key, proxy_url, proxy_key, model, extra_env, is_default, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, provider = excluded.provider, base_url = excluded.base_url, api_key = excluded.api_key,
         proxy_url = excluded.proxy_url, proxy_key = excluded.proxy_key, model = excluded.model, extra_env = excluded.extra_env,
         enabled = excluded.enabled, updated_at = excluded.updated_at`,
    p.id, p.name, p.provider, p.baseUrl || null, p.apiKey || null, p.proxyUrl || null, p.proxyKey || null, p.model || null,
    JSON.stringify(p.extraEnv || {}), p.isDefault ? 1 : 0, p.enabled !== false ? 1 : 0, p.createdAt || nowIso(), nowIso());
};

// 设为默认配置时，让全局配置跟着变：基于环境变量的提供商重写配置文件，脚本类提供商执行安装脚本。失败会抛错
async function applyDefaultGlobals(p) {
  if (!PROVIDERS[p.provider]?.envBased) await ensureScriptProfileActive(p);
  else await writeClaudeCliConfig(legacyEnvBlock(p));
}

export async function createProfile(input) {
  const profile = validateProfileInput(input, null);
  profile.id = randomUUID();
  profile.isDefault = false;
  // 第一份配置自动成为默认配置
  const makeDefault = !!input?.makeDefault || !getDefaultProfile();
  if (makeDefault) await applyDefaultGlobals(profile);
  writeRow(profile);
  if (makeDefault) await setDefaultProfile(profile.id, { synced: true });
  return getProfile(profile.id);
}

export async function updateProfile(id, input) {
  const current = getProfile(id);
  if (!current) throw httpError(404, '模型配置不存在');
  const profile = validateProfileInput(input, current);
  const globalsChanged = profile.isDefault
    && ['provider', 'baseUrl', 'apiKey', 'proxyUrl', 'proxyKey', 'model'].some((key) => profile[key] !== current[key]);
  // 这份配置就是当前的默认配置：全局配置要跟着变。先做会失败的那一步，失败则什么都不改
  if (globalsChanged) await applyDefaultGlobals(profile);
  writeRow(profile);
  if (profile.isDefault) setSetting('claudeConfig', legacyConfigOf(profile));
  return getProfile(id);
}

export async function deleteProfile(id) {
  const current = getProfile(id);
  if (!current) throw httpError(404, '模型配置不存在');
  const usage = countProfileUsage(id);
  if (usage > 0) {
    throw httpError(409, `有 ${usage} 个会话正在使用这份配置。请先在这些会话里改用其他模型，再删除。`);
  }
  const wasDefault = current.isDefault;
  run('DELETE FROM model_profiles WHERE id = ?', id);
  if (wasDefault) await promoteDefault();
  return { success: true };
}

/** 默认配置被删除或停用后，从其余启用的配置里挑一份基于环境变量的作为新的默认配置；没有合适的就不设默认 */
async function promoteDefault() {
  if (getDefaultProfile()) return;
  const candidate = listProfiles().find((p) => p.enabled && PROVIDERS[p.provider]?.envBased);
  if (candidate) {
    await applyDefaultGlobals(candidate);
    await setDefaultProfile(candidate.id, { synced: true });
  }
}

export async function setDefaultProfile(id, { synced = false } = {}) {
  const profile = getProfile(id);
  if (!profile) throw httpError(404, '模型配置不存在');
  if (!profile.enabled) throw httpError(400, '已停用的配置不能设为默认，请先启用');
  // 调用方已经让全局配置对应这份配置时（synced）不重复执行
  if (!synced) await applyDefaultGlobals(profile);
  run('UPDATE model_profiles SET is_default = 0');
  run('UPDATE model_profiles SET is_default = 1, updated_at = ? WHERE id = ?', nowIso(), id);
  setSetting('claudeConfig', legacyConfigOf(profile));
  return getProfile(id);
}

export async function setProfileEnabled(id, enabled) {
  const current = getProfile(id);
  if (!current) throw httpError(404, '模型配置不存在');
  const next = enabled ? 1 : 0;
  if (!next && current.isDefault) {
    // 停用的是默认配置：先把默认标识交给别的配置，再停用它
    run('UPDATE model_profiles SET is_default = 0 WHERE id = ?', id);
    await promoteDefault();
  }
  run('UPDATE model_profiles SET enabled = ?, updated_at = ? WHERE id = ?', next, nowIso(), id);
  return getProfile(id);
}

// ==================== 启动时迁移 ====================

/**
 * 第一次启动时，把原来的单份模型配置（settings.claudeConfig）转成一份名为"默认配置"的模型配置。
 * 只在没有任何模型配置、且尚未迁移过的时候执行，可重复启动。
 */
export function migrateLegacyConfig() {
  if (getSetting('modelProfilesMigrated')) return null;
  setSetting('modelProfilesMigrated', '1');
  if (listProfiles().length) return null;
  const legacy = getSetting('claudeConfig');
  if (!legacy || !legacy.provider || !PROVIDERS[legacy.provider]) return null;

  const profile = {
    id: randomUUID(),
    name: '默认配置',
    provider: legacy.provider,
    baseUrl: legacy.baseUrl || '',
    apiKey: legacy.apiKey || '',
    proxyUrl: legacy.proxyUrl || '',
    proxyKey: legacy.proxyKey || '',
    model: legacy.model || '',
    extraEnv: {},
    isDefault: true,
    enabled: true
  };
  writeRow(profile);
  // 脚本类提供商：原来的保存流程已经执行过安装脚本，全局配置对应的就是这一份
  if (!PROVIDERS[profile.provider].envBased) setSetting('modelGlobalProfileId', profile.id);
  console.log(`[ModelProfiles] 已把原来的模型配置迁移为默认配置（${profile.provider}）`);
  return profile;
}

// ==================== 任务运行时 ====================

/** 没有任何模型配置时沿用原来的取值方式：设置里的模型名 → 环境变量 → opus */
function legacyModelName() {
  try {
    const config = getSetting('claudeConfig');
    if (config?.model) return config.model;
  } catch {}
  return process.env.CLAUDE_MODEL || 'opus';
}

/**
 * 解析一次任务要用的模型配置。调用方指定了 runtime 时直接使用（任务执行期间不再变化）。
 * 顺序：会话选定的配置（已停用的不算）→ 默认配置 → CLI 自己的全局配置（与升级前一致）。
 * 返回的 env 为 null 表示不需要临时配置文件。
 */
export function resolveModelRuntime(conversationId, runtime = null) {
  if (runtime) return runtime;
  const conv = typeof conversationId === 'string' && conversationId
    ? one('SELECT model_profile_id FROM conversations WHERE id = ?', conversationId)
    : null;
  let profile = conv?.model_profile_id ? getProfile(conv.model_profile_id) : null;
  let source = 'conversation';
  let fallbackReason = '';
  if (profile && !profile.enabled) {
    fallbackReason = `会话选定的模型配置「${profile.name}」已停用`;
    profile = null;
  }
  if (!profile) {
    profile = getDefaultProfile();
    source = profile ? 'default' : 'global';
  }
  if (!profile) return { profileId: null, profileName: '', provider: '', model: legacyModelName(), env: null, source, fallbackReason };

  const meta = PROVIDERS[profile.provider];
  if (!meta?.envBased) {
    // 脚本类提供商只有一份能生效：必须是当前写入全局配置的那一份
    if (getSetting('modelGlobalProfileId') !== profile.id) {
      throw new Error(`模型配置「${profile.name}」通过官方安装脚本配置，只有把它设为默认配置后才能使用（当前生效的是另一份配置）。`);
    }
    return { profileId: profile.id, profileName: profile.name, provider: profile.provider, model: legacyModelName(), env: null, source, fallbackReason };
  }
  return {
    profileId: profile.id,
    profileName: profile.name,
    provider: profile.provider,
    model: modelOf(profile) || meta.defaultModel,
    env: taskEnvFor(profile),
    source,
    fallbackReason
  };
}

/** 会话当前会用的模型（发送消息前界面展示用）：会话选定的配置 → 默认配置 → CLI 全局配置 */
export function getConversationModelInfo(conversationId) {
  const conv = typeof conversationId === 'string' && conversationId
    ? one('SELECT model_profile_id FROM conversations WHERE id = ?', conversationId)
    : null;
  const selected = conv?.model_profile_id ? getProfile(conv.model_profile_id) : null;
  const def = getDefaultProfile();
  const effective = selected && selected.enabled ? selected : def;
  return { selected, default: def, effective, usesFallback: !!(selected && !selected.enabled), usesGlobalConfig: !effective };
}

/**
 * 会话上下文与当前模型是否对得上（切换模型配置后界面提示用）。
 * 会话已有上下文（保存过 Session ID），而这份上下文是在另一份模型配置下产生的：
 * 下一次任务会尝试在新模型上恢复会话 —— 恢复不了时会从新会话开始，并在对话里写一条明确的提示（不会悄悄丢掉上下文）。
 */
export function resumeCheckInfo(conversationId) {
  const conv = typeof conversationId === 'string' && conversationId
    ? one('SELECT session_id, model_profile_id FROM conversations WHERE id = ?', conversationId)
    : null;
  if (!conv || !conv.session_id) return { pending: false, sameEndpoint: true, notice: '' };
  const def = getDefaultProfile();
  const target = conv.model_profile_id ? getProfile(conv.model_profile_id) : def;
  const targetId = target?.id || null;
  if (!targetId) return { pending: false, sameEndpoint: true, notice: '' };
  // 这份上下文最近一次是在哪份配置下产生的：看这个会话最近一次完成的任务；升级前的会话没有任务记录，按默认配置算
  const last = one("SELECT model_profile_id FROM tasks WHERE conversation_id = ? AND model_profile_id IS NOT NULL AND status IN ('completed', 'verify_failed') ORDER BY finished_at DESC, rowid DESC LIMIT 1", conversationId);
  const originId = last?.model_profile_id || def?.id || targetId;
  if (originId === targetId) return { pending: false, sameEndpoint: true, notice: '' };
  const from = getProfile(originId);
  const fromName = from ? from.name : '原模型配置';
  const toName = target?.name || '新模型配置';
  const sameEndpoint = !!(from && baseUrlOf(from) === baseUrlOf(target));
  const notice = sameEndpoint
    ? `这个会话的上下文来自「${fromName}」，当前模型配置是「${toName}」（同一服务）。下一次任务会在新模型上恢复会话；万一恢复不了，会从新会话开始并在对话里提示，历史消息不会删除。`
    : `这个会话的上下文来自「${fromName}」，当前模型配置是「${toName}」（不同服务）。下一次任务会尝试在新模型上恢复会话；不同服务之间不一定能恢复，恢复不了时会从新会话开始并在对话里提示，历史消息不会删除。`;
  return { pending: true, sameEndpoint, notice, fromProfileId: originId, toProfileId: targetId };
}

// ==================== 连接测试（接口直连） ====================

const NETWORK_CODES = {
  address: ['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EAI_NODATA', 'ERR_INVALID_URL'],
  network: ['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'HPE_HEADER_OVERFLOW'],
  tls: ['ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_SSL', 'EPROTO']
};

/** 把可能是密钥的内容抹掉，并限制长度 */
export function scrubDetail(text, secrets = []) {
  let out = typeof text === 'string' ? text : '';
  for (const secret of secrets) if (secret && secret.length > 3) out = out.split(secret).join('****');
  out = out.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-****').replace(/\s+/g, ' ').trim();
  return out.slice(0, 300);
}

const errorText = (body) => {
  const data = parseJson(body);
  if (!data) return typeof body === 'string' ? body : '';
  return [data.error?.message, data.error?.type, data.message, data.type, data.error, data.msg].filter((x) => typeof x === 'string').join(' · ');
};

/** 按 HTTP 状态码和响应内容判断失败原因 */
export function classifyHttpStatus(status, bodyText = '') {
  const text = (bodyText || '').toLowerCase();
  const mentionsModel = /model|模型/.test(text);
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return mentionsModel ? 'model' : 'address';
  if (status === 429) return 'rate_limit';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 500) return 'server';
  if (status === 400 || status === 422) {
    if (mentionsModel && /not_found|not found|does not exist|不存在|invalid|未知|unknown/.test(text)) return 'model';
    return 'request';
  }
  return 'request';
}

/** 取出网络错误里真正的错误码：fetch 的错误码在 cause 上，有时还更深一层（聚合错误） */
function errorCodeOf(error, depth = 0) {
  if (!error || depth > 4) return '';
  const own = typeof error.code === 'string' ? error.code : '';
  if (own) return own;
  const nested = error.cause ? errorCodeOf(error.cause, depth + 1) : '';
  if (nested) return nested;
  for (const item of Array.isArray(error.errors) ? error.errors : []) {
    const code = errorCodeOf(item, depth + 1);
    if (code) return code;
  }
  return '';
}

/** 最里层的错误原文（如 "connect ECONNREFUSED 1.2.3.4:443"） */
const errorTextOf = (error) => String(error?.cause?.message || error?.message || '').slice(0, 200);

/** 按连接阶段抛出的错误判断失败原因 */
export function classifyNetworkError(error) {
  if (!error) return 'unknown';
  if (error.name === 'AbortError') return 'timeout';
  const code = errorCodeOf(error);
  // fetch 对不允许访问的端口（如 9、22）直接报 "bad port"，没有错误码：属于地址有误
  if (/bad port|invalid url/i.test(errorTextOf(error))) return 'address';
  if (code.startsWith('ERR_TLS') || code.startsWith('ERR_SSL') || code.includes('CERT')) return 'tls';
  for (const [category, codes] of Object.entries(NETWORK_CODES)) if (codes.includes(code)) return category;
  if (code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') return 'timeout';
  if (error.name === 'TimeoutError') return 'timeout';
  return 'unknown';
}


export const CATEGORY_TEXT = {
  ok: '连接正常',
  address: '地址有误：域名无法解析或接口地址不存在',
  network: '网络不通：连接被拒绝或中途断开',
  tls: '证书校验失败',
  timeout: '连接超时',
  auth: '密钥鉴权失败：API Key 或令牌无效',
  model: '模型不存在或当前不可用',
  rate_limit: '请求被限流',
  server: '服务端错误',
  request: '请求被拒绝',
  unsupported: '该提供商通过官方安装脚本配置，无法用通用方式直连测试',
  unknown: '连接失败'
};

const CATEGORY_ORDER = ['ok', 'auth', 'model', 'address', 'network', 'tls', 'timeout', 'rate_limit', 'server', 'request', 'unsupported', 'unknown'];

/**
 * 用一次最小的真实请求测试接口连通性（max_tokens 很小，费用可忽略），不经过 CLI、不产生会话。
 * 结果里不含密钥：错误原文先抹掉密钥再截断。
 */
export async function testApiConnection(profileId, { timeoutMs = 25000 } = {}) {
  const p = getProfile(profileId);
  if (!p) throw httpError(404, '模型配置不存在');
  const meta = PROVIDERS[p.provider];
  const secrets = [p.apiKey, p.proxyKey];
  const finish = (result) => ({ ...result, detail: scrubDetail(result.detail, secrets), at: nowIso() });

  if (!meta.envBased && !meta.hasProxy) {
    return finish({ ok: false, category: 'unsupported', message: CATEGORY_TEXT.unsupported, latencyMs: 0, httpStatus: null, detail: '' });
  }
  // OpenAI 兼容接口：走与任务相同的转发通道（网关的上游请求函数），请求格式是 OpenAI 的
  if (meta.wire === 'openai') return testOpenAICompatible(p, meta, { timeoutMs, finish });
  const baseUrl = baseUrlOf(p);
  if (!URL_RE.test(baseUrl)) return finish({ ok: false, category: 'address', message: '接口地址格式不正确', latencyMs: 0, httpStatus: null, detail: '' });

  // 凭据只按这一种方式发送：两种凭据同时带上时，有的服务会判为鉴权失败
  const headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' };
  const secret = p.apiKey || p.proxyKey;
  if (meta.auth === 'apiKey') headers['x-api-key'] = secret;
  else headers.authorization = `Bearer ${secret}`;
  const model = modelOf(p) || meta.defaultModel;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const response = await fetch(`${baseUrl}${meta.testPath}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK' }] }),
      signal: controller.signal,
      redirect: 'manual'
    });
    const text = await response.text();
    const latencyMs = Date.now() - started;
    const body = parseJson(text, {});
    if (response.ok) {
      return finish({ ok: true, category: 'ok', message: CATEGORY_TEXT.ok, latencyMs, httpStatus: response.status, detail: '', respondedModel: typeof body.model === 'string' ? body.model : '' });
    }
    const category = classifyHttpStatus(response.status, text);
    return finish({ ok: false, category, message: CATEGORY_TEXT[category], latencyMs, httpStatus: response.status, detail: errorText(text) });
  } catch (error) {
    const latencyMs = Date.now() - started;
    const category = classifyNetworkError(error);
    return finish({ ok: false, category, message: CATEGORY_TEXT[category], latencyMs, httpStatus: null, detail: errorTextOf(error) || errorCodeOf(error) });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * OpenAI 兼容接口的接口测试：发一次最小的 Chat Completions 请求（不经过 CLI 和网关的监听端口，直接用网关的上游请求函数，
 * 所以“写法的调整与记住”与真实任务一致）。max_tokens 给得比其他提供方大一些：推理模型的思考过程也算在输出里。
 */
async function testOpenAICompatible(p, meta, { timeoutMs, finish }) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const model = modelOf(p) || meta.defaultModel;
    const { response } = await callOpenAICompatible(p, {
      model, messages: [{ role: 'user', content: 'Reply with OK' }], max_tokens: 512, stream: false
    }, { signal: controller.signal, timeoutMs });
    const body = parseJson(await response.text(), {});
    return finish({
      ok: true, category: 'ok', message: CATEGORY_TEXT.ok, latencyMs: Date.now() - started, httpStatus: response.status, detail: '',
      respondedModel: typeof body.model === 'string' ? body.model : ''
    });
  } catch (error) {
    const latencyMs = Date.now() - started;
    if (error instanceof UpstreamError) {
      if (error.status >= 300 && error.status < 400) {
        return finish({ ok: false, category: 'address', message: '接口地址发生了跳转：请改成跳转之后的最终地址', latencyMs, httpStatus: error.status, detail: errorText(error.detail) });
      }
      const category = classifyHttpStatus(error.status, error.detail);
      return finish({ ok: false, category, message: CATEGORY_TEXT[category], latencyMs, httpStatus: error.status >= 400 ? error.status : null, detail: errorText(error.detail) });
    }
    const category = classifyNetworkError(error);
    return finish({ ok: false, category, message: CATEGORY_TEXT[category], latencyMs, httpStatus: null, detail: errorTextOf(error) || errorCodeOf(error) });
  } finally {
    clearTimeout(timer);
  }
}

export function saveTestResult(profileId, kind, result) {
  const column = kind === 'cli' ? 'last_cli_test' : 'last_api_test';
  const atColumn = kind === 'cli' ? 'last_cli_test_at' : 'last_api_test_at';
  run(`UPDATE model_profiles SET ${column} = ?, ${atColumn} = ? WHERE id = ?`, JSON.stringify(result), result.at || nowIso(), profileId);
}
