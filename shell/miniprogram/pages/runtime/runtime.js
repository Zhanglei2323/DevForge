const app = getApp();

Page({
  data: {
    appUrl: '',
    path: '',
    error: '',
  },

  onLoad(options) {
    const appUrl = decodeURIComponent(options.appUrl || '');
    const path = decodeURIComponent(options.path || '');

    if (!appUrl) {
      this.setData({ error: '缺少应用地址' });
      return;
    }

    // 设置导航栏标题
    wx.setNavigationBarTitle({ title: path || '应用' });

    this.setData({ appUrl, path });
  },

  /**
   * 接收 web-view 内页面通过 wx.miniProgram.postMessage 发来的消息
   * 用于桥接小程序原生能力（蓝牙、扫码、位置等）
   */
  onWebViewMessage(e) {
    const data = e.detail?.data;
    if (!data || !Array.isArray(data)) return;

    // postMessage 的数据是累积的数组，取最后一条
    const msg = data[data.length - 1];
    if (!msg || !msg.type) return;

    console.log('[Shell:miniprogram] webview message:', msg.type, msg);

    switch (msg.type) {
      case 'scanCode':
        wx.scanCode({
          success: (res) => this.postBackToWebView({ type: 'scanCode:result', data: res }),
          fail: (err) => this.postBackToWebView({ type: 'scanCode:error', error: err.errMsg }),
        });
        break;

      case 'getLocation':
        wx.getLocation({
          type: 'gcj02',
          success: (res) => this.postBackToWebView({ type: 'getLocation:result', data: res }),
          fail: (err) => this.postBackToWebView({ type: 'getLocation:error', error: err.errMsg }),
        });
        break;

      case 'chooseImage':
        wx.chooseMedia({
          count: msg.count || 1,
          mediaType: ['image'],
          success: (res) => this.postBackToWebView({ type: 'chooseImage:result', data: res }),
          fail: (err) => this.postBackToWebView({ type: 'chooseImage:error', error: err.errMsg }),
        });
        break;

      case 'vibrate':
        wx.vibrateShort({ type: 'medium' });
        break;

      case 'showToast':
        wx.showToast({ title: msg.title || '', icon: msg.icon || 'none' });
        break;

      default:
        console.warn('[Shell:miniprogram] Unknown message type:', msg.type);
    }
  },

  /**
   * 目前 web-view 没有直接从小程序向页面发消息的 API。
   * 常用的替代方案：
   * 1. 页面轮询一个接口拿结果
   * 2. 通过 URL hash/query 传参后重新加载
   * 3. 使用 WebSocket 双向通信
   *
   * 这里用方案 3 的简化版：通过 control 后端中转
   */
  postBackToWebView(msg) {
    const controlUrl = app.globalData.controlUrl;
    wx.request({
      url: `${controlUrl}/api/shell/logs`,
      method: 'POST',
      data: { logs: JSON.stringify(msg), routePath: this.data.path, level: 'bridge' },
      header: { 'Content-Type': 'application/json' },
    });
  },

  onWebViewError(e) {
    console.error('[Shell:miniprogram] webview error:', e);
    this.setData({ error: '页面加载失败，请检查网络或系统地址' });
  },

  goBack() {
    wx.navigateBack();
  },
});
