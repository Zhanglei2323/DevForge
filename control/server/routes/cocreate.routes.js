import express from 'express';
import { randomUUID } from 'crypto';
import { getSupabase } from '../modules/supabase.js';
import { broadcast } from '../modules/websocket.js';
import { sqliteDb } from '../modules/sqlite.js';
import { withoutPageSecret } from '../helpers/redact.js';

const router = express.Router();

// ==================== 智创独立 LLM 配置 ====================

function getCocreateConfig() {
  try {
    const row = sqliteDb.prepare("SELECT value FROM settings WHERE key = 'cocreateConfig'").get();
    if (row) {
      const config = JSON.parse(row.value);
      if (config.apiKey) return config;
    }
  } catch {}
  return null;
}

async function callCocreateLLM(messages) {
  const config = getCocreateConfig();
  if (!config) throw new Error('智创分析 AI 未配置，请在设置中配置');

  const model = config.model || 'gpt-4o';
  const baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');

  let response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.1,
        max_completion_tokens: 4096,
      })
    });
  } catch (fetchErr) {
    throw new Error(`智创 LLM 网络连接失败 (${baseUrl}): ${fetchErr.cause?.message || fetchErr.message}`);
  }

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`智创 LLM API 错误 (${response.status}): ${errText.slice(0, 300)}`);
  }

  const data = await response.json();
  if (!data.choices || !data.choices[0]) throw new Error('智创 LLM 返回格式异常');
  return data.choices[0].message.content;
}

// ==================== 智创会话 API ====================

/**
 * POST /api/cocreate/sessions
 * 创建智创会话，自动创建关联对话
 */
router.post('/api/cocreate/sessions', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { pageId, autoConfirm = true, interval = 60 } = req.body;
    if (!pageId) return res.status(400).json({ success: false, error: 'pageId is required' });

    // 获取页面信息
    const { data: page, error: pageErr } = await supabase
      .from('interactive_pages')
      .select('*')
      .eq('id', pageId)
      .single();
    if (pageErr || !page) return res.status(404).json({ success: false, error: '页面不存在' });

    // 计算会议编号
    const { data: existingSessions } = await supabase
      .from('cocreate_sessions')
      .select('id')
      .eq('page_id', pageId);
    const meetingNumber = (existingSessions?.length || 0) + 1;

    // 自动创建对话
    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .insert({ title: `智创: ${page.title} #${meetingNumber}` })
      .select()
      .single();
    if (convErr) throw convErr;

    // 创建智创会话
    const sessionId = randomUUID();
    const { error: sessErr } = await supabase
      .from('cocreate_sessions')
      .insert({
        id: sessionId,
        page_id: pageId,
        conversation_id: conversation.id,
        meeting_number: meetingNumber,
        auto_confirm: autoConfirm,
        transcript_interval: interval,
      });
    if (sessErr) throw sessErr;

    const { data: session } = await supabase
      .from('cocreate_sessions')
      .select('*')
      .eq('id', sessionId)
      .single();

    res.json({ success: true, data: { ...session, page: withoutPageSecret(page), conversation } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/cocreate/sessions/:id
 */
router.get('/api/cocreate/sessions/:id', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { data: session, error } = await supabase
      .from('cocreate_sessions')
      .select('*')
      .eq('id', req.params.id)
      .single();
    if (error || !session) return res.status(404).json({ success: false, error: '会话不存在' });

    // 获取关联的页面和对话信息
    const { data: page } = await supabase.from('interactive_pages').select('*').eq('id', session.page_id).single();
    const { data: conversation } = await supabase.from('conversations').select('*').eq('id', session.conversation_id).single();

    // 获取转录和需求计数
    const { data: transcripts } = await supabase.from('cocreate_transcripts').select('id').eq('session_id', session.id);
    const { data: requirements } = await supabase.from('cocreate_requirements').select('id').eq('session_id', session.id);

    res.json({
      success: true,
      data: {
        ...session,
        page: withoutPageSecret(page),      // 页面的访问口令不通过接口返回明文
        conversation,
        transcript_count: transcripts?.length || 0,
        requirement_count: requirements?.length || 0,
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/cocreate/sessions?pageId=xxx
 * 列出某个页面的所有智创会话（会议历史）
 */
router.get('/api/cocreate/sessions', async (req, res) => {
  try {
    const supabase = getSupabase();
    let query = supabase.from('cocreate_sessions').select('*').order('created_at', { ascending: false });
    if (req.query.pageId) query = query.eq('page_id', req.query.pageId);
    const { data, error } = await query;
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PATCH /api/cocreate/sessions/:id
 * 更新会话状态/配置
 */
router.patch('/api/cocreate/sessions/:id', async (req, res) => {
  try {
    const supabase = getSupabase();
    const updates = {};
    const allowed = ['status', 'auto_confirm', 'transcript_interval'];
    for (const key of allowed) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    updates.updated_at = new Date().toISOString();

    const { error } = await supabase
      .from('cocreate_sessions')
      .update(updates)
      .eq('id', req.params.id);
    if (error) throw error;

    const { data: session } = await supabase.from('cocreate_sessions').select('*').eq('id', req.params.id).single();
    broadcast({ type: 'cocreate_status', sessionId: req.params.id, status: session.status });
    res.json({ success: true, data: session });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/cocreate/sessions/:id/end
 * 结束会话
 */
router.post('/api/cocreate/sessions/:id/end', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { error } = await supabase
      .from('cocreate_sessions')
      .update({ status: 'ended', updated_at: new Date().toISOString() })
      .eq('id', req.params.id);
    if (error) throw error;

    broadcast({ type: 'cocreate_status', sessionId: req.params.id, status: 'ended' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 转录片段 API ====================

/**
 * POST /api/cocreate/sessions/:id/transcripts
 * 保存转录片段
 */
router.post('/api/cocreate/sessions/:id/transcripts', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { rawText, segmentNumber, domTimeline } = req.body;
    if (!rawText) return res.status(400).json({ success: false, error: 'rawText is required' });

    const transcriptId = randomUUID();
    const { error } = await supabase
      .from('cocreate_transcripts')
      .insert({
        id: transcriptId,
        session_id: req.params.id,
        segment_number: segmentNumber || 0,
        raw_text: rawText,
        dom_timeline: domTimeline || null,
      });
    if (error) throw error;

    const { data: transcript } = await supabase
      .from('cocreate_transcripts')
      .select('*')
      .eq('id', transcriptId)
      .single();

    broadcast({ type: 'cocreate_transcript', sessionId: req.params.id, segment: transcript });
    res.json({ success: true, data: transcript });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/cocreate/sessions/:id/transcripts
 */
router.get('/api/cocreate/sessions/:id/transcripts', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from('cocreate_transcripts')
      .select('*')
      .eq('session_id', req.params.id)
      .order('segment_number', { ascending: true });
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 需求分析 API ====================

/**
 * POST /api/cocreate/sessions/:id/analyze
 * 调用 LLM 分析转录文本，提取需求
 */
router.post('/api/cocreate/sessions/:id/analyze', async (req, res) => {
  try {
    const supabase = getSupabase();

    if (!getCocreateConfig()) {
      return res.status(400).json({ success: false, error: '智创分析 AI 未配置，请在设置中配置 API Key' });
    }

    // 获取会话信息
    const { data: session } = await supabase.from('cocreate_sessions').select('*').eq('id', req.params.id).single();
    if (!session) return res.status(404).json({ success: false, error: '会话不存在' });

    // 获取页面信息
    const { data: page } = await supabase.from('interactive_pages').select('*').eq('id', session.page_id).single();

    // 获取所有转录片段
    const { data: transcripts } = await supabase
      .from('cocreate_transcripts')
      .select('*')
      .eq('session_id', session.id)
      .order('segment_number', { ascending: true });

    // 获取已有需求
    const { data: existingReqs } = await supabase
      .from('cocreate_requirements')
      .select('*')
      .eq('session_id', session.id)
      .order('created_at', { ascending: true });

    // 构建带 DOM 时间轴的转录文本
    const transcriptText = (transcripts || []).map(t => {
      const startMin = Math.floor((t.segment_number - 1) * session.transcript_interval / 60);
      const startSec = (t.segment_number - 1) * session.transcript_interval % 60;
      const endMin = Math.floor(t.segment_number * session.transcript_interval / 60);
      const endSec = t.segment_number * session.transcript_interval % 60;
      const timeRange = `${String(startMin).padStart(2, '0')}:${String(startSec).padStart(2, '0')} - ${String(endMin).padStart(2, '0')}:${String(endSec).padStart(2, '0')}`;

      let text = `[${timeRange}] 转录文本:\n"${t.raw_text}"`;

      // 附加 DOM 时间轴信息
      const timeline = t.dom_timeline;
      if (timeline && Array.isArray(timeline) && timeline.length > 0) {
        text += `\n\n该时段用户关注的 DOM 区域:`;
        // 合并连续相同 selector
        const merged = [];
        for (const entry of timeline) {
          const last = merged[merged.length - 1];
          if (last && last.selector === entry.selector) {
            last.endT = entry.t;
          } else {
            merged.push({ ...entry, endT: entry.t });
          }
        }
        for (const m of merged) {
          const startT = `${String(Math.floor(m.t / 60)).padStart(2, '0')}:${String(Math.floor(m.t % 60)).padStart(2, '0')}`;
          const endT = `${String(Math.floor(m.endT / 60)).padStart(2, '0')}:${String(Math.floor(m.endT % 60)).padStart(2, '0')}`;
          text += `\n- ${startT}-${endT}: ${m.selector} ("${(m.text || '').slice(0, 30)}")`;
        }
      }

      return text;
    }).join('\n\n');

    const existingReqsText = (existingReqs || []).length > 0
      ? existingReqs.map((r, i) => `${i + 1}. [${r.status}] ${r.content}`).join('\n')
      : '（尚无已识别需求）';

    const systemPrompt = `你是一个产品需求分析师，正在监听一个产品智创会议的实时转录。
你需要从讨论中识别可执行的开发需求，并判断每个需求是否已经讨论充分。
注意 DOM 区域信息——它标记了团队成员讨论时鼠标指向的页面元素，可以帮助你精确定位需求涉及的UI区域。
输出严格 JSON 格式，不要输出任何其他内容。`;

    const userPrompt = `【当前页面】
标题：${page?.title || '未知'}
描述：${page?.description || '无'}
路由：${page?.route_path || '未知'}

【已识别的需求】
${existingReqsText}

【完整会议记录】
${transcriptText || '（无转录记录）'}

【任务】
分析所有讨论内容，结合 DOM 区域信息:
1. 识别新的开发需求（如果有）
2. 更新已有需求的状态
3. 判断哪些需求已经讨论充分（status 设为 "complete"），哪些还需要继续讨论（status 为 "pending"）

输出严格 JSON 格式：
{
  "requirements": [
    {
      "id": "existing-requirement-id 或 null（新需求）",
      "content": "需求描述（清晰、可执行、包含涉及的 DOM 区域/组件）",
      "status": "pending 或 complete",
      "reasoning": "为什么这样判断"
    }
  ],
  "summary": "本次分析的要点摘要"
}`;

    const result = await callCocreateLLM([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ]);

    // 解析 JSON 响应
    let parsed;
    try {
      // 提取 JSON（可能被 markdown 代码块包裹）
      const jsonMatch = result.match(/```json\s*([\s\S]*?)\s*```/) || result.match(/\{[\s\S]*\}/);
      const jsonStr = jsonMatch ? (jsonMatch[1] || jsonMatch[0]) : result;
      parsed = JSON.parse(jsonStr);
    } catch {
      return res.status(500).json({ success: false, error: 'LLM 返回格式解析失败', raw: result });
    }

    // 同步需求到数据库
    const updatedRequirements = [];
    for (const req_item of (parsed.requirements || [])) {
      if (req_item.id && existingReqs?.find(r => r.id === req_item.id)) {
        // 更新已有需求（不覆盖已确认/已发送/已完成的状态）
        const existing = existingReqs.find(r => r.id === req_item.id);
        const keepStatus = ['confirmed', 'sent', 'completed', 'rejected'].includes(existing?.status);
        await supabase
          .from('cocreate_requirements')
          .update({
            content: req_item.content,
            status: keepStatus ? existing.status : (req_item.status === 'complete' ? 'ready' : 'pending'),
            llm_reasoning: req_item.reasoning,
            updated_at: new Date().toISOString(),
          })
          .eq('id', req_item.id);
        const { data: updated } = await supabase.from('cocreate_requirements').select('*').eq('id', req_item.id).single();
        updatedRequirements.push(updated);
      } else {
        // 新增需求：LLM complete → ready（等待前端决定是否自动执行）
        const newId = randomUUID();
        await supabase
          .from('cocreate_requirements')
          .insert({
            id: newId,
            session_id: session.id,
            content: req_item.content,
            status: req_item.status === 'complete' ? 'ready' : 'pending',
            llm_reasoning: req_item.reasoning,
          });
        const { data: newReq } = await supabase.from('cocreate_requirements').select('*').eq('id', newId).single();
        updatedRequirements.push(newReq);
      }
    }

    broadcast({
      type: 'cocreate_requirements',
      sessionId: session.id,
      requirements: updatedRequirements,
      summary: parsed.summary,
    });

    res.json({ success: true, data: { requirements: updatedRequirements, summary: parsed.summary } });
  } catch (error) {
    console.error('[CoCreate] Analyze error:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/cocreate/sessions/:id/requirements
 */
router.get('/api/cocreate/sessions/:id/requirements', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from('cocreate_requirements')
      .select('*')
      .eq('session_id', req.params.id)
      .order('created_at', { ascending: true });
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PATCH /api/cocreate/requirements/:id
 * 更新需求状态（确认/拒绝）
 */
router.patch('/api/cocreate/requirements/:id', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { status } = req.body;
    if (!status) return res.status(400).json({ success: false, error: 'status is required' });

    const { error } = await supabase
      .from('cocreate_requirements')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', req.params.id);
    if (error) throw error;

    const { data: requirement } = await supabase.from('cocreate_requirements').select('*').eq('id', req.params.id).single();
    res.json({ success: true, data: requirement });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
