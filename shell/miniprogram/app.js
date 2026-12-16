App({
  globalData: {
    controlUrl: '',
    appUrl: '',
    authToken: null,
    currentPath: null, // 运行态，不持久化
  },

  onLaunch() {
    // 从本地存储恢复持久化状态
    const controlUrl = wx.getStorageSync('shell_control_url');
    const appUrl = wx.getStorageSync('shell_app_url');
    const authToken = wx.getStorageSync('shell_auth_token');

    if (controlUrl) this.globalData.controlUrl = controlUrl;
    if (appUrl) this.globalData.appUrl = appUrl;
    if (authToken) this.globalData.authToken = authToken;
  },

  setAuth(token, controlUrl, appUrl) {
    this.globalData.authToken = token;
    this.globalData.controlUrl = controlUrl;
    this.globalData.appUrl = appUrl;
    wx.setStorageSync('shell_auth_token', token);
    wx.setStorageSync('shell_control_url', controlUrl);
    wx.setStorageSync('shell_app_url', appUrl);
  },

  clearAuth() {
    this.globalData.authToken = null;
    this.globalData.currentPath = null;
    wx.removeStorageSync('shell_auth_token');
  },

  selectPath(path) {
    const normalized = path.startsWith('/') ? path : '/' + path;
    this.globalData.currentPath = normalized;

    // 更新最近使用
    let recent = wx.getStorageSync('shell_recent_paths') || [];
    recent = recent.filter(p => p !== normalized);
    recent.unshift(normalized);
    wx.setStorageSync('shell_recent_paths', recent.slice(0, 10));
  },

  buildAppUrl(path) {
    const base = this.globalData.appUrl.replace(/\/$/, '');
    const p = path || this.globalData.currentPath;
    return base + (p.startsWith('/') ? p : '/' + p);
  },
});
