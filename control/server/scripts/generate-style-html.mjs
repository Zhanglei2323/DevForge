#!/usr/bin/env node
/**
 * 调用 Gemini API 从截图生成 UI 风格 HTML
 * 供 Claude Code 在对话流程中调用
 *
 * 用法：STYLE_API_KEY=xxx STYLE_BASE_URL=xxx STYLE_MODEL=xxx node generate-style-html.mjs <image-path> [description]
 * 输出：纯 HTML 代码（stdout）
 */
import { readFileSync } from 'fs';
import { extname } from 'path';

const imagePath = process.argv[2];
const description = process.argv[3] || '';

if (!imagePath) {
  console.error('Usage: node generate-style-html.mjs <image-path> [description]');
  process.exit(1);
}

const apiKey = process.env.STYLE_API_KEY;
const baseUrl = process.env.STYLE_BASE_URL;
const model = process.env.STYLE_MODEL;

if (!apiKey || !baseUrl || !model) {
  console.error('Missing env: STYLE_API_KEY, STYLE_BASE_URL, STYLE_MODEL');
  process.exit(1);
}

const ext = extname(imagePath).toLowerCase();
const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const mimeType = mimeMap[ext] || 'image/png';
const imageBase64 = readFileSync(imagePath).toString('base64');

const systemPrompt = `你是一个 UI 风格分析专家。分析截图中的视觉设计风格，生成一个展示该风格的纯 HTML 页面。
要求：
1. 单个自包含 HTML 文件，所有 CSS 内联在 <style> 标签中
2. 不使用外部依赖（可用 Google Fonts 的 @import）
3. 展示该风格的典型 UI 组件：卡片、按钮、输入框、表格、导航栏、列表
4. 精确还原截图中的配色、字体、间距、边框、阴影、圆角等视觉特征
5. 页面标题用 <h1> 展示风格名称
6. 只输出完整的 HTML 代码，不要输出 markdown 代码围栏，不要输出任何解释性文字`;

const userContent = [
  { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } },
  { type: 'text', text: description
    ? `请参考这个截图的 UI 风格生成样式参考页。用户描述：${description}`
    : '请参考这个截图的 UI 风格生成样式参考页。' }
];

const response = await fetch(`${baseUrl}/chat/completions`, {
  method: 'POST',
  headers: {
    'Authorization': `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent }
    ],
    temperature: 0.3,
    max_tokens: 8192
  })
});

if (!response.ok) {
  const errText = await response.text();
  console.error(`API error (${response.status}): ${errText.slice(0, 300)}`);
  process.exit(1);
}

const data = await response.json();
if (!data.choices?.[0]) {
  console.error('Unexpected API response');
  process.exit(1);
}

let html = data.choices[0].message.content;
// 去掉可能的 markdown 代码围栏
html = html.replace(/^```html?\n?/i, '').replace(/\n?```\s*$/i, '').trim();

process.stdout.write(html);
