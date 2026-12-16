const app = getApp();

Page({
  data: {
    systemUrl: '',
    username: '',
    password: '',
    loading: false,
    error: '',
  },

  onLoad() {
    // 恢复上次的系统地址
    const saved = wx.getStorageSync('shell_control_url');
    if (saved) this.setData({ systemUrl: saved });

    // 已登录则直接跳转
    if (app.globalData.authToken) {
      wx.redirectTo({ url: '/pages/picker/picker' });
    }
  },

  onUrlInput(e) { this.setData({ systemUrl: e.detail.value }); },
  onUsernameInput(e) { this.setData({ username: e.detail.value }); },
  onPasswordInput(e) { this.setData({ password: e.detail.value }); },

  async handleLogin() {
    this.setData({ loading: true, error: '' });

    const controlUrl = this.data.systemUrl.replace(/\/$/, '');

    try {
      // 检查是否启用鉴权
      const checkRes = await wxRequest(`${controlUrl}/api/auth/check`);
      const checkData = checkRes.data;

      if (checkData.authEnabled) {
        const loginRes = await wxRequest(`${controlUrl}/api/auth/login`, {
          method: 'POST',
          data: { username: this.data.username, password: this.data.password },
        });
        if (!loginRes.data.success) {
          throw new Error(loginRes.data.error || '登录失败');
        }
      }

      // 获取 shell 配置
      const configRes = await wxRequest(`${controlUrl}/api/shell/config`);
      const appUrl = configRes.data.config?.appUrl || controlUrl.replace(':43000', ':53781');

      app.setAuth('session-active', controlUrl, appUrl);
      wx.redirectTo({ url: '/pages/picker/picker' });
    } catch (err) {
      this.setData({ error: err.message || '连接失败' });
    } finally {
      this.setData({ loading: false });
    }
  },
});

// wx.request Promise 封装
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
