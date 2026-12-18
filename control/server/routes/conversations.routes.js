import express from 'express';
import { resolve as pathResolve, dirname } from 'path';
import { readFileSync, existsSync, readdirSync, statSync, chownSync } from 'fs';
import { writeFile as fsWriteFile, mkdir as fsMkdir, rm as fsRm } from 'fs/promises';
import multer from 'multer';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import { getSupabase } from '../modules/supabase.js';
import { callClaudeCode, verifyAndFixApp, abortClaude } from '../modules/claude.js';
import { restartAppProject, getAppStatus, getAppLogs } from '../modules/process.js';
import { commitChanges } from '../modules/git.js';
import { broadcast, markProcessing, clearProcessing, markQueued, clearQueued, getProcessingList, getQueuedList } from '../modules/websocket.js';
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
    const { title } = req.body;
    const { data, error } = await supabase
      .from('conversations')
      .insert({ title: title || '新对话' })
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
    const supabase = getSupabase();
    const { error } = await supabase
      .from('conversations')
      .delete()
      .eq('id', req.params.id);
    if (error) throw error;

    // 清理该对话的临时文件
    const tempDir = pathResolve(__dirname, '../../../app/temp', req.params.id);
    try { await fsRm(tempDir, { recursive: true, force: true }); } catch {}

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 消息 API ====================

router.get('/api/conversations/:id/messages', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from('messages')
      .select('*')
      .eq('conversation_id', req.params.id)
      .order('created_at', { ascending: true });
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ========== 处理单条消息的核心函数（提取出来以便对话队列复用） ==========
async function processMessage({ conversationId, messageId, requestId, msgContent, attachments, targetApps, targetSkills, targetStyles, hasAttachments, content, useFlow }) {
  const supabase = getSupabase();
  console.log(`[Queue] processMessage 开始: conv=${conversationId}, msg=${messageId}`);

  try {
    markProcessing(conversationId);
    broadcast({ type: 'processing', conversationId, requestId, message: '正在处理需求...' });

    // 查找已有会话 session_id（用于 --resume 恢复上下文）
    let sessionId = null;
    try {
      const { data: convData } = await supabase
        .from('conversations')
        .select('session_id')
        .eq('id', conversationId)
        .single();
      sessionId = convData?.session_id || null;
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
        console.warn(`[Flow] Flow 执行失败，退化为直接调用: ${flowError.message}`);
        // Flow 失败时退化为普通模式
        result = await callClaudeCode(effectiveMsg, conversationId, attachments, targetApps, targetSkills, sessionId, targetStyles);
      }
    } else {
      // ===== 普通模式：直接调用 Claude Code =====
      try {
        result = await callClaudeCode(effectiveMsg, conversationId, attachments, targetApps, targetSkills, sessionId, targetStyles);
      } catch (callError) {
        // 如果 --resume 失败（会话丢失/损坏），回退到新会话重试
        if (sessionId) {
          console.warn(`[Session] 会话 ${sessionId} 恢复失败，回退到新会话: ${callError.message}`);
          try {
            await supabase.from('conversations').update({ session_id: null }).eq('id', conversationId);
          } catch {}
          result = await callClaudeCode(effectiveMsg, conversationId, attachments, targetApps, targetSkills, null, targetStyles);
        } else {
          throw callError;
        }
      }
    }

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
      const insertData = { conversation_id: conversationId, role: 'assistant', content: responseText, raw_output: result.rawOutput || result.stdout };
      if (responseAttachments.length > 0) insertData.attachments = responseAttachments;

      await supabase.from('messages').insert(insertData);
      console.log(`[Queue] 简单回复已保存: conv=${conversationId}`);

      clearProcessing(conversationId);
      broadcast({ type: 'completed', conversationId, requestId, message: '完成', skill: skillInfos, styles: styleInfos });
      return;
    }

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

    // 3.5 页面变更后重启应用并验证
    if (pageInfos) {
      broadcast({ type: 'processing', conversationId, requestId, message: '正在重启应用并验证...' });
      await verifyAppAfterChange(conversationId, requestId, { broadcast, restartAppProject, getAppStatus, getAppLogs, verifyAndFixApp });
    }

    // 3.6 Git 自动提交代码变更
    if (pageInfos || skillInfos || styleInfos) {
      try {
        const gitResult = await commitChanges(`feat: ${(content || msgContent || '').trim().slice(0, 150)}`);
        if (gitResult.committed) console.log(`[Git] ${gitResult.commitHash}`);
      } catch (e) { console.error('[Git]', e.message); }
    }

    // 4. 保存助手回复（使用 Claude Code 的自然语言描述作为正文）
    const naturalText = extractNaturalText(result.stdout);
    let fileAttachments = extractFileInfo(parseSource);
    fileAttachments = mergeFileAttachments(fileAttachments, scannedFiles);
    const reply = naturalText || '需求处理完成';

    const allAttachments = [...fileAttachments];
    if (pageInfos) pageInfos.forEach(p => allAttachments.push({ type: 'page_created', name: p.title, route: p.routePath }));
    if (authInfos) authInfos.forEach(a => allAttachments.push({ type: 'auth_created', route: a.routePath, username: a.username, password: a.password }));
    if (skillInfos) skillInfos.forEach(s => allAttachments.push({ type: 'skill_created', name: s.name, description: s.description }));
    if (styleInfos) styleInfos.forEach(s => allAttachments.push({ type: 'style_created', name: s.name, folder: s.folder, description: s.description }));

    const assistantInsert = { conversation_id: conversationId, role: 'assistant', content: reply, raw_output: result.rawOutput || result.stdout };
    if (allAttachments.length > 0) assistantInsert.attachments = allAttachments;

    await supabase.from('messages').insert(assistantInsert);

    clearProcessing(conversationId);
    broadcast({ type: 'completed', conversationId, requestId, message: '完成', pages: pageInfos, skill: skillInfos, styles: styleInfos });
  } catch (error) {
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
  }
  console.log(`[Queue] processMessage 结束: conv=${conversationId}, msg=${messageId}`);
}

// 处理完一条消息后，检查对话队列中的下一条消息
function processNextInConversationQueue(conversationId) {
  // 检查是否已被用户中断
  if (abortedConversations.has(conversationId)) {
    abortedConversations.delete(conversationId);
    clearQueued(conversationId);
    clearConversationProcessing(conversationId);
    // 清空该对话的所有排队消息
    while (shiftConversationQueue(conversationId)) {}
    return;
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

  try {
    const supabase = getSupabase();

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
    res.json({ success: true, data: userMsg, requestId });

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
router.delete('/api/conversations/:id/queue/:messageId', async (req, res) => {
  const { id: conversationId, messageId } = req.params;

  const removed = removeFromConversationQueue(conversationId, messageId);
  if (!removed) {
    return res.status(404).json({ success: false, error: '消息不在队列中' });
  }

  // 删除数据库中的用户消息
  try {
    const supabase = getSupabase();
    await supabase.from('messages').delete().eq('id', messageId);
  } catch {}

  // 广播消息出队事件
  broadcast({ type: 'message_dequeued', conversationId, messageId });

  res.json({ success: true });
});

// 中断对话任务
router.post('/api/conversations/:id/cancel', async (req, res) => {
  const conversationId = req.params.id;

  // 1. 尝试终止正在运行的 Claude 进程和 Flow
  const wasRunning = abortClaude(conversationId);
  abortFlow(conversationId);

  // 2. 标记为已中断（如果任务还在队列中，执行时会跳过）
  abortedConversations.add(conversationId);

  // 3. 清理状态
  clearProcessing(conversationId);
  clearQueued(conversationId);
  clearConversationProcessing(conversationId);

  // 4. 清空该对话的消息队列，并删除排队的用户消息
  const pendingMessages = getConversationQueue(conversationId);
  if (pendingMessages.length > 0) {
    try {
      const supabase = getSupabase();
      for (const item of pendingMessages) {
        await supabase.from('messages').delete().eq('id', item.messageId);
      }
    } catch {}
    while (shiftConversationQueue(conversationId)) {}
  }

  // 5. 写入中断消息
  try {
    const supabase = getSupabase();
    await supabase
      .from('messages')
      .insert({ conversation_id: conversationId, role: 'system', content: '任务已被用户中断' });
  } catch {}

  // 6. 广播中断事件
  broadcast({ type: 'cancelled', conversationId });

  res.json({ success: true, wasRunning });
});

export default router;
