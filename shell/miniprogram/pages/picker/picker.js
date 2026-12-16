const app = getApp();

Page({
  data: {
    pages: [],
    filteredPages: [],
    recentPaths: [],
    searchQuery: '',
    customPath: '',
    loading: true,
  },

  onLoad() {
    if (!app.globalData.authToken) {
      wx.redirectTo({ url: '/pages/login/login' });
      return;
    }
    this.setData({
      recentPaths: wx.getStorageSync('shell_recent_paths') || [],
    });
    this.fetchPages();
  },

  onSearchInput(e) {
    const q = e.detail.value;
    this.setData({
      searchQuery: q,
      filteredPages: q ? this.data.pages.filter(p =>
        p.title.toLowerCase().includes(q.toLowerCase()) ||
        p.routePath.toLowerCase().includes(q.toLowerCase())
      ) : this.data.pages,
    });
  },

  onCustomInput(e) {
    this.setData({ customPath: e.detail.value });
  },

  async fetchPages() {
    this.setData({ loading: true });
    try {
      const res = await wxRequest(`${app.globalData.controlUrl}/api/pages`);
      const list = res.data.data || res.data.pages || res.data || [];
      const pages = (Array.isArray(list) ? list : []).map(p => ({
        id: p.id,
        title: p.title || p.pwa_name || p.route_path,
        routePath: p.route_path,
        status: p.status,
      }));
      this.setData({ pages, filteredPages: pages });
    } catch (err) {
      console.error('Failed to load pages:', err);
    } finally {
      this.setData({ loading: false });
    }
  },

  onSelectPath(e) {
    const path = e.currentTarget.dataset.path;
    this.navigateToApp(path);
  },

  handleCustomPath() {
    const path = this.data.customPath || this.data.searchQuery;
    if (path) this.navigateToApp(path);
  },

  navigateToApp(path) {
    const normalized = path.startsWith('/') ? path : '/' + path;
    app.selectPath(normalized);
    const url = app.buildAppUrl(normalized);
    wx.navigateTo({
      url: '/pages/runtime/runtime?appUrl=' + encodeURIComponent(url) + '&path=' + encodeURIComponent(normalized),
    });
  },

  handleLogout() {
    const controlUrl = app.globalData.controlUrl;
    wxRequest(`${controlUrl}/api/auth/logout`, { method: 'POST' }).catch(() => {});
    app.clearAuth();
    wx.redirectTo({ url: '/pages/login/login' });
  },
});

function wxRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method: options.method || 'GET',
      data: options.data,
      header: { 'Content-Type': 'application/json' },
      success: resolve,
      fail: reject,
    });
  });
}
