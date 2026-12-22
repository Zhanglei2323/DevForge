import express from 'express';

const router = express.Router();

const CONTROL_BACKEND = process.env.CONTROL_BACKEND_URL || 'http://localhost:3000';

// DevForge 的默认品牌（主题色、图标）。应用自己设置的名称、图标、主题色原样使用，这里只是把“应用没有设置时”的默认值
// 从旧品牌的紫色和旧图标换成 DevForge 的
const DEFAULT_THEME_COLOR = '#101213';
const DEFAULT_ICONS = [
  { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
];

const DEFAULT_MANIFEST = {
  name: 'DevForge',
  short_name: 'DevForge',
  description: 'DevForge 构建的应用',
  theme_color: DEFAULT_THEME_COLOR,
  background_color: DEFAULT_THEME_COLOR,
  display: 'standalone',
  scope: '/',
  start_url: '/',
  icons: DEFAULT_ICONS
};

router.get('/api/pwa/manifest.json', async (req, res) => {
  const route = req.query.route;

  if (!route || route === '/') {
    return res.json(DEFAULT_MANIFEST);
  }

  try {
    const r = await fetch(`${CONTROL_BACKEND}/api/pages/active`);
    const d = await r.json();

    if (!d.success) return res.json(DEFAULT_MANIFEST);

    const page = d.data.find(p => p.route_path === route);
    if (!page || (!page.pwa_name && !page.pwa_icon && !page.pwa_theme_color)) {
      return res.json(DEFAULT_MANIFEST);
    }

    // 应用自己的设置优先；只有应用没有设置图标时才用 DevForge 的默认图标（应用自己的图标照原样登记，三项都不变）
    const name = page.pwa_name || page.title || 'DevForge';
    const themeColor = page.pwa_theme_color || DEFAULT_THEME_COLOR;
    const icons = page.pwa_icon
      ? [
          { src: page.pwa_icon, sizes: '192x192', type: 'image/png' },
          { src: page.pwa_icon, sizes: '512x512', type: 'image/png' },
          { src: page.pwa_icon, sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      : DEFAULT_ICONS;

    const manifest = {
      name,
      short_name: name.length > 12 ? name.slice(0, 12) : name,
      description: page.description || name,
      theme_color: themeColor,
      background_color: '#f7f8fc',
      display: 'standalone',
      scope: '/',
      start_url: route,
      icons
    };

    res.json(manifest);
  } catch {
    res.json(DEFAULT_MANIFEST);
  }
});

export default router;
