<template>
  <div class="absolute inset-0 w-full h-full overflow-y-auto pb-32">
    <!-- Elegant Header -->
    <div class="max-w-7xl mx-auto px-6 pt-5 sm:pt-12 pb-8 flex flex-col sm:flex-row justify-between items-start sm:items-end gap-6">
      <div>
        <h1 class="text-3xl font-serif font-semibold tracking-tight text-ink-900">应用与项目</h1>
        <p class="text-ink-500 mt-2 font-medium">应用按项目归置，开发与生产各自独立。</p>
      </div>

      <!-- Status Pills -->
      <div class="flex items-center gap-2 flex-wrap">
        <!-- Dev Status -->
        <div class="flex items-center gap-1.5 bg-paper px-2 py-1.5 rounded-full border border-stone-200 shadow-subtle">
          <div class="flex items-center gap-2 px-3 py-1 bg-surface rounded-full">
            <div class="w-2 h-2 rounded-full" :class="statusDotClass"></div>
            <span class="text-xs font-medium text-ink-800">DEV {{ statusLabel }}</span>
          </div>
          <div class="flex gap-0.5 px-1">
            <button @click="doAction('start')" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-full transition-colors" title="启动开发">
              <i class="ph-fill ph-play text-sm"></i>
            </button>
            <button @click="doAction('stop')" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-colors" title="停止开发">
              <i class="ph-fill ph-stop text-sm"></i>
            </button>
            <button @click="doAction('restart')" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 rounded-full transition-colors" title="重启开发">
              <i class="ph-bold ph-arrows-clockwise text-sm"></i>
            </button>
          </div>
        </div>

        <!-- Prod Status & Publish -->
        <div class="flex items-center gap-1.5 bg-paper px-2 py-1.5 rounded-full border border-stone-200 shadow-subtle">
          <div class="flex items-center gap-2 px-3 py-1 bg-surface rounded-full">
            <div class="w-2 h-2 rounded-full" :class="prodDotClass"></div>
            <span class="text-xs font-medium text-ink-800">PROD {{ prodLabel }}</span>
          </div>
          <div class="flex gap-0.5 px-1">
            <button @click="publishToProd" class="h-7 flex items-center gap-1.5 px-3 text-xs font-medium rounded-full transition-colors" :class="publishBusy ? 'text-amber-600 bg-amber-50 cursor-wait' : 'text-brand-600 hover:bg-brand-50'" :disabled="publishBusy" title="构建并发布到生产环境（结果会如实显示：成功、构建失败、启动失败或未确认）" data-testid="collection-publish-button">
              <i class="text-sm" :class="publishBusy ? 'ph ph-circle-notch animate-spin' : 'ph-bold ph-rocket-launch'"></i>
              <span>{{ publishBusy ? (publishStageLabel) : '发布' }}</span>
            </button>
            <button @click="doProdAction('stop')" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-colors" title="停止生产">
              <i class="ph-fill ph-stop text-sm"></i>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 发布结果：来自发布记录（构建成功 / 构建失败 / 启动失败 / 未确认），不是"重启命令已执行" -->
    <div v-if="publishBanner" class="max-w-7xl mx-auto px-6 mb-4" data-testid="publish-banner">
      <div class="flex items-start gap-3 p-4 rounded-2xl border text-sm" :class="publishBanner.box">
        <i class="text-xl mt-px shrink-0" :class="publishBanner.icon"></i>
        <div class="flex-1 min-w-0 leading-relaxed">
          <p class="font-medium" :class="publishBanner.titleClass">{{ publishBanner.title }}</p>
          <p v-if="publishBanner.text" class="text-xs mt-0.5 break-words opacity-90">{{ publishBanner.text }}</p>
        </div>
        <button v-if="publishBanner.recheck" @click="recheckPublish" class="shrink-0 px-3 py-1.5 text-xs font-medium rounded-full bg-paper border border-stone-200 hover:border-stone-300 transition-colors">重新检查</button>
        <button @click="dismissedPublishId = publishBanner.id" class="shrink-0 w-7 h-7 flex items-center justify-center rounded-full hover:bg-black/5 transition-colors" title="关闭提示">
          <i class="ph ph-x text-sm"></i>
        </button>
      </div>
    </div>

    <!-- 升级后待处理的应用：原先靠控制台登录挡住访客，现在已锁住，等用户设置访问密码或明确关闭保护 -->
    <div v-if="lockedPages.length" class="max-w-7xl mx-auto px-6 mb-6">
      <div class="flex flex-col sm:flex-row sm:items-center gap-3 p-4 rounded-2xl bg-amber-50 border border-amber-200" data-testid="legacy-lock-banner">
        <i class="ph ph-lock-key text-xl text-amber-600 shrink-0"></i>
        <div class="flex-1 text-sm text-amber-800 leading-relaxed min-w-0">
          <p class="font-medium">{{ lockedPages.length }} 个应用升级前依靠控制台登录保护，目前已锁住</p>
          <p class="text-xs mt-0.5 text-amber-700">现在打开应用不再需要控制台密码。请为这些应用设置独立的访问密码，或明确关闭保护（在应用的"更多操作"菜单里）。</p>
        </div>
        <div class="flex flex-wrap gap-2 shrink-0">
          <button v-for="p in lockedPages" :key="p.id" @click="onPageAction('access-password', p)"
            class="px-3 py-1.5 text-xs font-medium text-amber-800 bg-paper border border-amber-200 rounded-full hover:border-amber-400 transition-colors">
            处理「{{ p.title }}」
          </button>
        </div>
      </div>
    </div>

    <!-- 项目：一组应用 + 相关对话的逻辑归属（不对应独立的容器或代码仓库） -->
    <div class="max-w-7xl mx-auto px-6 mb-8" data-testid="projects-section">
      <div class="flex items-center justify-between mb-3">
        <div class="flex items-center gap-3">
          <i class="ph ph-folders text-xl text-brand-500"></i>
          <h2 class="font-serif text-xl font-semibold text-ink-900">项目</h2>
          <span class="text-[11px] px-2 py-0.5 bg-stone-100 text-ink-500 rounded-full font-medium">{{ projects.length }}</span>
        </div>
        <button @click="openProjectForm(null)" data-testid="new-project"
          class="h-8 inline-flex items-center gap-1.5 px-3 text-xs font-medium text-brand-600 hover:bg-brand-50 rounded-full transition-colors">
          <i class="ph ph-plus text-sm"></i>新建项目
        </button>
      </div>
      <div v-if="projects.length" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
        <ProjectCard v-for="pr in projects" :key="pr.id" :project="pr" :projects="projects" :canOpenProd="!!appProdBaseUrl"
          @edit="openProjectForm" @delete="deleteProject" @remove-app="removeAppFromProject" @add-app="addAppProject = $event"
          @view-conversations="viewProjectConversations" @new-conversation="newProjectConversation" @page-action="onPageAction" />
      </div>
      <p v-else class="text-sm text-ink-400">还没有项目。项目用来把相关的应用（例如一个产品的用户端、管理后台、收银端）和对话归到一起。</p>
    </div>

    <!-- Page Cards（有项目时这里只显示还没有归入项目的应用） -->
    <div class="max-w-7xl mx-auto px-6">
      <div v-if="standalonePages.length">
        <div class="flex items-center gap-3 mb-3">
          <i class="ph ph-cards text-xl text-ink-500"></i>
          <h2 class="font-serif text-xl font-semibold text-ink-900">{{ projects.length ? '独立应用' : '应用' }}</h2>
          <span class="text-[11px] px-2 py-0.5 bg-stone-100 text-ink-500 rounded-full font-medium">{{ standalonePages.length }}</span>
        </div>
        <!-- View toggle -->
        <div class="flex items-center justify-end mb-3">
          <button @click="forceViewMode = forceViewMode === 'compact' ? 'card' : 'compact'"
            class="w-8 h-8 flex items-center justify-center text-ink-400 hover:text-ink-700 hover:bg-stone-100 rounded-full transition-colors"
            :title="isCompact ? '切换卡片视图' : '切换紧凑视图'">
            <i :class="isCompact ? 'ph ph-squares-four' : 'ph ph-list'"></i>
          </button>
        </div>

        <!-- Card View -->
        <div v-if="!isCompact" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          <PageCard v-for="p in standalonePages" :key="p.id" :page="p" :prodAvailable="!!appProdBaseUrl" :projects="projects" @action="onPageAction" />
        </div>

        <!-- Compact List View -->
        <div v-else class="bg-paper border border-stone-200 rounded-2xl overflow-hidden divide-y divide-stone-100">
          <div v-for="p in standalonePages" :key="p.id"
            @click="previewPage(p)"
            class="flex items-center gap-3 px-4 py-3 hover:bg-surface/60 transition-colors cursor-pointer group">
            <div class="w-2 h-2 rounded-full shrink-0" :class="p.status === 'active' ? 'bg-emerald-500' : p.status === 'building' ? 'bg-brand-500 animate-pulse' : 'bg-stone-300'"></div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <span class="font-medium text-sm text-ink-900 truncate">{{ p.title }}</span>
                <i v-if="p.accessLocked" class="ph ph-lock-key text-amber-500 text-xs shrink-0" title="升级前依靠控制台登录保护，现已锁住：请设置访问密码或关闭保护"></i>
                <i v-else-if="p.hasAccessPassword" class="ph ph-key text-brand-500 text-xs shrink-0" title="已设置访问密码"></i>
              </div>
              <span class="text-[11px] font-mono text-ink-400 truncate block">{{ p.route_path }}</span>
            </div>
            <div class="flex gap-0.5 shrink-0" @click.stop>
              <button @click="onPageAction('visual-edit', p)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-violet-500 transition-colors" title="可视化编辑">
                <i class="ph ph-cursor-click text-sm"></i>
              </button>
              <button @click="openPage(p)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-brand-600 transition-colors" title="新窗口打开（开发）">
                <i class="ph ph-arrow-up-right text-sm"></i>
              </button>
              <button v-if="appProdBaseUrl" @click="openProdPage(p)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-emerald-600 transition-colors" title="新窗口打开（生产）">
                <i class="ph ph-rocket-launch text-sm"></i>
              </button>
              <PageMenu :page="p" :projects="projects" variant="list" @action="onPageAction" />
            </div>
          </div>
        </div>
      </div>

      <!-- Empty State -->
      <div v-else class="flex flex-col items-center justify-center py-24 text-ink-400 text-center">
        <div class="w-20 h-20 bg-stone-100 rounded-full flex items-center justify-center mb-6">
          <i class="ph ph-wind text-4xl text-ink-300"></i>
        </div>
        <h3 class="font-serif text-xl font-medium text-ink-800 mb-2">{{ pages.length ? '所有应用都已归入项目' : '还没有应用' }}</h3>
        <p class="text-ink-500">{{ pages.length ? '在项目卡片里查看和打开它们。' : '前往对话面板，告诉 AI 你想要的应用。' }}</p>
      </div>
    </div>

    <!-- Exported Containers -->
    <div v-if="exports.length" class="max-w-7xl mx-auto px-6 mt-12">
      <div class="flex items-center gap-3 mb-4">
        <i class="ph ph-package text-xl text-blue-500"></i>
        <h2 class="font-serif text-xl font-semibold text-ink-900">已导出容器</h2>
        <span class="text-[11px] px-2 py-0.5 bg-stone-100 text-ink-500 rounded-full font-medium">{{ exports.length }}</span>
        <button @click="fetchExports" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-ink-700 hover:bg-stone-100 rounded-full transition-colors" title="刷新">
          <i class="ph ph-arrows-clockwise text-sm"></i>
        </button>
      </div>
      <div class="space-y-2">
        <div v-for="exp in exports" :key="exp.id" class="flex items-center gap-4 p-4 bg-paper border border-stone-200 rounded-2xl hover:border-stone-300 transition-colors group">
          <div class="w-2.5 h-2.5 rounded-full shrink-0" :class="exp.status === 'running' ? 'bg-emerald-500' : exp.status === 'building' ? 'bg-amber-500 animate-pulse' : exp.status === 'failed' ? 'bg-red-500' : 'bg-stone-300'"></div>
          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2">
              <span class="font-medium text-sm text-ink-900 truncate">{{ exp.page_title }}</span>
              <span v-if="exp.subdomain && exportDomainCache" class="text-xs font-mono text-blue-500 bg-blue-50 px-2 py-0.5 rounded border border-blue-200">{{ exp.subdomain }}.{{ exportDomainCache }}</span>
              <span v-else class="text-xs font-mono text-ink-400 bg-surface px-2 py-0.5 rounded border border-stone-100">:{{ exp.port }}</span>
              <span v-if="exp.db_type" class="text-[10px] px-1.5 py-0.5 rounded border font-medium" :class="exp.db_type === 'supabase' ? 'text-violet-600 bg-violet-50 border-violet-200' : 'text-stone-500 bg-stone-50 border-stone-200'">{{ exp.db_type === 'supabase' ? 'Supabase' : 'SQLite' }}</span>
              <span v-if="exp.multi_user_auth" class="text-[10px] px-1.5 py-0.5 bg-teal-50 text-teal-600 rounded border border-teal-200 font-medium">多用户</span>
              <span v-if="exp.status === 'building'" class="text-[10px] px-2 py-0.5 bg-amber-50 text-amber-600 rounded-full font-medium">构建中...</span>
              <span v-if="exp.status === 'failed'" class="text-[10px] px-2 py-0.5 bg-red-50 text-red-600 rounded-full font-medium">失败</span>
            </div>
            <p v-if="exp.status === 'running'" class="text-xs text-ink-400 mt-0.5">
              <span class="text-ink-500">凭证:</span> {{ exp.auth_username }} / {{ exp.auth_password }}
            </p>
            <p v-if="exp.error_message" class="text-xs text-red-500 mt-0.5 truncate">{{ exp.error_message }}</p>
          </div>
          <div class="flex gap-1 shrink-0">
            <button v-if="exp.status === 'running' || exp.status === 'stopped'" @click="syncExportContainer(exp.id, exp.page_title)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-blue-600 hover:bg-blue-50 transition-colors" title="同步更新">
              <i class="ph ph-arrows-clockwise text-sm"></i>
            </button>
            <button v-if="exp.status === 'running'" @click="openExport(exp)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 transition-colors" title="打开">
              <i class="ph ph-arrow-up-right text-sm"></i>
            </button>
            <button v-if="exp.status === 'running'" @click="stopExportContainer(exp.id)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-amber-600 hover:bg-amber-50 transition-colors" title="停止">
              <i class="ph-fill ph-stop text-sm"></i>
            </button>
            <button v-if="exp.status === 'stopped'" @click="startExportContainer(exp.id)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-emerald-600 hover:bg-emerald-50 transition-colors" title="启动">
              <i class="ph-fill ph-play text-sm"></i>
            </button>
            <button v-if="exp.status === 'failed'" @click="retryExportContainer(exp.id, exp.page_title)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 transition-colors" title="继续导出">
              <i class="ph ph-arrow-clockwise text-sm"></i>
            </button>
            <button @click="deleteExportContainer(exp.id, exp.page_title)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-red-500 hover:bg-red-50 transition-colors" title="删除">
              <i class="ph ph-trash text-sm"></i>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- File Editor -->
    <div class="max-w-7xl mx-auto px-6 mt-12 mb-8">
      <div class="flex items-center gap-3 mb-4">
        <i class="ph ph-folder-open text-xl text-ink-500"></i>
        <h2 class="font-serif text-xl font-semibold text-ink-900">文件系统</h2>
      </div>
      <FileEditorPanel />
    </div>

    <!-- Preview Drawer Backdrop -->
    <Teleport to="body">
      <Transition name="drawer-backdrop">
        <div
          v-if="previewVisible"
          class="fixed inset-0 bg-black/40 backdrop-blur-sm z-[100]"
          @click="closePreview"
        ></div>
      </Transition>

      <!-- Preview Drawer -->
      <Transition name="drawer">
        <div
          v-if="previewVisible"
          class="fixed inset-x-0 bottom-0 z-[101] flex flex-col bg-paper rounded-t-2xl shadow-2xl"
          style="height: 85vh; max-height: 85vh;"
        >
          <!-- Drawer Handle -->
          <div class="flex items-center justify-center pt-3 pb-1 cursor-grab" @click="closePreview">
            <div class="w-10 h-1 bg-stone-300 rounded-full"></div>
          </div>

          <!-- Drawer Header -->
          <div class="flex items-center justify-between px-5 pb-3 border-b border-stone-200">
            <div class="flex items-center gap-3 min-w-0">
              <h3 class="font-serif font-semibold text-ink-900 text-lg truncate">{{ previewTitle }}</h3>
              <span class="text-xs font-mono text-ink-400 bg-surface px-2 py-0.5 rounded border border-stone-100 shrink-0">{{ previewRoute }}</span>
            </div>
            <div class="flex items-center gap-1 shrink-0 ml-3">
              <button
                @click="toggleDebug"
                class="w-8 h-8 rounded-full flex items-center justify-center transition-colors"
                :class="debugMode ? 'text-amber-500 bg-amber-50' : 'text-ink-500 hover:text-brand-600 hover:bg-brand-50'"
                title="调试模式"
              >
                <i class="ph ph-bug text-lg"></i>
              </button>
              <button
                @click="openPreviewInNewWindow"
                class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-brand-600 hover:bg-brand-50 transition-colors"
                title="新窗口打开"
              >
                <i class="ph ph-arrow-up-right text-lg"></i>
              </button>
              <button
                @click="refreshPreview"
                class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-brand-600 hover:bg-brand-50 transition-colors"
                title="刷新"
              >
                <i class="ph ph-arrows-clockwise text-lg"></i>
              </button>
              <button
                @click="closePreview"
                class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-ink-900 hover:bg-stone-100 transition-colors"
                title="关闭"
              >
                <i class="ph ph-x text-lg"></i>
              </button>
            </div>
          </div>

          <!-- Iframe -->
          <div class="flex-1 min-h-0 relative">
            <div v-if="iframeLoading" class="absolute inset-0 flex items-center justify-center bg-surface">
              <div class="flex flex-col items-center gap-3 text-ink-400">
                <i class="ph ph-circle-notch text-3xl animate-spin"></i>
                <span class="text-sm">加载中...</span>
              </div>
            </div>
            <iframe
              v-if="previewUrl"
              ref="iframeRef"
              :src="previewUrl"
              class="w-full h-full border-0"
              @load="iframeLoading = false"
            ></iframe>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- PWA Settings Modal -->
    <Teleport to="body">
      <Transition name="drawer-backdrop">
        <div v-if="pwaModalVisible" class="fixed inset-0 bg-black/40 backdrop-blur-sm z-[100]" @click="pwaModalVisible = false"></div>
      </Transition>
      <Transition name="drawer">
        <div v-if="pwaModalVisible" class="fixed inset-x-0 bottom-0 z-[101] flex flex-col bg-paper rounded-t-2xl shadow-2xl" style="max-height: 80vh;">
          <div class="flex items-center justify-center pt-3 pb-1 cursor-grab" @click="pwaModalVisible = false">
            <div class="w-10 h-1 bg-stone-300 rounded-full"></div>
          </div>
          <div class="flex items-center justify-between px-5 pb-3 border-b border-stone-200">
            <div class="flex items-center gap-2">
              <i class="ph ph-device-mobile text-lg text-brand-600"></i>
              <h3 class="font-serif font-semibold text-ink-900">PWA 设置</h3>
              <span class="text-xs font-mono text-ink-400 bg-surface px-2 py-0.5 rounded border border-stone-100">{{ pwaPage?.route_path }}</span>
            </div>
            <button @click="pwaModalVisible = false" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-ink-900 hover:bg-stone-100 transition-colors">
              <i class="ph ph-x text-lg"></i>
            </button>
          </div>
          <div class="overflow-y-auto p-5 space-y-6">
            <!-- Icon Upload -->
            <div>
              <label class="text-sm font-medium text-ink-700 mb-2 block">应用图标</label>
              <div class="flex items-center gap-4">
                <div class="w-16 h-16 rounded-2xl bg-surface border border-stone-200 flex items-center justify-center overflow-hidden shrink-0">
                  <img v-if="pwaForm.iconPreview" :src="pwaForm.iconPreview" class="w-full h-full object-cover" />
                  <i v-else class="ph ph-image text-2xl text-ink-300"></i>
                </div>
                <div class="flex flex-col gap-2">
                  <label class="flex items-center gap-2 px-4 py-2 rounded-full bg-surface border border-stone-200 text-sm font-medium text-ink-700 hover:bg-paper hover:border-stone-300 cursor-pointer transition-colors">
                    <i class="ph ph-upload-simple"></i>
                    <span>上传图标</span>
                    <input type="file" accept="image/*" class="hidden" @change="handlePwaIconUpload" />
                  </label>
                  <p class="text-xs text-ink-400">建议 512x512 正方形 PNG</p>
                </div>
              </div>
            </div>

            <!-- App Name -->
            <div>
              <label class="text-sm font-medium text-ink-700 mb-2 block">应用名称</label>
              <input v-model="pwaForm.name" type="text" placeholder="安装后显示的名称" class="w-full px-3 py-2 text-sm border border-stone-200 rounded-xl outline-none focus:border-brand-400 transition-colors" />
            </div>

            <!-- Theme Color -->
            <div>
              <label class="text-sm font-medium text-ink-700 mb-2 block">主题色</label>
              <div class="flex items-center gap-3">
                <input v-model="pwaForm.themeColor" type="color" class="w-10 h-10 rounded-xl border border-stone-200 cursor-pointer p-0.5" />
                <input v-model="pwaForm.themeColor" type="text" placeholder="#667eea" class="flex-1 px-3 py-2 text-sm border border-stone-200 rounded-xl outline-none focus:border-brand-400 font-mono transition-colors" />
              </div>
            </div>

            <!-- Save Button -->
            <div class="flex gap-3 pt-2">
              <button @click="savePwaSettings" :disabled="pwaSaving" class="flex-1 py-2.5 bg-ink-900 text-white text-sm font-medium rounded-xl hover:bg-ink-800 transition-colors disabled:opacity-50">
                {{ pwaSaving ? '保存中...' : '保存设置' }}
              </button>
              <button v-if="pwaForm.iconPreview" @click="removePwaIcon" class="px-4 py-2.5 text-sm font-medium text-red-600 bg-red-50 rounded-xl hover:bg-red-100 transition-colors">
                移除图标
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- 访问密码（TASK-05：DEV / PROD 独立访问） -->
    <PageAccessModal :visible="!!accessPageId" :page="accessPage" @close="accessPageId = null" @changed="onAccessChanged" @ask-ai="askAi" />

    <!-- 新建 / 编辑项目 -->
    <ProjectFormModal ref="projectFormRef" :visible="projectFormVisible" :project="projectFormProject" :saving="projectSaving"
      @close="projectFormVisible = false" @submit="submitProject" />

    <!-- 把已有的应用加入项目 -->
    <Teleport to="body">
      <div v-if="addAppProject" class="fixed inset-0 z-[120] flex items-center justify-center p-4">
        <div class="absolute inset-0 bg-ink-900/20 backdrop-blur-[3px]" @click="addAppProject = null"></div>
        <div class="relative bg-paper rounded-2xl shadow-float border border-stone-200 w-full max-w-sm animate-fade-in-up" data-testid="add-app-modal">
          <div class="flex items-center justify-between px-6 pt-5 pb-2">
            <h3 class="font-serif text-lg font-semibold text-ink-900">添加应用到「{{ addAppProject.name }}」</h3>
            <button @click="addAppProject = null" class="w-8 h-8 flex items-center justify-center text-ink-400 hover:text-ink-900 hover:bg-stone-100 rounded-full transition-colors">
              <i class="ph ph-x text-lg"></i>
            </button>
          </div>
          <div class="px-6 pb-6 space-y-2">
            <div v-if="addAppCandidates.length" class="space-y-1.5 max-h-72 overflow-y-auto">
              <div v-for="p in addAppCandidates" :key="p.id" class="flex items-center gap-3 px-3 py-2.5 bg-surface border border-stone-100 rounded-xl">
                <div class="min-w-0 flex-1">
                  <div class="text-sm font-medium text-ink-800 truncate">{{ p.title }}</div>
                  <div class="text-[11px] font-mono text-ink-400 truncate">{{ p.route_path }}</div>
                </div>
                <button @click="addAppToProject(p)" class="px-3 py-1.5 text-xs font-medium text-brand-600 hover:bg-brand-50 rounded-full transition-colors" data-testid="add-app-button">加入</button>
              </div>
            </div>
            <p v-else class="text-sm text-ink-400 py-6 text-center">没有可以添加的应用：已有应用都已经在项目里了。<br />可以先在对话里让 AI 创建新的应用。</p>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Export Modal -->
    <ExportModal
      :page="exportModalPage"
      :visible="exportModalVisible"
      :exportDomain="exportDomainCache"
      @close="exportModalVisible = false"
      @export="doExport"
    />
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import PageCard from '../components/PageCard.vue'
import FileEditorPanel from '../components/FileEditorPanel.vue'
import ExportModal from '../components/ExportModal.vue'
import ProjectCard from '../components/ProjectCard.vue'
import ProjectFormModal from '../components/ProjectFormModal.vue'
import PageAccessModal from '../components/PageAccessModal.vue'
import PageMenu from '../components/PageMenu.vue'
import { useProjects } from '../composables/useProjects'
import { usePublish, publishStatusLabel, formatDuration } from '../composables/usePublish'

const router = useRouter()
const API = ''
const pages = ref([])
const appStatus = ref('stopped')
const prodStatus = ref('stopped')
const appBaseUrl = ref('')
const appProdBaseUrl = ref('')
const shellDebugBaseUrl = ref('')
const forceViewMode = ref(null) // null = auto, 'card' | 'compact'
let timer = null

const COMPACT_THRESHOLD = 6
// 项目（TASK-05）：应用可以归入项目；有项目时主列表只显示还没有归入项目的应用
const { projects, fetchProjects, createProject, updateProject, deleteProject: deleteProjectApi, addApp, removeApp } = useProjects()
const standalonePages = computed(() => (projects.value.length ? pages.value.filter(p => !p.app_project_id) : pages.value))

const isCompact = computed(() => {
  if (forceViewMode.value) return forceViewMode.value === 'compact'
  return standalonePages.value.length > COMPACT_THRESHOLD
})

const statusDotClass = computed(() => {
  if (appStatus.value === 'running') return 'bg-emerald-500'
  if (appStatus.value === 'restarting') return 'bg-brand-500 animate-pulse'
  return 'bg-ink-300'
})

const statusLabel = computed(() => {
  if (appStatus.value === 'running') return '运行中'
  if (appStatus.value === 'restarting') return '重启中...'
  return '已停止'
})

const prodDotClass = computed(() => {
  if (prodStatus.value === 'running') return 'bg-emerald-500'
  if (prodStatus.value === 'publishing') return 'bg-amber-500 animate-pulse'
  return 'bg-ink-300'
})

const prodLabel = computed(() => {
  if (prodStatus.value === 'running') return '运行中'
  if (prodStatus.value === 'publishing') return '发布中...'
  return '已停止'
})

async function fetchConfig() {
  try {
    const r = await fetch(`${API}/api/config`)
    const d = await r.json()
    appBaseUrl.value = d.appExternalUrl || `http://${location.hostname}:5174`
    appProdBaseUrl.value = d.appProdExternalUrl || ''
  } catch {
    appBaseUrl.value = `http://${location.hostname}:5174`
    appProdBaseUrl.value = ''
  }
  // 获取 shell debug 域名
  try {
    const r = await fetch(`${API}/api/shell/config`)
    const d = await r.json()
    if (d.config?.debugHost) {
      const proto = location.protocol
      shellDebugBaseUrl.value = `${proto}//${d.config.debugHost}`
    }
  } catch {}
}

async function fetchPages() {
  try {
    const r = await fetch(`${API}/api/pages`)
    const d = await r.json()
    if (d.success) pages.value = d.data
  } catch {}
}

// ---- 页面访问密码（TASK-05）----
// 升级前依靠控制台登录保护的应用已锁住：这里列出它们，等用户设置访问密码或明确关闭保护
const accessConfig = ref({ internalTokenConfigured: true, lockedPages: [] })
const lockedPages = computed(() => accessConfig.value.lockedPages.map(l => pages.value.find(p => p.id === l.id)).filter(Boolean))
// 弹窗里只记应用 ID，状态每次从最新的页面记录里取：设置完密码后"已锁住"的说明才会变成"已设置访问密码"
const accessPageId = ref(null)
const accessPage = computed(() => pages.value.find(p => p.id === accessPageId.value) || null)

async function fetchAccessConfig() {
  try {
    const r = await fetch(`${API}/api/page-access/config`)
    const d = await r.json()
    accessConfig.value = d.success && d.data && !Array.isArray(d.data)
      ? { internalTokenConfigured: true, lockedPages: [], ...d.data }
      : { internalTokenConfigured: true, lockedPages: [] }
  } catch {}
}
function onAccessChanged() {
  // 密码变更后，受保护的路由清单由应用容器在几秒内同步；这里只刷新页面记录上的标记
  fetchPages()
  fetchAccessConfig()
}

async function fetchStatus() {
  try {
    const r = await fetch(`${API}/api/app/status`)
    const d = await r.json()
    if (d.success) appStatus.value = d.data.frontend.running ? 'running' : 'stopped'
  } catch {}
}

async function fetchProdStatus() {
  try {
    const r = await fetch(`${API}/api/app-prod/status`)
    const d = await r.json()
    if (d.success) {
      prodStatus.value = d.data.running ? 'running' : 'stopped'
    }
  } catch {}
}

async function doAction(action) {
  if (action === 'restart') appStatus.value = 'restarting'
  await fetch(`${API}/api/app/${action}`, { method: 'POST' })
  setTimeout(fetchStatus, 2000)
}

async function doProdAction(action) {
  await fetch(`${API}/api/app-prod/${action}`, { method: 'POST' })
  setTimeout(fetchProdStatus, 2000)
}

// ---- 发布（TASK-05：版本与发布）----
// "发布"要重新构建前端，通常一分钟左右。原来的做法是重启命令一返回就当作发布完成；现在结果来自发布记录
// （modules/publish.js 按生产容器的日志判定：发布成功 / 构建失败 / 启动失败 / 结果未确认），这里如实显示
const publish = usePublish()
const { busy: publishBusy, latest: publishLatest, lastFinished: publishLastFinished, error: publishError, starting: publishStarting } = publish
const dismissedPublishId = ref('')
publish.setActive(true)

const publishStageLabel = computed(() => (publishStarting.value ? '发起中...' : '构建中...'))

// 结束提示：本次使用期间刚结束的那一次一定显示；页面刷新后 15 分钟内结束的也显示（刷新会丢失"刚结束"这一事件）
const publishBanner = computed(() => {
  const r = publishLatest.value
  if (!r || !r.final || dismissedPublishId.value === r.id) return null
  const justFinished = publishLastFinished.value && publishLastFinished.value.id === r.id
  const age = r.finishedAt ? Date.now() - new Date(r.finishedAt).getTime() : Infinity
  if (!justFinished && !(age >= 0 && age < 15 * 60 * 1000)) return null
  const duration = typeof r.durationMs === 'number' ? `（用时 ${formatDuration(r.durationMs)}）` : ''
  const tone = r.status === 'success'
    ? { box: 'bg-emerald-50 border-emerald-200 text-emerald-800', icon: 'ph-fill ph-check-circle text-emerald-500', titleClass: '' }
    : { box: 'bg-red-50 border-red-200 text-red-700', icon: 'ph-fill ph-warning text-red-500', titleClass: '' }
  return {
    id: r.id,
    ...tone,
    title: r.status === 'success' ? `已发布到生产环境${duration}` : `${publishStatusLabel(r)}${duration}`,
    text: [r.reason, r.detail, r.dirtyLabel].filter(Boolean).join(' '),
    recheck: r.status === 'timeout' || r.status === 'unknown'
  }
})

async function publishToProd() {
  if (publishBusy.value) return
  if (!confirm('确认发布到生产环境？将重新构建前端并重启生产容器，通常一分钟左右。')) return
  await publish.start({ endpoint: '/api/app-prod/restart' })
  if (publishError.value) alert(publishError.value)
  fetchProdStatus()
}
async function recheckPublish() {
  await publish.recheck(publishLatest.value?.id)
  if (publishError.value) alert(publishError.value)
  fetchProdStatus()
}
// 一次发布结束：生产容器的运行状态和页面列表可能变了
publish.onFinished(() => { fetchProdStatus(); fetchPages() })

function openPage(p) {
  window.open(`${appBaseUrl.value}${p.route_path}`, '_blank')
}

function openProdPage(p) {
  if (!appProdBaseUrl.value) {
    alert('生产环境地址未配置 (APP_PROD_EXTERNAL_URL)')
    return
  }
  window.open(`${appProdBaseUrl.value}${p.route_path}`, '_blank')
}

function openShellDebug(p) {
  if (shellDebugBaseUrl.value) {
    window.open(`${shellDebugBaseUrl.value}${p.route_path}`, '_blank')
  } else {
    alert('Shell 调试域名未配置 (SHELL_DEBUG_HOST)')
  }
}

async function deletePage(id) {
  if (!confirm('确定删除？')) return
  await fetch(`${API}/api/pages/${id}`, { method: 'DELETE' })
  fetchPages()
}

function startCoCreate(page) {
  router.push({ path: '/cocreate', query: { pageId: page.id } })
}

// ---- 项目操作 ----
const projectFormVisible = ref(false)
const projectFormProject = ref(null)
const projectSaving = ref(false)
const projectFormRef = ref(null)
const addAppProject = ref(null)
// "新建项目并加入这个应用"：新建成功后把它加进去
let pendingAppForProject = null
const addAppCandidates = computed(() => pages.value.filter(p => !p.app_project_id))

function openProjectForm(project) {
  projectFormProject.value = project || null
  projectFormVisible.value = true
}
async function submitProject(payload) {
  projectSaving.value = true
  try {
    const created = projectFormProject.value ? await updateProject(projectFormProject.value.id, payload) : await createProject(payload)
    projectFormVisible.value = false
    if (!projectFormProject.value && pendingAppForProject && created) {
      await addApp(created.id, pendingAppForProject.id)
      pendingAppForProject = null
      fetchPages()
    }
  } catch (e) {
    projectFormRef.value?.showError?.(e.message || '保存失败')
  } finally {
    projectSaving.value = false
  }
}
async function deleteProject(project) {
  if (!confirm(`删除项目「${project.name}」？\n\n只会解除应用和对话的归属，不会删除任何应用、对话或代码。`)) return
  try {
    await deleteProjectApi(project.id)
    fetchPages()
  } catch (e) {
    alert(e.message || '删除失败')
  }
}
async function removeAppFromProject(project, app) {
  try {
    await removeApp(project.id, app.id)
    fetchPages()
  } catch (e) {
    alert(e.message || '操作失败')
  }
}
async function addAppToProject(page) {
  try {
    await addApp(addAppProject.value.id, page.id)
    fetchPages()
  } catch (e) {
    alert(e.message || '添加失败')
  }
}

// ---- 在项目下开始对话 / 查看项目的对话 ----
async function startConversation({ title, appProjectId, modelProfileId }) {
  const r = await fetch(`${API}/api/conversations`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, appProjectId, modelProfileId })
  })
  const d = await r.json()
  if (!d.success) throw new Error(d.error || '创建对话失败')
  return d.data
}
function openConversation(id) {
  localStorage.setItem('activeConvId', id)
  router.push('/chat')
  // 对话页如果已经挂载，用它监听的事件切换过去
  window.dispatchEvent(new CustomEvent('switch-conversation', { detail: { id } }))
}
async function newProjectConversation(project) {
  try {
    const conv = await startConversation({ title: '新对话', appProjectId: project.id })
    openConversation(conv.id)
  } catch (e) {
    alert(e.message || '创建对话失败')
  }
}
function viewProjectConversations(project) {
  router.push({ path: '/chat', query: { project: project.id } })
}

// ---- 让 AI 处理这个应用：发起一个普通的对话任务 ----
async function askAi(page, mode) {
  // 这两个入口会让 AI 改动应用代码（"移除"会让应用的页面不再要求登录）：点一下就发起任务太容易误操作，先确认
  const tip = mode === 'remove'
    ? `将由 AI 修改应用「${page.title}」的代码，移除页面里的登录：之后打开这个应用的页面会直接显示主内容，不再需要登录（需要挡住访客的话，可以在这里设置访问密码）。\n\n确定继续吗？`
    : `将由 AI 修改应用「${page.title}」的代码，把登录的账号校验从前端代码挪到后端。\n\n确定继续吗？`
  if (!window.confirm(tip)) return
  const targetApps = [{ id: page.id, title: page.title, route_path: page.route_path }]
  const content = mode === 'remove'
    ? `请移除应用「${page.title}」（路由 ${page.route_path}）页面里的登录遮罩和登录要求：打开页面直接显示主内容。页面里其他功能保持不变。完成后简要说明改了哪些文件。`
    : `请调整应用「${page.title}」（路由 ${page.route_path}）的登录功能：保留登录，但把写在前端代码里的固定账号密码改为后端校验（接口放在 app/server 下，登录状态用 HttpOnly Cookie 保存）。页面里其他功能保持不变。完成后简要说明改了哪些文件。`
  try {
    const conv = await startConversation({ title: `${mode === 'remove' ? '移除' : '调整'}登录 · ${page.title}`.slice(0, 30), appProjectId: page.app_project_id || undefined })
    const r = await fetch(`${API}/api/conversations/${conv.id}/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, targetApps })
    })
    const d = await r.json().catch(() => ({}))
    if (!r.ok || d.success === false) throw new Error(d.error || '任务没有被接收')
    openConversation(conv.id)
  } catch (e) {
    alert(e.message || '发起任务失败')
  }
}

// ---- 应用的操作（卡片、列表、项目卡片共用） ----
async function movePage(page, projectId) {
  try {
    const current = (projects.value || []).find(p => p.id === page.app_project_id)
    if (current && current.id !== projectId) await removeApp(current.id, page.id)
    if (projectId) await addApp(projectId, page.id)
    fetchPages()
  } catch (e) {
    alert(e.message || '移动失败')
  }
}
function onPageAction(action, page, payload) {
  switch (action) {
    case 'preview': previewPage(page); break
    case 'open': openPage(page); break
    case 'openProd': openProdPage(page); break
    case 'visual-edit': router.push({ path: '/visual-edit', query: { pageId: page.id } }); break
    case 'access-password': accessPageId.value = page.id; break
    case 'set-project': movePage(page, payload); break
    case 'create-project-with-app': pendingAppForProject = page; openProjectForm(null); break
    case 'ask-ai': askAi(page, payload); break
    case 'tasks': router.push({ path: '/tasks', query: page.app_project_id ? { projectId: page.app_project_id } : {} }); break
    case 'cocreate': startCoCreate(page); break
    case 'pwaSettings': openPwaSettings(page); break
    case 'shellDebug': openShellDebug(page); break
    case 'exportPage': handleExportPage(page); break
    case 'delete': deletePage(page.id); break
  }
}

// ---- Preview Drawer ----
const previewVisible = ref(false)
const previewUrl = ref('')
const previewTitle = ref('')
const previewRoute = ref('')
const iframeLoading = ref(false)
const iframeRef = ref(null)
const debugMode = ref(false)

function previewPage(p) {
  previewTitle.value = p.title
  previewRoute.value = p.route_path
  let url = `${appBaseUrl.value}${p.route_path}`
  if (debugMode.value) {
    const u = new URL(url)
    u.searchParams.set('debug', '1')
    url = u.toString()
  }
  previewUrl.value = url
  iframeLoading.value = true
  previewVisible.value = true
}

function closePreview() {
  previewVisible.value = false
  previewUrl.value = ''
}

function openPreviewInNewWindow() {
  if (previewUrl.value) {
    window.open(previewUrl.value, '_blank')
  }
}

function refreshPreview() {
  if (iframeRef.value) {
    iframeLoading.value = true
    iframeRef.value.src = previewUrl.value
  }
}

function toggleDebug() {
  debugMode.value = !debugMode.value
  if (!previewUrl.value) return
  const u = new URL(previewUrl.value)
  if (debugMode.value) {
    u.searchParams.set('debug', '1')
  } else {
    u.searchParams.delete('debug')
  }
  previewUrl.value = u.toString()
  if (iframeRef.value) {
    iframeLoading.value = true
    iframeRef.value.src = previewUrl.value
  }
}

// ---- Exported Containers ----
const exports = ref([])
const exportDomainCache = ref('')

async function fetchExports() {
  try {
    const [r, dr] = await Promise.all([
      fetch(`${API}/api/exports`),
      fetch(`${API}/api/settings/export-domain`)
    ])
    const d = await r.json()
    if (d.success) exports.value = d.data
    const dd = await dr.json()
    if (dd.success) exportDomainCache.value = dd.data.domain || ''
  } catch {}
}

// ---- Export Modal ----
const exportModalVisible = ref(false)
const exportModalPage = ref(null)

function handleExportPage(page) {
  exportModalPage.value = page
  exportModalVisible.value = true
}

async function doExport(config) {
  try {
    const r = await fetch(`${API}/api/pages/${exportModalPage.value.id}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config)
    })
    const d = await r.json()
    if (d.success) {
      exportModalVisible.value = false
      fetchExports()
    } else {
      alert(`导出失败: ${d.error}`)
    }
  } catch (e) {
    alert('导出请求失败')
  }
}

function openExport(exp) {
  if (exp.subdomain) {
    // 尝试通过子域名访问
    window.open(`https://${exp.subdomain}.${exportDomainCache.value}`, '_blank')
  } else {
    window.open(`http://${location.hostname}:${exp.port}`, '_blank')
  }
}

async function syncExportContainer(id, title) {
  if (!confirm(`确定将「${title}」与主系统最新代码同步？\n\n将调用 Claude Code 增量更新代码并重新构建容器。`)) return
  try {
    const r = await fetch(`${API}/api/exports/${id}/sync`, { method: 'POST' })
    const d = await r.json()
    if (d.success) {
      fetchExports()
    } else {
      alert(`同步失败: ${d.error}`)
    }
  } catch { alert('同步请求失败') }
}

async function stopExportContainer(id) {
  try {
    await fetch(`${API}/api/exports/${id}/stop`, { method: 'POST' })
    fetchExports()
  } catch {}
}

async function startExportContainer(id) {
  try {
    await fetch(`${API}/api/exports/${id}/start`, { method: 'POST' })
    fetchExports()
  } catch {}
}

async function retryExportContainer(id, title) {
  if (!confirm(`继续导出「${title}」？将复用已有代码重试。`)) return
  try {
    const r = await fetch(`${API}/api/exports/${id}/retry`, { method: 'POST' })
    const d = await r.json()
    if (d.success) {
      fetchExports()
    } else {
      alert(`继续导出失败: ${d.error}`)
    }
  } catch { alert('继续导出请求失败') }
}

async function deleteExportContainer(id, title) {
  if (!confirm(`确定删除「${title}」的导出容器？将同时删除镜像和构建文件。`)) return
  try {
    await fetch(`${API}/api/exports/${id}`, { method: 'DELETE' })
    fetchExports()
  } catch {}
}

// ---- PWA Settings ----
const pwaModalVisible = ref(false)
const pwaPage = ref(null)
const pwaSaving = ref(false)
const pwaForm = ref({ name: '', themeColor: '#667eea', iconPreview: '' })
const pwaIconFile = ref(null)

async function openPwaSettings(page) {
  pwaPage.value = page
  pwaForm.value = {
    name: page.pwa_name || page.title || '',
    themeColor: page.pwa_theme_color || '#667eea',
    iconPreview: page.pwa_icon ? `${appBaseUrl.value}${page.pwa_icon}` : ''
  }
  pwaIconFile.value = null
  pwaModalVisible.value = true
}

function handlePwaIconUpload(e) {
  const file = e.target.files?.[0]
  if (!file) return
  pwaIconFile.value = file
  pwaForm.value.iconPreview = URL.createObjectURL(file)
  e.target.value = ''
}

async function savePwaSettings() {
  if (!pwaPage.value) return
  pwaSaving.value = true
  try {
    // 上传图标
    if (pwaIconFile.value) {
      const form = new FormData()
      form.append('icon', pwaIconFile.value)
      const iconRes = await fetch(`${API}/api/pages/${pwaPage.value.id}/pwa-icon`, { method: 'POST', body: form })
      const iconData = await iconRes.json().catch(() => ({}))
      if (!iconRes.ok || !iconData.success) {
        // 上传没有成功（例如图片格式不支持、页面已不存在）：留在弹窗里并说明原因，不继续保存其余设置
        alert(`图标上传失败：${iconData.error || `HTTP ${iconRes.status}`}`)
        return
      }
      pwaIconFile.value = null
    }

    // 保存名称和主题色
    await fetch(`${API}/api/pages/${pwaPage.value.id}/pwa`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pwa_name: pwaForm.value.name,
        pwa_theme_color: pwaForm.value.themeColor
      })
    })

    pwaModalVisible.value = false
    fetchPages()
  } catch {
    alert('保存失败')
  } finally {
    pwaSaving.value = false
  }
}

async function removePwaIcon() {
  if (!pwaPage.value) return
  try {
    await fetch(`${API}/api/pages/${pwaPage.value.id}/pwa-icon`, { method: 'DELETE' })
    pwaForm.value.iconPreview = ''
    pwaIconFile.value = null
    fetchPages()
  } catch {
    alert('移除失败')
  }
}

onMounted(async () => {
  await fetchConfig()
  fetchPages(); fetchStatus(); fetchProdStatus(); fetchExports(); fetchProjects(); fetchAccessConfig()
  timer = setInterval(() => { fetchPages(); fetchStatus(); fetchProdStatus(); fetchExports(); fetchProjects() }, 10000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
  publish.setActive(false)
})
</script>

<style scoped>
/* Drawer slide-up animation */
.drawer-enter-active {
  transition: transform 0.35s cubic-bezier(0.16, 1, 0.3, 1);
}
.drawer-leave-active {
  transition: transform 0.25s cubic-bezier(0.4, 0, 1, 1);
}
.drawer-enter-from,
.drawer-leave-to {
  transform: translateY(100%);
}

/* Backdrop fade */
.drawer-backdrop-enter-active {
  transition: opacity 0.3s ease;
}
.drawer-backdrop-leave-active {
  transition: opacity 0.2s ease;
}
.drawer-backdrop-enter-from,
.drawer-backdrop-leave-to {
  opacity: 0;
}
</style>
