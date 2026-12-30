import express from 'express';
import { resolve as pathResolve, dirname } from 'path';
import { readFileSync, existsSync, readdirSync, statSync, chownSync } from 'fs';
import { writeFile as fsWriteFile, mkdir as fsMkdir, rm as fsRm } from 'fs/promises';
import multer from 'multer';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import { getSupabase } from '../modules/supabase.js';
import { callClaudeCode, verifyAndFixApp, abortClaude } from '../modules/claude.js';
import { restartAppProject, getAppStatus, getAppLogs, checkAppServices } from '../modules/process.js';
import { markFinishing, unmarkFinishing, isFinishing } from '../helpers/task-events.js';
import { createTask, cancelTaskForMessage, cancelTasksForConversation, removeTasksForConversation } from '../modules/task-center.js';
import { resolveModelRuntime, getProfile } from '../modules/model-profiles.js';
import { sqliteDb } from '../modules/sqlite.js';
import { commitChanges, workingTreeSignature } from '../modules/git.js';
import { recordVersion } from '../modules/versioning.js';
import { ongoingMessage } from '../helpers/op-lock.js';
// TASK-05：实时事件入口改为 helpers/task-events.js —— 函数同名、行为不变，只是顺带通知任务中心（modules/task-center.js）
import { broadcast, markProcessing, clearProcessing, markQueued, clearQueued, getProcessingList, getQueuedList } from '../helpers/task-events.js';
import { requestQueue, abortedConversations, addToConversationQueue, removeFromConversationQueue, getConversationQueue, shiftConversationQueue, markConversationProcessing, clearConversationProcessing, isConversationBusy } from '../modules/queue.js';
import { extractNaturalText, extractResponse, extractFileInfo, extractAndSaveSkill, extractPageInfo, extractAuthInfo, extractStyleInfo, parseRoutePaths } from '../helpers/output-parser.js';
import { extractStructuredOutput, isLlmConfigured } from '../modules/llm.js';
import { runFlow, abortFlow } from '../modules/flow/orchestrator.js';
import { collectAllFiles, scanNewFiles, mergeFileAttachments, rescueMisplacedFiles, verifyAppAfterChange, extractSkillsFromTemp } from '../helpers/file-utils.js';
import { isSafeId, resolveInside } from '../helpers/safe-path.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const router = express.Router();

// ==================== 对话 API ====================

router.get('/api/conversations', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from('conversations')
      .select('*')
      .order('updated_at', { ascending: false });
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/conversations', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { title, appProjectId, modelProfileId } = req.body || {};
    // TASK-05：新会话可以直接建在某个项目下、并选定模型配置（不传则与原来完全一样：自由会话，用默认模型）
    const record = { title: title || '新对话' };
    if (appProjectId) {
      if (!isSafeId(appProjectId)) return res.status(400).json({ success: false, error: '非法的项目 ID' });
      if (!sqliteDb.prepare('SELECT id FROM app_projects WHERE id = ?').get(appProjectId)) return res.status(404).json({ success: false, error: '项目不存在' });
      record.app_project_id = appProjectId;
    }
    if (modelProfileId) {
      const profile = getProfile(modelProfileId);
      if (!profile) return res.status(404).json({ success: false, error: '模型配置不存在' });
      if (!profile.enabled) return res.status(400).json({ success: false, error: `模型配置「${profile.name}」已停用，请先启用或换一份配置` });
      record.model_profile_id = modelProfileId;
    }
    const { data, error } = await supabase
      .from('conversations')
      .insert(record)
      .select()
      .single();
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.patch('/api/conversations/:id', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { title } = req.body;
    const { data, error } = await supabase
      .from('conversations')
      .update({ title, updated_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select()
      .single();
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.delete('/api/conversations/:id', async (req, res) => {
  // 删除对话时会按 ID 拼出临时目录并递归删除，ID 必须是合法的记录 ID
  if (!isSafeId(req.params.id)) {
    return res.status(400).json({ success: false, error: '非法的对话 ID' });
  }
  try {
    // 任务中心：这个会话没结束的任务记录如实标成"会话已删除"
    try { cancelTasksForConversation(req.params.id, '会话已删除'); } catch (e) { console.warn('[TaskCenter]', e.message); }
    // 这个对话还有任务在执行 / 排队 / 收尾：先按原有的取消流程停掉它。
    // 否则 CLI 会继续跑一个已经不存在的对话，任务中心里"已取消"的记录也和实际不符
    if (isConversationBusy(req.params.id) || isFinishing(req.params.id)) {
      const mock = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(payload) { this.body = payload; return this; } };
      try { await cancelConversationTask({ params: { id: req.params.id }, body: {} }, mock); } catch (e) { console.warn('[Conversations] 删除前中断任务失败:', e.message); }
    }

    const supabase = getSupabase();
    const { error } = await supabase
      .from('conversations')
      .delete()
      .eq('id', req.params.id);
    if (error) throw error;

    // 任务中心：会话已经删除，它的任务记录一并删除（不留在任务中心里）
    try { removeTasksForConversation(req.params.id); } catch (e) { console.warn('[TaskCenter] 删除会话的任务记录失败:', e.message); }

    // 清理该对话的临时文件
    const tempDir = pathResolve(__dirname, '../../../app/temp', req.params.id);
    try { await fsRm(tempDir, { recursive: true, force: true }); } catch {}

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 消息 API ====================

// 打开会话时，每条消息原始输出的上限（字符数）。原始输出动辄几 MB（模型读写过的文件内容都在里面），
// 整体下载既慢又占内存；完整内容在用户展开"执行日志"时按需获取（见下面的 raw-output 接口）
const RAW_OUTPUT_LIMIT = 64 * 1024;

router.get('/api/conversations/:id/messages', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from('messages')
      .select('*')
      .eq('conversation_id', req.params.id)
      .order('created_at', { ascending: true });
    if (error) throw error;
    const rows = (data || []).map((row) => {
      if (typeof row.raw_output === 'string' && row.raw_output.length > RAW_OUTPUT_LIMIT) {
        return { ...row, raw_output: row.raw_output.slice(0, RAW_OUTPUT_LIMIT), raw_truncated: true };
      }
      return row;
    });
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 单条消息的完整原始输出（展开"执行日志"时按需加载）
router.get('/api/messages/:id/raw-output', async (req, res) => {
  try {
    if (!isSafeId(req.params.id)) {
      return res.status(400).json({ success: false, error: '非法的消息 ID' });
    }
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from('messages')
      .select('id, raw_output')
      .eq('id', req.params.id)
      .single();
    if (error || !data) {
      return res.status(404).json({ success: false, error: '消息不存在' });
    }
    res.json({ success: true, data: { id: data.id, raw_output: data.raw_output || '' } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ========== 处理单条消息的核心函数（提取出来以便对话队列复用） ==========
async function processMessage({ conversationId, messageId, requestId, msgContent, attachments, targetApps, targetSkills, targetStyles, hasAttachments, content, useFlow }) {
  const supabase = getSupabase();
  console.log(`[Queue] processMessage 开始: conv=${conversationId}, msg=${messageId}`);

  // 收尾阶段被用户中断：在可以停下的位置结束任务。取消接口此时没有广播 cancelled（见取消接口），由这里写入说明并广播。
  // 不保存回复、不广播 completed：用户要的是停下，不是"完成"
  const stopIfCancelled = async (stoppedAt) => {
    if (!abortedConversations.has(conversationId)) return false;
    try {
      await supabase.from('messages').insert({ conversation_id: conversationId, role: 'system', content: `任务已被用户中断（收尾阶段）：${stoppedAt}` });
    } catch (e) {
      console.error('[Queue] 保存中断说明失败:', e.message);
    }
    console.log(`[Queue] 任务在收尾阶段被用户中断: conv=${conversationId}（${stoppedAt}）`);
    clearProcessing(conversationId);
    broadcast({ type: 'cancelled', conversationId });
    return true;
  };

  try {
    markProcessing(conversationId);
    broadcast({ type: 'processing', conversationId, requestId, message: '正在处理需求...' });

    // 查找已有会话 session_id（用于 --resume 恢复上下文）
    let sessionId = null;
    let appProjectId = null;            // 这次任务所属的项目：写进版本记录
    try {
      const { data: convData } = await supabase
        .from('conversations')
        .select('session_id, app_project_id')
        .eq('id', conversationId)
        .single();
      sessionId = convData?.session_id || null;
      appProjectId = convData?.app_project_id || null;
    } catch {}

    // 首条消息时自动生成对话标题
    if (!sessionId) {
      const titleSource = msgContent || (hasAttachments ? `上传了 ${attachments?.length || 0} 个文件` : '新对话');
      const autoTitle = titleSource.slice(0, 30) + (titleSource.length > 30 ? '...' : '');
      try {
        await supabase
          .from('conversations')
          .update({ title: autoTitle, updated_at: new Date().toISOString() })
          .eq('id', conversationId);
        broadcast({ type: 'title_updated', conversationId, title: autoTitle });
      } catch {}
    }

    // 记录 Claude 执行前 temp 目录中已有的文件（递归，用于后续检测新生成的文件）
    const tempDir = pathResolve(__dirname, '../../../app/temp', conversationId);
    const tempRootDir = pathResolve(__dirname, '../../../app/temp');
    let existingTempFiles = new Map();
    let existingTempRootFiles = new Set();
    try {
      if (existsSync(tempDir)) existingTempFiles = collectAllFiles(tempDir);
    } catch {}
    try {
      if (existsSync(tempRootDir)) existingTempRootFiles = new Set(readdirSync(tempRootDir));
    } catch {}

    // 记下任务开始前代码仓库的内容指纹（TASK-12）：任务结束时再取一次，两次不一样说明这次任务真的改动了代码。
    // 原来只在模型登记了页面 / 技能 / 样式时才提交，模型改了已有页面却没有重新登记时就不会产生版本
    const treeBefore = await workingTreeSignature();
    /** 这次任务有没有真的改动代码。取不到指纹时按原来的办法：只看有没有登记页面 / 技能 / 样式 */
    const codeChanged = async () => {
      const after = await workingTreeSignature();
      return !!treeBefore && !!after && after !== treeBefore;
    };
    /** 提交一个版本，并记下这个版本对应的应用登记 */
    const commitVersion = async () => {
      try {
        const gitResult = await commitChanges(`feat: ${(content || msgContent || '').trim().slice(0, 150)}`);
        if (gitResult.committed) {
          console.log(`[Git] ${gitResult.commitHash}`);
          recordVersion(gitResult.commitId, { conversationId, appProjectId, trigger: 'task' });
        }
      } catch (e) { console.error('[Git]', e.message); }
    };

    // 快照当前路由文件，用于后续检测新增路由
    const routerFilePath = pathResolve(__dirname, '../../../app/frontend/src/router/index.js');
    let beforeRoutes = [];
    try {
      if (existsSync(routerFilePath)) {
        beforeRoutes = parseRoutePaths(readFileSync(routerFilePath, 'utf8'));
      }
    } catch {}

    let result;
    const effectiveMsg = msgContent || '请查看我上传的文件';

    if (useFlow && isLlmConfigured()) {
      // ===== Flow 模式：plan → compile → execute =====
      try {
        result = await runFlow({
          requirement: effectiveMsg,
          conversationId,
          attachments,
          targetApps,
          targetSkills,
          targetStyles,
          sessionId
        });
      } catch (flowError) {
        // 用户主动取消不算执行失败：不退化重试
        if (flowError.aborted || abortedConversations.has(conversationId)) throw flowError;
        console.warn(`[Flow] Flow 执行失败，退化为直接调用: ${flowError.message}`);
        // Flow 失败时退化为普通模式
        result = await callClaudeCode(effectiveMsg, conversationId, attachments, targetApps, targetSkills, sessionId, targetStyles);
      }
    } else {
      // ===== 普通模式：直接调用 Claude Code =====
      try {
        result = await callClaudeCode(effectiveMsg, conversationId, attachments, targetApps, targetSkills, sessionId, targetStyles);
      } catch (callError) {
        // 如果 --resume 失败（会话丢失/损坏），回退到新会话重试。
        // 用户主动取消不算恢复失败：不重试，也不动已经保存的会话 ID。
        // 模型配置不可用（notResumeFailure）也不是恢复失败：不回退，免得把已有上下文清掉
        if (sessionId && !callError.aborted && !callError.notResumeFailure) {
          console.warn(`[Session] 会话 ${sessionId} 恢复失败，回退到新会话: ${callError.message}`);
          try {
            await supabase.from('conversations').update({ session_id: null }).eq('id', conversationId);
          } catch {}
          // 明确告诉用户：原有上下文没有带过来，这次是从新会话开始的（之前的消息仍然保留在对话里）
          try {
            await supabase.from('messages').insert({ conversation_id: conversationId, role: 'system', content: '原有会话上下文无法在当前模型上恢复，这次从新会话开始；之前的消息仍然保留在对话里。' });
          } catch {}
          result = await callClaudeCode(effectiveMsg, conversationId, attachments, targetApps, targetSkills, null, targetStyles);
        } else {
          throw callError;
        }
      }
    }

    // 模型执行完毕，进入收尾（登记页面、重启并验证应用、提交版本、保存回复）。
    // 收尾期间用户仍然可以中断：不打断正在进行的那一步，在下一个可以停下的位置结束。见 helpers/task-finishing.js
    markFinishing(conversationId);

    // 持久化 session_id，下次消息可通过 --resume 恢复完整上下文
    if (result.sessionId) {
      try {
        await supabase
          .from('conversations')
          .update({ session_id: result.sessionId, updated_at: new Date().toISOString() })
          .eq('id', conversationId);
        console.log(`[Session] 已保存 session_id: ${result.sessionId} -> conv=${conversationId}`);
      } catch (e) {
        console.warn('[Session] 保存 session_id 失败:', e.message);
      }
    }

    // 抢救被误放到 app/temp/ 根目录的文件
    await rescueMisplacedFiles(tempRootDir, tempDir, existingTempRootFiles, conversationId);

    // 调试：检查 Claude 运行后 temp 目录的变化
    try {
      if (existsSync(tempDir)) {
        const afterFiles = readdirSync(tempDir);
        const newFiles = afterFiles.filter(f => !existingTempFiles.has(f));
        console.log(`[FileDebug] temp 目录 ${tempDir}: 之前 ${existingTempFiles.size} 个文件, 之后 ${afterFiles.length} 个文件, 新增 ${newFiles.length} 个: ${newFiles.join(', ')}`);
      } else {
        console.log(`[FileDebug] 目录不存在: ${tempDir}`);
      }
    } catch (e) {
      console.log(`[FileDebug] 扫描失败: ${e.message}`);
    }

    // ===== 检测路由变化（用于 Gemini 二次处理） =====
    let newRoutes = [];
    try {
      const afterRoutes = parseRoutePaths(readFileSync(routerFilePath, 'utf8'));
      const beforePaths = new Set(beforeRoutes.map(r => r.path));
      newRoutes = afterRoutes.filter(r => !beforePaths.has(r.path));
      if (newRoutes.length > 0) {
        console.log(`[RouteDetect] 检测到新路由: ${newRoutes.map(r => r.path).join(', ')}`);
      }
    } catch {}

    // ===== 扫描新生成文件 =====
    const scannedFiles = scanNewFiles(tempDir, existingTempFiles, conversationId);

    // ===== 第二轮：Gemini 结构化提取 =====
    let structuredOutput = null;
    if (isLlmConfigured()) {
      broadcast({ type: 'processing', conversationId, requestId, message: '正在提取结构化信息...' });
      structuredOutput = await extractStructuredOutput({
        requirement: msgContent || '请查看我上传的文件',
        claudeOutput: result.stdout,
        newRoutes,
        newFiles: scannedFiles,
        hasCodeChanges: newRoutes.length > 0 || scannedFiles.length > 0
      });
    }

    // 优先使用 Gemini 的结构化输出，否则回退到 Claude Code 自身的输出
    const parseSource = structuredOutput || result.stdout;

    // 1. 提取 Skill 信息（优先从临时目录，fallback 到 stdout 标记）
    const skillInfos = await extractSkillsFromTemp(tempDir) || await extractAndSaveSkill(parseSource);

    // 1.5 提取 UI 风格信息 [STYLE_INFO]（Claude Code 已直接写入 data/ui-styles/）
    const styleInfos = extractStyleInfo(parseSource);
    if (styleInfos) {
      console.log(`[StyleDetect] 检测到新 UI 风格: ${styleInfos.map(s => s.name).join(', ')}`);
    }

    // 2. 检查是否为简单回复 [RESPONSE]
    const responseText = extractResponse(parseSource);
    if (responseText) {
      let responseFiles = extractFileInfo(parseSource);
      responseFiles = mergeFileAttachments(responseFiles, scannedFiles);
      const responseAttachments = [...responseFiles];
      if (skillInfos) skillInfos.forEach(s => responseAttachments.push({ type: 'skill_created', name: s.name, description: s.description }));
      if (styleInfos) styleInfos.forEach(s => responseAttachments.push({ type: 'style_created', name: s.name, folder: s.folder, description: s.description }));
      // 可以停下的位置：模型回复完了，回复还没有保存
      if (await stopIfCancelled('模型已回复完毕，回复没有保存。')) return;
      // 模型用的是“简单回复”的格式，但这次任务确实改动了代码（例如只修改了已有页面）：同样提交一个版本。
      // 没有改动时不提交，不产生没有意义的版本
      if (await codeChanged()) await commitVersion();
      const insertData = { conversation_id: conversationId, role: 'assistant', content: responseText, raw_output: result.rawOutput || result.stdout };
      if (responseAttachments.length > 0) insertData.attachments = responseAttachments;

      await supabase.from('messages').insert(insertData);
      console.log(`[Queue] 简单回复已保存: conv=${conversationId}`);

      clearProcessing(conversationId);
      broadcast({ type: 'completed', conversationId, requestId, message: '完成', skill: skillInfos, styles: styleInfos });
      return;
    }

    // 可以停下的位置：模型执行完了，结果还没有登记
    if (await stopIfCancelled('模型已执行完；改动保留在工作区，没有提交版本。')) return;

    // 3. 提取页面信息（支持多个，优先从 Gemini 结构化输出，其次路由 diff 自动检测）
    let pageInfos = extractPageInfo(parseSource, content?.trim() || '');
    const authInfos = extractAuthInfo(parseSource);

    if (!pageInfos && newRoutes.length > 0) {
      pageInfos = newRoutes.map(r => ({
        title: r.name.replace(/([A-Z])/g, ' $1').trim(),
        description: content?.trim().slice(0, 200) || '',
        routePath: r.path
      }));
      console.log(`[PageDetect] 路由 diff 兜底: ${newRoutes.map(r => r.path).join(', ')}`);
    }

    if (pageInfos) {
      for (const pageInfo of pageInfos) {
        const { data: existingPage } = await supabase
          .from('interactive_pages')
          .select('id')
          .eq('route_path', pageInfo.routePath)
          .maybeSingle();

        if (existingPage) {
          const updateData = { updated_at: new Date().toISOString() };
          if (pageInfo.title) updateData.title = pageInfo.title;
          if (pageInfo.appType) updateData.app_type = pageInfo.appType;
          await supabase
            .from('interactive_pages')
            .update(updateData)
            .eq('id', existingPage.id);
        } else {
          const insertData = {
            conversation_id: conversationId,
            title: pageInfo.title,
            description: pageInfo.description,
            route_path: pageInfo.routePath,
            status: 'active',
            app_type: pageInfo.appType || 'web'
          };
          // 写入 per-app 鉴权凭据
          const authForRoute = authInfos?.find(a => a.routePath === pageInfo.routePath);
          if (authForRoute) {
            insertData.auth_username = authForRoute.username;
            insertData.auth_password = authForRoute.password;
          }
          await supabase
            .from('interactive_pages')
            .insert(insertData);
        }
      }
    }

    // 3.5 页面变更后重启应用并验证。可以停下的位置：页面登记完了，还没有开始重启应用
    let verify = { ok: true };
    if (pageInfos && await stopIfCancelled('页面已登记；应用验证没有做，代码没有提交版本。')) return;
    if (pageInfos) {
      broadcast({ type: 'processing', conversationId, requestId, message: '正在重启应用并验证...' });
      verify = await verifyAppAfterChange(conversationId, requestId, {
        broadcast, restartAppProject, getAppStatus, getAppLogs, verifyAndFixApp, checkAppServices,
        shouldStop: () => abortedConversations.has(conversationId)
      });
      // 验证期间被中断：已经开始的重启做完了，在等待应用启动时或下一次尝试之前停下
      if (verify.cancelled && await stopIfCancelled('应用验证没有完成；代码没有提交版本。')) return;
    }

    // 3.6 Git 自动提交代码变更。提交一旦开始就做完；还没有开始时收到中断，就不提交
    if (await stopIfCancelled(`${verify.ok ? '' : '应用验证没有通过；'}代码没有提交版本。`)) return;
    // 登记了页面 / 技能 / 样式，或者这次任务确实改动了代码：提交一个版本
    if (pageInfos || skillInfos || styleInfos || await codeChanged()) await commitVersion();

    // 4. 保存助手回复（使用 Claude Code 的自然语言描述作为正文）
    const naturalText = extractNaturalText(result.stdout);
    let fileAttachments = extractFileInfo(parseSource);
    fileAttachments = mergeFileAttachments(fileAttachments, scannedFiles);
    // 应用验证没有通过时，任务状态是"代码执行完成，但应用验证失败"：回复里留一句说明，
    // 原因像"失败""任务已被用户中断"一样写成一条系统提示（在回复之后保存，显示在回复下面）
    const reply = (naturalText || '需求处理完成') + (verify.ok ? '' : '\n\n> 应用验证没有通过。');

    const allAttachments = [...fileAttachments];
    if (pageInfos) pageInfos.forEach(p => allAttachments.push({ type: 'page_created', name: p.title, route: p.routePath }));
    if (authInfos) authInfos.forEach(a => allAttachments.push({ type: 'auth_created', route: a.routePath, username: a.username, password: a.password }));
    if (skillInfos) skillInfos.forEach(s => allAttachments.push({ type: 'skill_created', name: s.name, description: s.description }));
    if (styleInfos) styleInfos.forEach(s => allAttachments.push({ type: 'style_created', name: s.name, folder: s.folder, description: s.description }));

    const assistantInsert = { conversation_id: conversationId, role: 'assistant', content: reply, raw_output: result.rawOutput || result.stdout };
    if (allAttachments.length > 0) assistantInsert.attachments = allAttachments;

    await supabase.from('messages').insert(assistantInsert);
    if (!verify.ok) {
      try {
        await supabase.from('messages').insert({ conversation_id: conversationId, role: 'system', content: verify.reason });
      } catch (e) {
        console.error('[Server] 保存应用验证失败提示失败:', e.message);
      }
    }

    clearProcessing(conversationId);
    broadcast({ type: 'completed', conversationId, requestId, message: verify.ok ? '完成' : '完成（应用验证失败）', pages: pageInfos, skill: skillInfos, styles: styleInfos });
  } catch (error) {
    if (error.aborted || abortedConversations.has(conversationId)) {
      // 用户主动取消（Flow 模式的取消错误没有标记，用中断标记识别）：
      // 取消接口已经写入"任务已被用户中断"并广播了 cancelled，这里不再重复报错
      console.log(`[Queue] 任务已被用户取消: conv=${conversationId}`);
      clearProcessing(conversationId);
      // 收尾阶段被中断、而收尾中的某一步自己出错了：取消接口在收尾阶段没有广播过 cancelled（见取消接口），
      // 由这里补上，否则界面会一直显示处理中
      if (isFinishing(conversationId)) {
        broadcast({ type: 'cancelled', conversationId });
        try {
          await supabase.from('messages').insert({ conversation_id: conversationId, role: 'system', content: '任务已被用户中断' });
        } catch {}
      }
      return;
    }
    console.error(`[Server] Claude Code 失败 (conv=${conversationId}):`, error);

    try {
      await supabase
        .from('messages')
        .insert({ conversation_id: conversationId, role: 'system', content: `失败: ${error.message}` });
    } catch (dbErr) {
      console.error('[Server] 保存错误消息失败:', dbErr);
    }

    clearProcessing(conversationId);
    broadcast({ type: 'error', conversationId, requestId, message: error.message });
  } finally {
    unmarkFinishing(conversationId);
  }
  console.log(`[Queue] processMessage 结束: conv=${conversationId}, msg=${messageId}`);
}

// 处理完一条消息后，检查对话队列中的下一条消息
function processNextInConversationQueue(conversationId) {
  // 这个任务是被用户取消的：中断标记到此为止。
  // 排队在取消之前的消息已经由取消接口移出队列，队列里现在只可能有取消之后才发来的消息，照常处理
  if (abortedConversations.has(conversationId)) {
    abortedConversations.delete(conversationId);
    clearQueued(conversationId);
  }

  const next = shiftConversationQueue(conversationId);
  if (!next) {
    // 没有更多排队消息，清除对话忙碌状态
    clearConversationProcessing(conversationId);
    return;
  }

  // 广播该消息离开队列
  broadcast({ type: 'message_dequeued', conversationId, messageId: next.messageId });

  requestQueue.add(async () => {
    try {
      if (abortedConversations.has(conversationId)) {
        abortedConversations.delete(conversationId);
        clearQueued(conversationId);
        clearConversationProcessing(conversationId);
        while (shiftConversationQueue(conversationId)) {}
        return;
      }

      await processMessage(next.payload);
    } catch (err) {
      console.error(`[Queue] 队列消息处理异常 (conv=${conversationId}):`, err);
      clearProcessing(conversationId);
      broadcast({ type: 'error', conversationId, requestId: next.requestId, message: err.message });
    }
    processNextInConversationQueue(conversationId);
  });
}

// 发送消息（核心：触发 Claude Code 修改应用项目）
router.post('/api/conversations/:id/messages', async (req, res) => {
  const { content, attachments, targetApps, targetSkills, targetStyles, useFlow } = req.body;
  const conversationId = req.params.id;

  const hasAttachments = attachments && attachments.length > 0;
  if ((!content || !content.trim()) && !hasAttachments) {
    return res.status(400).json({ success: false, error: '消息不能为空' });
  }
  // 版本回退、彻底删除应用正在改写代码仓库：这时不接收新任务（TASK-12）。那两边也会核对有没有任务在执行，两头一起把口子堵上
  const ongoing = ongoingMessage();
  if (ongoing) return res.status(409).json({ success: false, error: `${ongoing}。这条消息没有发送` });

  try {
    const supabase = getSupabase();

    // 这次任务要用的模型配置先解析一次（TASK-05）：配置不可用时直接告诉用户，不接收这条消息。
    // 任务真正开始时还会再解析一次并固定下来，运行中不受之后修改配置的影响
    let modelRuntime;
    try {
      modelRuntime = resolveModelRuntime(conversationId);
    } catch (e) {
      return res.status(400).json({ success: false, error: e.message });
    }

    // 保存用户消息
    const msgContent = content ? content.trim() : '';
    const insertData = { conversation_id: conversationId, role: 'user', content: msgContent };
    // 合并文件附件和 @ 提及信息到 attachments
    const userAttachments = hasAttachments ? [...attachments] : [];
    if (targetApps && targetApps.length > 0) {
      targetApps.forEach(a => userAttachments.push({ type: 'mention_app', id: a.id, title: a.title, route_path: a.route_path }));
    }
    if (targetSkills && targetSkills.length > 0) {
      targetSkills.forEach(s => userAttachments.push({ type: 'mention_skill', name: s.name, description: s.description }));
    }
    if (targetStyles && targetStyles.length > 0) {
      targetStyles.forEach(s => userAttachments.push({ type: 'mention_style', name: s.name, description: s.description }));
    }
    if (userAttachments.length > 0) insertData.attachments = userAttachments;
    const { data: userMsg, error: userError } = await supabase
      .from('messages')
      .insert(insertData)
      .select()
      .single();
    if (userError) throw userError;

    // 更新对话时间
    await supabase
      .from('conversations')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', conversationId);

    const requestId = Date.now().toString();
    // 任务中心：记下这条任务（排队中），之后的状态由任务流程里的真实事件写入（modules/task-center.js）
    try {
      createTask({ requestId, conversationId, messageId: userMsg.id, source: 'chat', title: msgContent });
    } catch (e) {
      console.warn('[TaskCenter] 记录任务失败:', e.message);
    }
    res.json({
      success: true,
      data: userMsg,
      requestId,
      model: { profileId: modelRuntime.profileId, profileName: modelRuntime.profileName, modelName: modelRuntime.model },
      notice: modelRuntime.fallbackReason || ''
    });

    const messagePayload = {
      conversationId,
      messageId: userMsg.id,
      requestId,
      msgContent,
      attachments,
      targetApps,
      targetSkills,
      targetStyles,
      hasAttachments,
      content,
      useFlow
    };

    // 判断该对话是否正在忙碌（已有消息在处理或排队）
    if (isConversationBusy(conversationId)) {
      // 加入对话级排队
      const queuePos = addToConversationQueue(conversationId, {
        messageId: userMsg.id,
        requestId,
        payload: messagePayload
      });
      console.log(`[Queue] 消息加入对话队列: conv=${conversationId}, msg=${userMsg.id}, pos=${queuePos}`);
      broadcast({ type: 'message_queued', conversationId, messageId: userMsg.id, queuePosition: queuePos });
      return;
    }

    // 立即标记对话为忙碌，防止后续请求绕过队列
    markConversationProcessing(conversationId);
    console.log(`[Queue] 消息直接进入处理: conv=${conversationId}, msg=${userMsg.id}, queueSize=${requestQueue.size}, queuePending=${requestQueue.pending}`);

    // 广播排队状态（全局队列中有任务时标记为排队，否则直接进入处理）
    if (requestQueue.size > 0 || requestQueue.pending > 0) {
      markQueued(conversationId);
      broadcast({ type: 'queued', conversationId, requestId });
    }

    // 保存这条消息的那一会儿，正好有版本回退或彻底删除开始了：任务不启动，如实告诉用户（响应已经发出，所以走实时消息）
    const startedLater = ongoingMessage();
    if (startedLater) {
      const note = `${startedLater}。这条消息没有处理，请稍后重新发送`;
      clearProcessing(conversationId);
      clearConversationProcessing(conversationId);
      try { await supabase.from('messages').insert({ conversation_id: conversationId, role: 'system', content: note }); } catch {}
      broadcast({ type: 'error', conversationId, requestId, message: note });
      return;
    }

    // 异步执行 Claude Code
    requestQueue.add(async () => {
      try {
        // 检查是否已被用户中断
        if (abortedConversations.has(conversationId)) {
          abortedConversations.delete(conversationId);
          clearQueued(conversationId);
          clearConversationProcessing(conversationId);
          return;
        }

        await processMessage(messagePayload);
      } catch (err) {
        console.error(`[Queue] requestQueue 回调异常 (conv=${conversationId}):`, err);
        clearProcessing(conversationId);
        broadcast({ type: 'error', conversationId, requestId, message: err.message });
      }
      // 处理完后检查该对话是否有排队的下一条消息
      processNextInConversationQueue(conversationId);
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 聊天文件上传 API ====================

const chatUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }
}).array('files', 10);

router.post('/api/conversations/:id/upload', (req, res) => {
  chatUpload(req, res, async (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ success: false, error: '文件大小超过 50MB 限制' });
      return res.status(400).json({ success: false, error: err.message });
    }

    const conversationId = req.params.id;
    // 对话 ID 会被拼进附件保存目录的路径，必须是合法的记录 ID
    if (!isSafeId(conversationId)) {
      return res.status(400).json({ success: false, error: '非法的对话 ID' });
    }
    if (!req.files || !req.files.length) {
      return res.status(400).json({ success: false, error: '未选择文件' });
    }

    try {
      const projectRoot = pathResolve(__dirname, '../../..');
      const tempDir = pathResolve(projectRoot, 'app', 'temp', conversationId);
      await fsMkdir(tempDir, { recursive: true });
      // chown 给 claude 用户，确保 Claude Code 进程可写入
      try {
        const uid = parseInt(execSync('id -u claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim());
        const gid = parseInt(execSync('id -g claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim());
        chownSync(tempDir, uid, gid);
      } catch {}

      const uploaded = [];
      for (const file of req.files) {
        // multer 使用 latin1 解码 Content-Disposition 中的文件名，需要转回 UTF-8
        const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
        // 提取扩展名，磁盘文件名使用纯 ASCII 避免中文编码问题
        const ext = originalName.includes('.') ? '.' + originalName.split('.').pop() : '';
        const finalName = `${Date.now()}-upload${ext}`;
        await fsWriteFile(pathResolve(tempDir, finalName), file.buffer);

        uploaded.push({
          name: originalName,
          path: `app/temp/${conversationId}/${finalName}`,
          size: file.size,
          type: file.mimetype
        });
      }

      res.json({ success: true, data: uploaded });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });
});

// 读取对话的 TODO 进度文件
router.get('/api/conversations/:id/todo', (req, res) => {
  if (!isSafeId(req.params.id)) {
    return res.status(400).json({ success: false, error: '非法的对话 ID' });
  }
  const projectRoot = pathResolve(__dirname, '../../..');
  const todoPath = pathResolve(projectRoot, 'app', 'temp', req.params.id, '.TODO.md');
  if (!existsSync(todoPath)) return res.json({ success: true, content: null });
  try {
    const content = readFileSync(todoPath, 'utf8');
    res.json({ success: true, content });
  } catch {
    res.json({ success: true, content: null });
  }
});

// 聊天文件下载（用户上传 + 助手生成的附件）
router.get('/api/conversations/:id/files/download', (req, res) => {
  const conversationId = req.params.id;
  const fileName = req.query.name;

  // 对话 ID 与文件名都来自请求：ID 必须是合法的记录 ID，文件名不得包含 ".."
  if (!isSafeId(conversationId) || !fileName || fileName.includes('..')) {
    return res.status(400).json({ success: false, error: '非法文件名' });
  }

  const projectRoot = pathResolve(__dirname, '../../..');
  const expectedDir = pathResolve(projectRoot, 'app', 'temp', conversationId);

  // 路径遍历保护：文件必须位于该对话的临时目录内
  const filePath = resolveInside(expectedDir, fileName);
  if (!filePath || !existsSync(filePath)) {
    return res.status(404).json({ success: false, error: '文件不存在' });
  }

  const baseName = fileName.split('/').pop() || fileName;
  res.download(filePath, baseName);
});

// 聊天文件预览（inline 展示图片/视频/音频）
router.get('/api/conversations/:id/files/preview', (req, res) => {
  const conversationId = req.params.id;
  const fileName = req.query.name;

  if (!isSafeId(conversationId) || !fileName || fileName.includes('..')) {
    return res.status(400).json({ success: false, error: '非法文件名' });
  }

  const projectRoot = pathResolve(__dirname, '../../..');
  const expectedDir = pathResolve(projectRoot, 'app', 'temp', conversationId);

  // 路径遍历保护：文件必须位于该对话的临时目录内
  const filePath = resolveInside(expectedDir, fileName);
  if (!filePath || !existsSync(filePath)) {
    return res.status(404).json({ success: false, error: '文件不存在' });
  }

  res.sendFile(filePath);
});

// ==================== 队列状态 API ====================

router.get('/api/queue/status', (req, res) => {
  res.json({
    success: true,
    data: {
      processing: getProcessingList(),
      queued: getQueuedList(),
      pending: requestQueue.size,
      running: requestQueue.pending
    }
  });
});

// 获取对话的消息队列
router.get('/api/conversations/:id/queue', (req, res) => {
  const queue = getConversationQueue(req.params.id);
  res.json({
    success: true,
    data: queue.map(item => ({ messageId: item.messageId, requestId: item.requestId }))
  });
});

// 从对话队列中删除排队的消息
// 从对话队列中删除排队的消息。任务中心的"取消排队中的任务"复用这个处理函数，所以单独命名并导出
const removeQueuedMessage = async (req, res) => {
  const { id: conversationId, messageId } = req.params;

  const removed = removeFromConversationQueue(conversationId, messageId);
  if (!removed) {
    return res.status(404).json({ success: false, error: '消息不在队列中' });
  }

  // 任务中心：对应的任务记录标成"已取消"
  try { cancelTaskForMessage(messageId); } catch (e) { console.warn('[TaskCenter]', e.message); }

  // 删除数据库中的用户消息
  try {
    const supabase = getSupabase();
    await supabase.from('messages').delete().eq('id', messageId);
  } catch {}

  // 广播消息出队事件
  broadcast({ type: 'message_dequeued', conversationId, messageId });

  res.json({ success: true });
};

router.delete('/api/conversations/:id/queue/:messageId', removeQueuedMessage);

// 中断对话任务。任务中心的"取消任务"复用这个处理函数，所以单独命名并导出
const cancelConversationTask = async (req, res) => {
  const conversationId = req.params.id;

  // 0. 先看清这个对话有没有尚未结束的任务（排队等待、正在运行），以及它的模型是否已经执行完、正在收尾
  const inFlight = isConversationBusy(conversationId);
  const finishing = isFinishing(conversationId);

  // 1. 尝试终止正在运行的 Claude 进程和 Flow（收尾阶段只可能是自动修复的那一次调用）
  const wasRunning = abortClaude(conversationId);
  abortFlow(conversationId);

  // 2. 标记为已中断（如果任务还在队列中，执行时会跳过；正在收尾的任务据此在下一个可以停下的位置结束）。
  //    只在确实有任务时才标记：空闲时也标记的话，这个标记会一直留着，把之后发来的第一条消息悄悄丢掉
  if (wasRunning || inFlight || finishing) {
    abortedConversations.add(conversationId);
  }
  const interrupted = wasRunning || inFlight || finishing;

  // 4. 清掉排队中的消息：先从队列摘除（之后新来的消息不会被误删），再删除数据库里的记录
  const pendingMessages = getConversationQueue(conversationId);
  for (const item of pendingMessages) {
    removeFromConversationQueue(conversationId, item.messageId);
  }
  if (pendingMessages.length > 0) {
    try {
      const supabase = getSupabase();
      for (const item of pendingMessages) {
        await supabase.from('messages').delete().eq('id', item.messageId);
      }
    } catch {}
  }

  if (finishing) {
    // 模型已经执行完，任务正在收尾（登记页面、重启并验证应用、提交版本、保存回复）。
    // 这些步骤不适合强行打断：让当前这一步做完，任务会在下一个可以停下的位置结束，
    // 由它自己写入"停在了哪一步"的说明并广播 cancelled。
    // 这里不结束"处理中"状态：否则界面会先显示已取消，随后又收到这一步的结果
    broadcast({ type: 'processing', conversationId, message: '正在收尾：当前步骤完成后停止' });
    return res.json({ success: true, wasRunning, interrupted: true, finishing: true });
  }

  // 3. 界面状态：不再显示为处理中 / 排队中
  clearProcessing(conversationId);
  clearQueued(conversationId);

  // 5. 任务的"占用"标记：正在收尾的那个任务由它自己的回调结束时再释放，
  //    这期间新来的消息会排到它后面、等它结束后接着处理，而不是和它同时运行
  if (!inFlight) clearConversationProcessing(conversationId);

  // 6. 确实打断了任务（或清掉了排队中的消息），才写入中断提示
  if (interrupted || pendingMessages.length > 0) {
    try {
      const supabase = getSupabase();
      await supabase
        .from('messages')
        .insert({ conversation_id: conversationId, role: 'system', content: '任务已被用户中断' });
    } catch {}
  }

  // 7. 广播中断事件（界面据此结束"处理中"状态）
  broadcast({ type: 'cancelled', conversationId });

  res.json({ success: true, wasRunning, interrupted: interrupted || pendingMessages.length > 0 });
};

router.post('/api/conversations/:id/cancel', cancelConversationTask);

export { cancelConversationTask, removeQueuedMessage };
export default router;
