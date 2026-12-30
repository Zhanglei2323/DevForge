<template>
  <!-- 项目：左侧项目列表，右侧是全部项目的总览或某个项目的详情（参照设计稿 B2 的布局，只展示真实存在的数据） -->
  <div class="page" data-testid="projects-section">
    <!-- 项目与应用没有读到（网络异常、服务器异常、数据无法解析…）：如实说明并提供重试，不显示成“还没有应用”（TASK-11） -->
    <div v-if="loadError" class="page-x pt-4 shrink-0" data-testid="projects-load-error" role="alert">
      <div class="notice notice-err">
        <i class="ph ph-plug"></i>
        <div class="flex-1 min-w-0">
          <p class="font-medium text-fg">项目与应用没有读到</p>
          <p class="mt-0.5">{{ reasonOf(loadError) }}。这里显示的可能不是最新内容。</p>
        </div>
        <button type="button" class="btn btn-sm shrink-0" @click="retryWorkspace">重试</button>
      </div>
    </div>

    <!-- 发布结果：来自发布记录（构建成功 / 构建失败 / 启动失败 / 未确认），不是"重启命令已执行" -->
    <div v-if="publishBanner" class="page-x pt-4 shrink-0" data-testid="publish-banner">
      <div class="notice" :class="publishBanner.tone">
        <i :class="publishBanner.icon"></i>
        <div class="flex-1 min-w-0">
          <p class="font-medium text-fg">{{ publishBanner.title }}</p>
          <p v-if="publishBanner.text" class="text-fg-2 mt-0.5 break-words">{{ publishBanner.text }}</p>
        </div>
        <button v-if="publishBanner.recheck" @click="recheckPublish" class="btn btn-sm shrink-0">重新检查</button>
        <button @click="dismissedPublishId = publishBanner.id" class="icon-btn icon-btn-sm shrink-0 -mr-2" title="关闭提示"><i class="ph ph-x"></i></button>
      </div>
    </div>

    <!-- 删除应用的结果（TASK-11-FINAL）：移除登记 / 彻底删除之后说明做了什么、还留着什么 -->
    <div v-if="deleteNotice" class="page-x pt-4 shrink-0" data-testid="delete-app-banner">
      <div class="notice" :class="deleteNotice.tone">
        <i :class="deleteNotice.icon"></i>
        <div class="flex-1 min-w-0">
          <p class="font-medium text-fg">{{ deleteNotice.title }}</p>
          <p v-for="(line, i) in deleteNotice.lines" :key="i" class="text-fg-2 mt-0.5 break-words">{{ line }}</p>
        </div>
        <button type="button" @click="deleteNotice = null" class="icon-btn icon-btn-sm shrink-0 -mr-2" title="关闭提示"><i class="ph ph-x"></i></button>
      </div>
    </div>

    <!-- 升级后待处理的应用：原先靠控制台登录挡住访客，现在已锁住，等用户设置访问密码或明确关闭保护 -->
    <div v-if="lockedPages.length" class="page-x pt-4 shrink-0" data-testid="legacy-lock-banner">
      <div class="notice notice-warn">
        <i class="ph ph-lock-key"></i>
        <div class="flex-1 min-w-0">
          <p class="font-medium text-fg">{{ lockedPages.length }} 个应用升级前依靠控制台登录保护，目前已锁住</p>
          <p class="mt-0.5">现在打开应用不再需要控制台密码。请为这些应用设置独立的访问密码，或明确关闭保护（在应用的"更多操作"菜单里）。</p>
        </div>
        <div class="notice-actions flex flex-wrap gap-2 shrink-0">
          <button v-for="p in lockedPages" :key="p.id" @click="onPageAction('access-password', p)" class="btn btn-sm shrink-0">处理「{{ p.title }}」</button>
        </div>
      </div>
    </div>

    <div class="split pt-4">
      <!-- 窄屏（1100px 以下）：项目列表收成按需打开的抽屉，这里是它的遮罩 -->
      <div v-if="listOpen" class="project-backdrop fixed inset-0 z-40 bg-black/60" @click="listOpen = false"></div>

      <!-- 左栏：项目列表 -->
      <!-- 窄屏收起时移出焦点顺序（inert 用空串 / null 切换，兼容各个 Vue 版本对布尔属性的处理） -->
      <aside class="project-side w-[260px] shrink-0 flex flex-col border-r border-line bg-sidebar min-h-0" :class="{ 'is-open': listOpen }"
        :inert="isNarrow && !listOpen ? '' : null" :aria-hidden="isNarrow && !listOpen ? 'true' : null" aria-label="项目列表">
        <div class="flex items-center justify-between h-12 pl-4 pr-2 shrink-0">
          <div class="text-sm font-semibold text-fg">项目 <span class="ml-1 text-fg-3 font-normal tabular-nums">{{ projectsCount }}</span></div>
          <div class="flex items-center">
            <button type="button" @click="openProjectForm(null)" data-testid="new-project" class="icon-btn icon-btn-sm" title="新建项目"><i class="ph ph-plus"></i></button>
            <button type="button" class="project-close icon-btn icon-btn-sm" title="关闭项目列表" @click="listOpen = false"><i class="ph ph-x"></i></button>
          </div>
        </div>
        <div class="px-3 pb-2 shrink-0">
          <div class="search-box">
            <i class="ph ph-magnifying-glass"></i>
            <input v-model="projectQuery" type="text" placeholder="搜索项目" autocomplete="off" class="input input-sm" />
          </div>
        </div>
        <div class="flex-1 min-h-0 overflow-y-auto px-2 pb-3">
          <button type="button" class="side-item" :class="{ 'is-active': mainView === 'all' || mainView === 'project' && !currentProject }" @click="viewAll">
            <i class="ph ph-squares-four"></i>
            <span class="flex-1 truncate text-left">全部项目</span>
            <span class="text-xs text-fg-3 tabular-nums">{{ projectsCount }}</span>
          </button>
          <template v-for="pr in filteredProjects" :key="pr.id">
            <button type="button" class="side-item" :class="{ 'is-active': mainView === 'project' && currentProjectId === pr.id }" @click="selectProject(pr.id)"
              :title="pr.description || pr.name" data-testid="side-project">
              <i class="ph ph-stack"></i>
              <span class="flex-1 min-w-0 text-left">
                <span class="block truncate">{{ pr.name }}</span>
                <span class="block text-xs text-fg-3 truncate">{{ pagesState.loaded ? appsOf(pr.id).length : '…' }} 个应用 · {{ pr.conversation_count || 0 }} 个对话</span>
              </span>
              <span class="dot" :class="statusDotClass" :title="`DEV ${statusLabel}`"></span>
            </button>
          </template>
          <div v-if="!filteredProjects.length && projectQuery" class="px-3 py-3 text-xs text-fg-3">没有匹配"{{ projectQuery }}"的项目</div>

          <div class="side-sep"></div>
          <button type="button" class="side-item" :class="{ 'is-active': mainView === 'standalone' }" @click="viewStandalone" data-testid="side-standalone">
            <i class="ph ph-app-window"></i>
            <span class="flex-1 truncate text-left">未归属应用</span>
            <span class="text-xs text-fg-3 tabular-nums">{{ pagesCount }}</span>
          </button>
        </div>
      </aside>

      <!-- 右侧：总览 / 项目详情 -->
      <section class="flex-1 min-w-0 overflow-y-auto">
        <!-- 全部项目 -->
        <template v-if="mainView === 'all'">
          <div class="page-head project-head sticky top-0 z-10 !pb-4 !pt-6 bg-bg border-b border-line">
            <div class="head-main">
              <button type="button" class="side-toggle" data-testid="projects-list-toggle" @click="listOpen = true"><i class="ph ph-sidebar-simple"></i>项目列表</button>
              <h1 class="text-h1">项目</h1>
              <p class="page-sub">应用按项目归置；开发环境（DEV）与生产环境（PROD）各自独立。</p>
            </div>
            <div class="head-actions flex items-center gap-2">
              <button type="button" class="btn" @click="openProjectForm(null)"><i class="ph ph-plus"></i>新建项目</button>
              <button type="button" class="btn btn-primary" data-testid="collection-publish-button" :disabled="publishBusy" @click="publishToProd"
                title="构建并发布到生产环境（结果会如实显示：成功、构建失败、启动失败或未确认）">
                <i :class="publishBusy ? 'ph ph-circle-notch animate-spin' : 'ph ph-rocket-launch'"></i>
                <span>{{ publishBusy ? publishStageLabel : '发布到生产' }}</span>
              </button>
            </div>
          </div>

          <div class="page-x py-5 space-y-5 max-w-[1240px]">
            <!-- 第一遍还没读完：显示“读取中”；没有读到：显示原因（见上方提示）。都不显示成“还没有应用” -->
            <div v-if="!dataLoaded" class="panel" data-testid="projects-loading">
              <div class="empty py-16">
                <i :class="loadError ? 'ph ph-plug' : 'ph ph-circle-notch animate-spin'"></i>
                <p class="empty-title">{{ loadError ? '项目与应用没有读到' : '读取中…' }}</p>
                <p v-if="loadError">原因和重试见上方提示。</p>
              </div>
            </div>
            <div v-else-if="!projects.length && !standalonePages.length" class="panel">
              <div class="empty py-16">
                <i class="ph ph-stack"></i>
                <p class="empty-title">还没有应用</p>
                <p>前往开发对话，告诉 AI 你想要的应用；相关的应用可以归到一个项目里。</p>
                <button type="button" class="btn btn-primary mt-4" @click="startBlankConversation"><i class="ph ph-chat-teardrop-text"></i>开始对话</button>
              </div>
            </div>

            <!-- 每个项目一块：名称、应用数与对话数，下面是这个项目的应用 -->
            <div v-for="pr in projects" :key="pr.id" class="panel panel-rows" data-testid="project-card">
              <div class="panel-head project-card-head">
                <button type="button" class="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group" @click="selectProject(pr.id)" :title="`打开项目「${pr.name}」`">
                  <i class="ph ph-stack text-base text-accent shrink-0"></i>
                  <span class="panel-title group-hover:text-accent transition-colors truncate">{{ pr.name }}</span>
                </button>
                <span v-if="pr.description" class="text-xs text-fg-3 truncate min-w-0 max-w-[16rem] text-left" :title="pr.description">{{ pr.description }}</span>
                <div class="panel-head-side">
                  <span class="text-xs text-fg-3 whitespace-nowrap tabular-nums">应用 {{ pagesState.loaded ? appsOf(pr.id).length : '…' }} 个 · 对话 {{ pr.conversation_count || 0 }} 个</span>
                  <button type="button" class="btn btn-sm" @click="newProjectConversation(pr)" title="在这个项目下新建对话"><i class="ph ph-plus"></i>新对话</button>
                  <ProjectMenu :project="pr" @edit="openProjectForm(pr)" @delete="deleteProject(pr)" @add-app="addAppProject = pr" @conversations="viewProjectConversations(pr)" />
                </div>
              </div>
              <AppRow v-for="app in appsOf(pr.id)" :key="app.id" :page="app" :projects="projects" :dev-base-url="appBaseUrl" :prod-base-url="appProdBaseUrl"
                test-id="project-app" @action="onPageAction" />
              <!-- 应用还没有读到过：不显示成“这个项目下还没有应用”（TASK-11） -->
              <p v-if="!pagesState.loaded" class="px-4 py-4 text-[13px] text-fg-3">应用还没有读到，原因和重试见上方提示。</p>
              <p v-else-if="!appsOf(pr.id).length" class="px-4 py-4 text-[13px] text-fg-3">这个项目下还没有应用。<button type="button" class="text-accent hover:underline" @click="addAppProject = pr">添加已有的应用</button>，或者在对话里让 AI 创建新的。</p>
            </div>

            <!-- 未归属应用 -->
            <div v-if="standalonePages.length" class="panel panel-rows">
              <div class="panel-head">
                <h2 class="panel-title">未归属应用</h2>
                <span class="text-xs text-fg-3 tabular-nums">{{ standalonePages.length }} 个</span>
              </div>
              <AppRow v-for="p in standalonePages" :key="p.id" :page="p" :projects="projects" :dev-base-url="appBaseUrl" :prod-base-url="appProdBaseUrl"
                test-id="page-card" @action="onPageAction" />
            </div>
            <p v-else-if="projects.length" class="text-xs text-fg-3 px-1">所有应用都已归入项目。</p>

            <!-- 已导出容器 -->
            <div v-if="exports.length" class="panel panel-rows">
              <div class="panel-head">
                <h2 class="panel-title">已导出容器</h2>
                <button type="button" @click="fetchExports" class="icon-btn icon-btn-sm" title="刷新"><i class="ph ph-arrows-clockwise"></i></button>
              </div>
              <ExportRow v-for="exp in exports" :key="exp.id" :item="exp" :domain="exportDomainCache"
                @sync="syncExportContainer(exp.id, exp.page_title)" @open="openExport(exp)" @stop="stopExportContainer(exp.id)"
                @start="startExportContainer(exp.id)" @retry="retryExportContainer(exp.id, exp.page_title)" @remove="deleteExportContainer(exp.id, exp.page_title)" />
            </div>
          </div>
        </template>

        <!-- 未归属应用 -->
        <template v-else-if="mainView === 'standalone'">
          <div class="page-head project-head border-b border-line">
            <div class="head-main">
              <button type="button" class="side-toggle" data-testid="projects-list-toggle" @click="listOpen = true"><i class="ph ph-sidebar-simple"></i>项目列表</button>
              <h1 class="text-h1">未归属应用</h1>
              <p class="page-sub">这些应用还没有归入项目。在应用的"更多操作"里可以把它移到项目，或新建一个项目。</p>
            </div>
            <div class="head-actions flex items-center gap-2">
              <button type="button" class="btn" @click="openProjectForm(null)"><i class="ph ph-plus"></i>新建项目</button>
            </div>
          </div>
          <div class="page-x py-5 max-w-[1240px]">
            <div v-if="standalonePages.length" class="panel panel-rows">
              <AppRow v-for="p in standalonePages" :key="p.id" :page="p" :projects="projects" :dev-base-url="appBaseUrl" :prod-base-url="appProdBaseUrl"
                test-id="page-card" @action="onPageAction" />
            </div>
            <!-- 应用还没有读到过：显示“读取中”或原因，不显示成“没有未归属的应用”（TASK-11） -->
            <div v-else-if="!dataLoaded" class="panel" data-testid="standalone-loading">
              <div class="empty py-16">
                <i :class="loadError ? 'ph ph-plug' : 'ph ph-circle-notch animate-spin'"></i>
                <p class="empty-title">{{ loadError ? '应用没有读到' : '读取中…' }}</p>
                <p v-if="loadError">原因和重试见上方提示。</p>
              </div>
            </div>
            <div v-else class="panel"><div class="empty py-16"><i class="ph ph-app-window"></i><p class="empty-title">没有未归属的应用</p><p>所有应用都已经归入项目。</p></div></div>
          </div>
        </template>

        <!-- 某个项目的详情 -->
        <template v-else-if="currentProject">
          <div class="project-head page-x sticky top-0 z-10 pb-0 pt-6 bg-bg">
            <div class="flex flex-wrap items-start justify-between gap-4">
              <div class="head-main">
                <button type="button" class="side-toggle" data-testid="projects-list-toggle" @click="listOpen = true"><i class="ph ph-sidebar-simple"></i>项目列表</button>
                <div class="flex items-center gap-3 min-w-0">
                  <h1 class="text-h1 truncate" :title="currentProject.name">{{ currentProject.name }}</h1>
                  <span class="status" :class="appStatus === 'running' ? 'status-ok' : 'status-muted'"><span class="dot" :class="statusDotClass"></span>DEV {{ statusLabel }}</span>
                </div>
                <p class="page-sub">{{ currentProject.description || '项目把相关的应用和对话归到一起，不对应独立的容器或代码仓库。' }}</p>
                <div class="mt-3 flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-fg-3">
                  <span>{{ pagesState.loaded ? projectApps.length : '…' }} 个应用</span>
                  <span class="text-line-2">|</span>
                  <span>{{ currentProject.conversation_count || 0 }} 个对话</span>
                  <span class="text-line-2">|</span>
                  <span>PROD {{ prodLabel }}</span>
                </div>
              </div>
              <div class="head-actions flex items-center gap-2">
                <button type="button" class="btn" @click="router.push('/files')" title="浏览和编辑应用代码卷里的文件"><i class="ph ph-folder"></i>文件</button>
                <button type="button" class="btn" @click="viewProjectConversations(currentProject)"><i class="ph ph-chats-circle"></i>AI 对话</button>
                <button type="button" class="btn btn-primary" data-testid="collection-publish-button" :disabled="publishBusy" @click="publishToProd"
                  title="把全部应用构建并发布到生产环境（发布是整体的，不是只发布这个项目）">
                  <i :class="publishBusy ? 'ph ph-circle-notch animate-spin' : 'ph ph-rocket-launch'"></i>
                  <span>{{ publishBusy ? publishStageLabel : '发布到生产' }}</span>
                </button>
                <ProjectMenu :project="currentProject" @edit="openProjectForm(currentProject)" @delete="deleteProject(currentProject)" @add-app="addAppProject = currentProject" @new-conversation="newProjectConversation(currentProject)" />
              </div>
            </div>
            <div class="tabs page-x-tabs">
              <button type="button" class="tab" :class="{ 'tab-active': activeTab === 'apps' }" @click="activeTab = 'apps'">应用<span class="ml-1.5 text-fg-3">{{ pagesState.loaded ? projectApps.length : '…' }}</span></button>
              <button type="button" class="tab" :class="{ 'tab-active': activeTab === 'conversations' }" @click="activeTab = 'conversations'">关联对话<span v-if="convsTotal" class="ml-1.5 text-fg-3">{{ convsTotal }}</span></button>
              <button type="button" class="tab" :class="{ 'tab-active': activeTab === 'versions' }" @click="activeTab = 'versions'">版本</button>
            </div>
          </div>

          <div class="page-x py-5 max-w-[1240px]">
            <!-- 应用 -->
            <template v-if="activeTab === 'apps'">
              <!-- 应用还没有读到过：不显示成“这个项目下还没有应用”（TASK-11） -->
              <div v-if="!pagesState.loaded" class="panel" data-testid="project-apps-loading">
                <div class="empty py-16">
                  <i :class="pagesState.error ? 'ph ph-plug' : 'ph ph-circle-notch animate-spin'"></i>
                  <p class="empty-title">{{ pagesState.error ? '应用没有读到' : '读取中…' }}</p>
                  <p v-if="pagesState.error">{{ reasonOf(pagesState.error) }}</p>
                  <button v-if="pagesState.error" type="button" class="btn mt-4" @click="retryWorkspace">重试</button>
                </div>
              </div>
              <div v-else-if="projectApps.length" class="panel panel-rows">
                <AppRow v-for="app in projectApps" :key="app.id" :page="app" :projects="projects" :dev-base-url="appBaseUrl" :prod-base-url="appProdBaseUrl"
                  test-id="project-app" @action="onPageAction" />
              </div>
              <div v-else class="panel">
                <div class="empty py-16">
                  <i class="ph ph-app-window"></i>
                  <p class="empty-title">这个项目下还没有应用</p>
                  <p>把已有的应用加进来，或者在对话里让 AI 创建新的。</p>
                  <div class="flex gap-2 mt-4">
                    <button type="button" class="btn" @click="addAppProject = currentProject"><i class="ph ph-plus"></i>添加应用</button>
                    <button type="button" class="btn" @click="newProjectConversation(currentProject)"><i class="ph ph-plus"></i>新对话</button>
                  </div>
                </div>
              </div>
            </template>

            <!-- 关联对话 -->
            <div v-else-if="activeTab === 'conversations'" class="panel panel-rows">
              <div v-if="convsLoading" class="px-4 py-8 text-center text-[13px] text-fg-3">读取中…</div>
              <template v-else-if="projectConvs.length">
                <!-- 已有列表、但这次没有刷新：保留原有内容并说明（TASK-11） -->
                <p v-if="convsError" class="px-4 py-2 text-xs text-warn border-b border-line-0" data-testid="project-convs-stale">
                  对话列表没有刷新：{{ convsError.label }}。<button type="button" class="text-accent hover:underline" @click="fetchProjectConversations">重试</button>
                </p>
                <button v-for="c in projectConvs" :key="c.id" type="button" class="conv-row" @click="openConversation(c.id)">
                  <span class="dot shrink-0" :class="convDot(c)" :title="convState(c)"></span>
                  <span class="flex-1 min-w-0 text-left">
                    <span class="block truncate text-[13px] font-medium text-fg">{{ c.title }}</span>
                    <span class="block text-xs text-fg-3 mt-0.5">{{ convState(c) ? convState(c) + ' · ' : '' }}{{ fmtTime(c.updated_at) }}</span>
                  </span>
                  <i class="ph ph-caret-right text-fg-3"></i>
                </button>
                <div class="px-4 py-3 border-t border-line-0">
                  <button type="button" class="btn btn-sm" @click="viewProjectConversations(currentProject)"><i class="ph ph-chats-circle"></i>在开发对话里查看全部</button>
                </div>
              </template>
              <!-- 没有读到对话列表：说明原因并可重试，不显示成“这个项目下还没有对话”（TASK-11） -->
              <div v-else-if="convsError" class="empty" data-testid="project-convs-error">
                <i class="ph ph-plug"></i>
                <p class="empty-title">对话没有读到</p>
                <p>{{ reasonOf(convsError) }}</p>
                <button type="button" class="btn mt-4" @click="fetchProjectConversations">重试</button>
              </div>
              <div v-else class="empty">
                <i class="ph ph-chat-teardrop-text"></i>
                <p class="empty-title">这个项目下还没有对话</p>
                <p>在项目下新建一个对话，或把已有的对话移到这个项目。</p>
                <button type="button" class="btn btn-primary mt-4" @click="newProjectConversation(currentProject)"><i class="ph ph-plus"></i>新对话</button>
              </div>
            </div>

            <!-- 版本：当前 DEV / PROD 的版本，以及版本管理入口 -->
            <div v-else class="space-y-3">
              <div class="grid grid-cols-1 xl:grid-cols-2 gap-3">
                <div class="version-card">
                  <div class="flex items-center gap-2 mb-3"><span class="env-tag env-tag-dev">DEV</span><span class="text-xs text-fg-3">开发环境直接运行工作区代码</span></div>
                  <template v-if="versions.dev">
                    <code class="mono text-accent">{{ versions.dev.shortCommit }}</code>
                    <p class="text-[13px] text-fg mt-2 break-words">{{ versions.dev.message }}</p>
                    <p class="text-xs mt-1.5" :class="versions.dev.dirtyCount > 0 ? 'text-warn' : 'text-fg-3'">{{ versions.dev.dirtyCount > 0 ? `工作区有 ${versions.dev.dirtyCount} 处未提交的改动` : '工作区没有未提交的改动' }}</p>
                  </template>
                  <p v-else class="text-[13px] text-fg-3">{{ versionsLoading ? '读取中…' : versionsError ? '版本信息没有读到' : '还没有可用的版本' }}</p>
                </div>
                <div class="version-card">
                  <div class="flex items-center gap-2 mb-3"><span class="env-tag env-tag-prod">PROD</span><span class="text-xs text-fg-3">生产环境运行最近一次发布的版本</span></div>
                  <template v-if="versions.prod && versions.prod.reliable">
                    <code class="mono text-accent">{{ versions.prod.shortCommit }}</code>
                    <p class="text-[13px] text-fg mt-2 break-words">{{ versions.prod.message }}</p>
                    <p v-if="versions.prod.publishedAt" class="text-xs text-fg-3 mt-1.5">发布于 {{ fmtTime(versions.prod.publishedAt) }}</p>
                  </template>
                  <p v-else class="text-[13px] text-fg-3">{{ versionsLoading ? '读取中…' : versionsError ? '版本信息没有读到' : '还没有发布到生产环境' }}</p>
                </div>
              </div>
              <!-- 版本信息没有读到：说明原因并可重试，不显示成“还没有版本”（TASK-11） -->
              <p v-if="versionsError && !versionsLoading" class="text-xs text-warn" data-testid="project-versions-error">
                {{ reasonOf(versionsError) }}
                <button type="button" class="ml-2 text-accent hover:underline" @click="fetchVersions">重试</button>
              </p>
              <p class="text-xs text-fg-3"><i class="ph ph-info mr-1"></i>所有应用共用同一个代码仓库，版本与回退是整体的。提交历史、整体回退和发布记录在"发布与版本"里。</p>
              <button type="button" class="btn" @click="router.push('/release')"><i class="ph ph-git-branch"></i>打开发布与版本</button>
            </div>
          </div>
        </template>

        <!-- 当前项目已被删除等情况：回到总览 -->
        <div v-else class="empty py-24"><i class="ph ph-stack"></i><p class="empty-title">项目不存在</p><p><button type="button" class="text-accent hover:underline" @click="viewAll">查看全部项目</button></p></div>
      </section>
    </div>

    <!-- 预览抽屉：按需打开的浮层，不是常驻的实时预览（DEV / PROD 平时在独立的浏览器页面里访问） -->
    <Teleport to="body">
      <Transition name="fade">
        <div v-if="previewVisible" class="modal-backdrop" @click="closePreview"></div>
      </Transition>
      <Transition name="drawer">
        <div v-if="previewVisible" class="fixed inset-x-0 bottom-0 z-[101] flex flex-col bg-panel border-t border-line" style="height: 85vh; max-height: 85vh;">
          <div class="flex items-center justify-between h-12 px-4 border-b border-line shrink-0">
            <div class="flex items-center gap-3 min-w-0">
              <h3 class="text-sm font-semibold text-fg truncate">{{ previewTitle }}</h3>
              <code class="mono text-fg-3 truncate">{{ previewRoute }}</code>
              <span class="chip">DEV</span>
            </div>
            <div class="flex items-center gap-0.5 shrink-0 ml-3">
              <button type="button" @click="toggleDebug" class="icon-btn icon-btn-sm" :class="{ 'icon-btn-active': debugMode }" title="调试模式（显示应用的调试面板）"><i class="ph ph-bug"></i></button>
              <button type="button" @click="openPreviewInNewWindow" class="icon-btn icon-btn-sm" title="新窗口打开"><i class="ph ph-arrow-square-out"></i></button>
              <button type="button" @click="refreshPreview" class="icon-btn icon-btn-sm" title="刷新"><i class="ph ph-arrows-clockwise"></i></button>
              <span class="v-divider mx-1" style="height: 18px"></span>
              <button type="button" @click="closePreview" class="icon-btn icon-btn-sm" title="关闭"><i class="ph ph-x"></i></button>
            </div>
          </div>
          <div class="flex-1 min-h-0 relative bg-sunken">
            <div v-if="iframeLoading" class="absolute inset-0 flex items-center justify-center text-fg-3 text-sm"><i class="ph ph-circle-notch animate-spin mr-2 text-base"></i>加载中…</div>
            <!-- 应用的页面在自己的来源里运行：不允许它跳转控制台、打开弹窗之外的浏览器能力 -->
            <iframe
              v-if="previewUrl"
              ref="iframeRef"
              :src="previewUrl"
              class="w-full h-full border-0"
              :title="`应用预览：${previewTitle}`"
              data-testid="preview-iframe"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
              @load="iframeLoading = false"
            ></iframe>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- PWA 设置 -->
    <Teleport to="body">
      <Transition name="fade">
        <div v-if="pwaModalVisible" class="modal-backdrop" @click="pwaModalVisible = false"></div>
      </Transition>
      <div v-if="pwaModalVisible" class="fixed inset-0 z-[101] flex items-center justify-center p-4 pointer-events-none">
        <div class="modal w-full max-w-md pointer-events-auto animate-fade-in-up">
          <div class="modal-head">
            <div class="flex items-center gap-2.5 min-w-0">
              <i class="ph ph-device-mobile text-lg text-accent shrink-0"></i>
              <h3 class="modal-title">PWA 设置</h3>
              <code class="mono text-fg-3 truncate">{{ pwaPage?.route_path }}</code>
            </div>
            <button type="button" @click="pwaModalVisible = false" class="icon-btn icon-btn-sm" title="关闭"><i class="ph ph-x"></i></button>
          </div>
          <div class="modal-body space-y-5">
            <div>
              <label class="label mb-2">应用图标</label>
              <div class="flex items-center gap-4">
                <div class="w-16 h-16 rounded-md bg-sunken border border-line flex items-center justify-center overflow-hidden shrink-0">
                  <img v-if="pwaForm.iconPreview" :src="pwaForm.iconPreview" class="w-full h-full object-cover" alt="" />
                  <i v-else class="ph ph-image text-2xl text-fg-3"></i>
                </div>
                <div class="flex flex-col gap-2">
                  <label class="btn cursor-pointer">
                    <i class="ph ph-upload-simple"></i><span>上传图标</span>
                    <input type="file" accept="image/*" class="hidden" @change="handlePwaIconUpload" />
                  </label>
                  <p class="text-xs text-fg-3">建议 512×512 正方形 PNG。不设置时使用 DevForge 的默认图标。</p>
                </div>
              </div>
            </div>
            <div>
              <label class="label mb-2">应用名称</label>
              <input v-model="pwaForm.name" type="text" placeholder="安装后显示的名称" class="input" />
            </div>
            <div>
              <label class="label mb-2">主题色</label>
              <div class="flex items-center gap-3">
                <input v-model="pwaForm.themeColor" type="color" class="w-9 h-9 rounded-md border border-line bg-sunken cursor-pointer p-1 shrink-0" title="选择颜色" />
                <input v-model="pwaForm.themeColor" type="text" placeholder="#101213" class="input font-mono" />
              </div>
            </div>
          </div>
          <div class="modal-foot">
            <button v-if="pwaForm.iconPreview" type="button" @click="removePwaIcon" class="btn btn-danger mr-auto">移除图标</button>
            <button type="button" class="btn btn-ghost" @click="pwaModalVisible = false">取消</button>
            <button type="button" @click="savePwaSettings" :disabled="pwaSaving" class="btn btn-primary min-w-[96px]">{{ pwaSaving ? '保存中…' : '保存设置' }}</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 访问密码（DEV / PROD 独立访问） -->
    <PageAccessModal :visible="!!accessPageId" :page="accessPage" @close="accessPageId = null" @changed="onAccessChanged" @ask-ai="askAi" />
    <AppDeleteModal :visible="!!deleteTarget" :page="deleteTarget" @close="deleteTarget = null" @done="onDeleteDone" />

    <!-- 新建 / 编辑项目 -->
    <ProjectFormModal ref="projectFormRef" :visible="projectFormVisible" :project="projectFormProject" :saving="projectSaving"
      @close="projectFormVisible = false" @submit="submitProject" />

    <!-- 把已有的应用加入项目 -->
    <Teleport to="body">
      <Transition name="fade">
        <div v-if="addAppProject" class="modal-backdrop" @click="addAppProject = null"></div>
      </Transition>
      <div v-if="addAppProject" class="fixed inset-0 z-[120] flex items-center justify-center p-4 pointer-events-none">
        <div class="modal w-full max-w-md pointer-events-auto animate-fade-in-up" data-testid="add-app-modal">
          <div class="modal-head">
            <h3 class="modal-title">添加应用到「{{ addAppProject.name }}」</h3>
            <button type="button" @click="addAppProject = null" class="icon-btn icon-btn-sm" title="关闭"><i class="ph ph-x"></i></button>
          </div>
          <div class="modal-body">
            <div v-if="addAppCandidates.length" class="border border-line rounded-md overflow-hidden max-h-72 overflow-y-auto">
              <div v-for="p in addAppCandidates" :key="p.id" class="flex items-center gap-3 px-3.5 py-2.5 border-b border-line-0 last:border-b-0">
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium text-fg truncate">{{ p.title }}</div>
                  <code class="mono text-fg-3">{{ p.route_path }}</code>
                </div>
                <button type="button" @click="addAppToProject(p)" class="btn btn-sm btn-accent" data-testid="add-app-button">加入</button>
              </div>
            </div>
            <p v-else class="text-[13px] text-fg-3 py-6 text-center leading-6">没有可以添加的应用：已有应用都已经在项目里了。<br />可以先在对话里让 AI 创建新的。</p>
          </div>
        </div>
      </div>
    </Teleport>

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
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import AppRow from '../components/AppRow.vue'
import ExportRow from '../components/ExportRow.vue'
import ExportModal from '../components/ExportModal.vue'
import ProjectFormModal from '../components/ProjectFormModal.vue'
import ProjectMenu from '../components/ProjectMenu.vue'
import PageAccessModal from '../components/PageAccessModal.vue'
import AppDeleteModal from '../components/AppDeleteModal.vue'
import { useProjects } from '../composables/useProjects'
import { usePublish, publishStatusLabel, formatDuration } from '../composables/usePublish'
import { useWorkspace, setCurrentProject, setContextTitle } from '../composables/useWorkspace'
import { request, reasonOf } from '../utils/api'
import { stamp } from '../utils/datetime'

const router = useRouter()
const API = ''
const {
  projects, pages, appStatus, prodStatus, appBaseUrl, appProdBaseUrl, envUrl,
  currentProjectId, currentProject, standalonePages, appsOf, refresh, fetchPages,
  projectsState, pagesState, retryWorkspace
} = useWorkspace()

// ---- 读取情况（TASK-11）：项目或应用没有读到时如实说明，不显示成“还没有应用” ----
const loadError = computed(() => projectsState.value.error || pagesState.value.error || null)
const dataLoaded = computed(() => projectsState.value.loaded && pagesState.value.loaded)
// 左栏里的数量：对应的数据还没有读到过时显示“…”（不显示成 0）
const projectsCount = computed(() => (projectsState.value.loaded ? String(projects.value.length) : '…'))
const pagesCount = computed(() => (dataLoaded.value ? String(standalonePages.value.length) : '…'))

// ---- 左栏与当前视图：全部项目 / 某个项目 / 未归属应用 ----
const projectQuery = ref('')
// '' 表示跟随顶栏的"当前项目"；也可以直接看未归属应用
const localView = ref('')
const filteredProjects = computed(() => {
  const q = projectQuery.value.trim().toLowerCase()
  return q ? projects.value.filter(p => (p.name || '').toLowerCase().includes(q) || (p.description || '').toLowerCase().includes(q)) : projects.value
})
const mainView = computed(() => {
  if (localView.value) return localView.value
  return currentProject.value ? 'project' : 'all'
})
const projectApps = computed(() => (currentProject.value ? appsOf(currentProject.value.id) : []))
const activeTab = ref('apps')

// 选中一项后把窄屏的项目列表抽屉收起，主区域占满
function selectProject(id) { localView.value = ''; activeTab.value = 'apps'; setCurrentProject(id); listOpen.value = false }
function viewAll() { localView.value = '' ; setCurrentProject(''); listOpen.value = false }
function viewStandalone() { localView.value = 'standalone'; setCurrentProject(''); listOpen.value = false }

// ---- 窄屏（1100px 以下）：左栏和主区域并排放不下，项目列表收成按需打开的抽屉 ----
const narrowQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 1099px)') : null
const isNarrow = ref(!!(narrowQuery && narrowQuery.matches))
const listOpen = ref(false)
const onNarrowChange = (e) => { isNarrow.value = e.matches; if (!e.matches) listOpen.value = false }
// 在顶栏切换了项目：回到应用标签页，并从"未归属应用"回到这个项目
watch(currentProjectId, (id) => {
  activeTab.value = 'apps'
  if (id) localView.value = ''
})
// 顶栏"/"后面显示当前在看的项目
watch(mainView, (view) => { setContextTitle(view === 'standalone' ? '未归属应用' : '') }, { immediate: true })

const statusDotClass = computed(() => (appStatus.value === 'running' ? 'bg-ok' : appStatus.value === 'restarting' ? 'bg-warn animate-pulse' : 'bg-line-2'))
const statusLabel = computed(() => (appStatus.value === 'running' ? '运行中' : appStatus.value === 'restarting' ? '重启中' : '已停止'))
const prodLabel = computed(() => (prodStatus.value === 'running' ? '运行中' : prodStatus.value === 'publishing' ? '发布中' : '已停止'))

// ---- 页面访问密码：升级前依靠控制台登录保护的应用已锁住，这里列出它们，等用户设置访问密码或明确关闭保护 ----
const accessConfig = ref({ internalTokenConfigured: true, lockedPages: [] })
const lockedPages = computed(() => accessConfig.value.lockedPages.map(l => pages.value.find(p => p.id === l.id)).filter(Boolean))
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

// ---- 发布：结果来自发布记录，如实显示 ----
const publish = usePublish()
const { busy: publishBusy, latest: publishLatest, lastFinished: publishLastFinished, error: publishError, starting: publishStarting } = publish
const dismissedPublishId = ref('')
publish.setActive(true)
const publishStageLabel = computed(() => (publishStarting.value ? '发起中…' : '构建中…'))

// 结束提示：本次使用期间刚结束的那一次一定显示；页面刷新后 15 分钟内结束的也显示
const publishBanner = computed(() => {
  const r = publishLatest.value
  if (!r || !r.final || dismissedPublishId.value === r.id) return null
  const justFinished = publishLastFinished.value && publishLastFinished.value.id === r.id
  const age = r.finishedAt ? Date.now() - new Date(r.finishedAt).getTime() : Infinity
  if (!justFinished && !(age >= 0 && age < 15 * 60 * 1000)) return null
  const duration = typeof r.durationMs === 'number' ? `（用时 ${formatDuration(r.durationMs)}）` : ''
  return {
    id: r.id,
    tone: r.status === 'success' ? 'notice-ok' : 'notice-err',
    icon: r.status === 'success' ? 'ph ph-check-circle' : 'ph ph-warning',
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
  refresh()
}
async function recheckPublish() {
  await publish.recheck(publishLatest.value?.id)
  if (publishError.value) alert(publishError.value)
  refresh()
}
// 一次发布结束：生产容器的运行状态和页面列表可能变了
publish.onFinished(() => { refresh() })

function openPage(p) {
  window.open(envUrl('dev', appBaseUrl.value, p.route_path), '_blank')
}
function openProdPage(p) {
  if (!appProdBaseUrl.value) {
    alert('生产环境地址未配置 (APP_PROD_EXTERNAL_URL)')
    return
  }
  window.open(envUrl('prod', appProdBaseUrl.value, p.route_path), '_blank')
}

// 删除应用（TASK-11-FINAL）：在对话框里选“仅移除控制台登记”还是“彻底删除”。
// 原来这里是一个确认框，文字说“应用代码会从代码卷里删除”，实际只删了控制台里的登记记录，代码和线上接口都还在。
const deleteTarget = ref(null)
const deleteNotice = ref(null)
function openDelete(page) { deleteNotice.value = null; deleteTarget.value = page }

// 两种方式都不会动历史对话。删除之后刷新项目与应用列表：应用从列表里消失；按项目筛选的条件如果指向了已经不存在的项目，会自动回到“全部项目”
async function onDeleteDone({ mode, page, result, plan }) {
  deleteTarget.value = null
  await refresh()
  if (mode === 'unregister') {
    deleteNotice.value = { tone: 'notice-ok', icon: 'ph ph-check-circle', title: `已移除「${page.title}」的登记`, lines: ['代码、页面和接口都还在，照常可以访问；历史对话保留。'] }
    return
  }
  const lines = []
  const files = result.removed.frontend + result.removed.backend
  const data = (result.removed.data || []).length
  lines.push(`删除了 ${files} 个文件${result.removed.icon ? '和它的图标' : ''}${data ? `和 ${data} 个业务数据文件` : ''}${result.removed.backend ? `，下线了 ${plan.will.apis.length} 个接口` : ''}，已提交到代码仓库（${result.commit}）。之后可以在“发布与版本”里回退到之前的版本。`)
  if (result.keptData && result.keptData.length) lines.push(`业务数据文件没有删除（${result.keptData.join('、')}），原样留在原来的位置；不需要的话请手动处理。`)
  if (plan.keep.uncertain.length) lines.push(`有 ${plan.keep.uncertain.length} 项内容没有自动删除（拿不准归属或可能被别处使用），需要的话请手动处理。`)
  let tone = 'notice-ok', icon = 'ph ph-check-circle'
  if (result.publish === 'failed') { tone = 'notice-warn'; icon = 'ph ph-warning-circle'; lines.push(`生产环境没有重新发布成功：${result.publishNote || '原因未知'}。线上暂时还是旧版本，请到“发布与版本”里手动发布。`) }
  else if (result.publish === 'started') lines.push('正在重新发布生产环境，结果见“发布与版本”。')
  else lines.push('生产环境没有在运行，下次发布之后线上不再提供这个应用。')
  if (result.extraInCommit && result.extraInCommit.length) { tone = 'notice-warn'; icon = 'ph ph-warning-circle'; lines.push(`这次提交里还带上了 ${result.extraInCommit.length} 个不是本次删除产生的改动（${result.extraInCommit.slice(0, 3).join('、')}${result.extraInCommit.length > 3 ? ' 等' : ''}）。`) }
  deleteNotice.value = { tone, icon, title: `已彻底删除「${page.title}」`, lines }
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
const { createProject, updateProject, deleteProject: deleteProjectApi, addApp, removeApp } = useProjects()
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
    }
    refresh()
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
    refresh()
  } catch (e) {
    alert(e.message || '删除失败')
  }
}
async function addAppToProject(page) {
  try {
    await addApp(addAppProject.value.id, page.id)
    addAppProject.value = null
    refresh()
  } catch (e) {
    alert(e.message || '添加失败')
  }
}
function onNewProjectEvent() { openProjectForm(null) }

// ---- 对话：在项目下新建 / 查看项目的对话 ----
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
async function startBlankConversation() {
  try {
    // 项目以“项目列表里确实存在的当前项目”为准，浏览器里记住的旧项目 ID 不带进请求
    const conv = await startConversation({ title: '新对话', appProjectId: currentProject.value ? currentProjectId.value : undefined })
    openConversation(conv.id)
  } catch (e) {
    alert(e.message || '创建对话失败')
  }
}
function viewProjectConversations(project) {
  router.push({ path: '/chat', query: { project: project.id } })
}

// 项目详情里的"关联对话"
const projectConvs = ref([])
const convsTotal = ref(0)
const convsLoading = ref(false)
// 最近一次没有读到的原因（见 utils/api.js）：界面上说明原因并可重试，不显示成“这个项目下还没有对话”（TASK-11）
const convsError = ref(null)
// 现有列表属于哪个项目：换了项目之后读不到时，旧项目的列表不能留着
const convsFor = ref('')
let convsSeq = 0
async function fetchProjectConversations() {
  const id = currentProject.value?.id
  if (!id) return
  const seq = ++convsSeq
  convsLoading.value = true
  const params = new URLSearchParams({ projectId: id, limit: '20', offset: '0', archived: '0' })
  const res = await request(`/api/conversations/list?${params}`)
  if (seq !== convsSeq) return
  convsLoading.value = false
  if (!res.ok) {
    // 还没有这个项目的列表可以保留：清掉别的项目的旧内容
    if (convsFor.value !== id) { projectConvs.value = []; convsTotal.value = 0 }
    convsError.value = res
    return
  }
  convsError.value = null
  convsFor.value = id
  const rows = Array.isArray(res.data) ? res.data : []
  projectConvs.value = rows
  convsTotal.value = typeof res.raw.total === 'number' ? res.raw.total : rows.length
}
const convState = (c) => (c.running === 'running' ? '执行中' : c.running === 'queued' ? '排队中' : c.running === 'finishing' ? '正在收尾' : '')
const convDot = (c) => (c.running ? 'bg-warn animate-pulse' : 'bg-line-2')
function fmtTime(s) {
  if (!s) return ''
  const d = new Date(s)
  if (isNaN(d.getTime())) return String(s)
  return stamp(d)
}

// 项目详情里的"版本"
const versions = ref({ dev: null, prod: null })
const versionsLoading = ref(false)
// 最近一次没有读到的原因（见 utils/api.js）：界面上说明原因并可重试，不显示成“还没有版本”（TASK-11）
const versionsError = ref(null)
async function fetchVersions() {
  versionsLoading.value = true
  const res = await request('/api/git/versions')
  versionsLoading.value = false
  if (!res.ok) { versionsError.value = res; return }
  versionsError.value = null
  if (res.data) versions.value = { dev: res.data.dev || null, prod: res.data.prod || null }
}
watch([activeTab, currentProjectId], ([tab]) => {
  if (tab === 'conversations') fetchProjectConversations()
  if (tab === 'versions') fetchVersions()
})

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

// ---- 应用的操作（应用行、菜单共用） ----
async function movePage(page, projectId) {
  try {
    const current = (projects.value || []).find(p => p.id === page.app_project_id)
    if (current && current.id !== projectId) await removeApp(current.id, page.id)
    if (projectId) await addApp(projectId, page.id)
    refresh()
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
    case 'delete': openDelete(page); break
  }
}
// 顶栏"新建项目"的入口
const onNewProject = () => openProjectForm(null)

// ---- 预览抽屉 ----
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
  if (debugMode.value) url = withDebug(url, true)
  previewUrl.value = url
  iframeLoading.value = true
  previewVisible.value = true
}
function withDebug(url, on) {
  const u = new URL(url)
  if (on) u.searchParams.set('debug', '1')
  else u.searchParams.delete('debug')
  return u.toString()
}
function closePreview() {
  previewVisible.value = false
  previewUrl.value = ''
}
function openPreviewInNewWindow() {
  if (previewUrl.value) window.open(previewUrl.value, '_blank')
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
  previewUrl.value = withDebug(previewUrl.value, debugMode.value)
  refreshPreview()
}

// ---- 已导出容器 ----
const exports = ref([])
const exportDomainCache = ref('')
let exportTimer = null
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
const shellDebugBaseUrl = ref('')

// ---- 导出弹窗 ----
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
  if (exp.subdomain) window.open(`https://${exp.subdomain}.${exportDomainCache.value}`, '_blank')
  else window.open(`http://${location.hostname}:${exp.port}`, '_blank')
}
function openShellDebug(page) {
  if (shellDebugBaseUrl.value) window.open(`${shellDebugBaseUrl.value}${page.route_path}`, '_blank')
  else alert('Shell 调试域名未配置 (SHELL_DEBUG_HOST)')
}
async function syncExportContainer(id, title) {
  if (!confirm(`确定将「${title}」与主系统最新代码同步？\n\n将调用 Claude Code 增量更新代码并重新构建容器。`)) return
  try {
    const r = await fetch(`${API}/api/exports/${id}/sync`, { method: 'POST' })
    const d = await r.json()
    if (d.success) fetchExports()
    else alert(`同步失败: ${d.error}`)
  } catch { alert('同步请求失败') }
}
async function stopExportContainer(id) {
  try { await fetch(`${API}/api/exports/${id}/stop`, { method: 'POST' }); fetchExports() } catch {}
}
async function startExportContainer(id) {
  try { await fetch(`${API}/api/exports/${id}/start`, { method: 'POST' }); fetchExports() } catch {}
}
async function retryExportContainer(id, title) {
  if (!confirm(`继续导出「${title}」？将复用已有代码重试。`)) return
  try {
    const r = await fetch(`${API}/api/exports/${id}/retry`, { method: 'POST' })
    const d = await r.json()
    if (d.success) fetchExports()
    else alert(`继续导出失败: ${d.error}`)
  } catch { alert('继续导出请求失败') }
}
async function deleteExportContainer(id, title) {
  if (!confirm(`确定删除「${title}」的导出容器？将同时删除镜像和构建文件。`)) return
  try { await fetch(`${API}/api/exports/${id}`, { method: 'DELETE' }); fetchExports() } catch {}
}

// ---- PWA 设置（应用自己的名称、图标、主题色；不设置就用 DevForge 的默认品牌） ----
const pwaModalVisible = ref(false)
const pwaPage = ref(null)
const pwaSaving = ref(false)
const pwaForm = ref({ name: '', themeColor: '#101213', iconPreview: '' })
const pwaIconFile = ref(null)

async function openPwaSettings(page) {
  pwaPage.value = page
  pwaForm.value = {
    name: page.pwa_name || page.title || '',
    themeColor: page.pwa_theme_color || '#101213',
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
    await fetch(`${API}/api/pages/${pwaPage.value.id}/pwa`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pwa_name: pwaForm.value.name, pwa_theme_color: pwaForm.value.themeColor })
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
  refresh()
  fetchAccessConfig()
  fetchExports()
  // Shell 调试域名：只在配置了的时候"Shell 调试"菜单项才有用
  try {
    const r = await fetch(`${API}/api/shell/config`)
    const d = await r.json()
    if (d.config?.debugHost) shellDebugBaseUrl.value = `${location.protocol}//${d.config.debugHost}`
  } catch {}
  exportTimer = setInterval(fetchExports, 15000)
  window.addEventListener('new-project', onNewProject)
  if (narrowQuery) narrowQuery.addEventListener('change', onNarrowChange)
})
onUnmounted(() => {
  if (exportTimer) clearInterval(exportTimer)
  publish.setActive(false)
  setContextTitle('')
  window.removeEventListener('new-project', onNewProject)
  if (narrowQuery) narrowQuery.removeEventListener('change', onNarrowChange)
})
</script>

<style scoped>
/* 打开项目列表的按钮、抽屉的关闭按钮和遮罩：只在窄屏出现 */
.side-toggle, .project-close, .project-backdrop { display: none; }

@media (max-width: 1099px) {
  .side-toggle {
    display: inline-flex;
    align-items: center;
    white-space: nowrap;
    gap: 6px;
    height: 28px;
    margin-bottom: 8px;
    padding: 0 8px 0 6px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: color 0.12s, background-color 0.12s, border-color 0.12s;
  }
  .side-toggle:hover { color: var(--text-primary); background: var(--surface-raised); border-color: var(--border-strong); }
  .project-close { display: inline-flex; }
  .project-backdrop { display: block; }
  .project-side {
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 60;
    width: min(300px, 86vw);
    transform: translateX(-100%);
    transition: transform 0.2s ease;
  }
  .project-side.is-open { transform: translateX(0); }
}

/* 手机：页头不吸顶（标题、操作和标签页加起来太高，会把内容区挤没） */
@media (max-width: 767px) {
  .project-head { position: static !important; }
}
.side-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  padding: 6px 10px;
  margin-bottom: 2px;
  border: 0;
  border-left: 2px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s, color 0.12s;
}
.side-item > i { flex: none; width: 18px; font-size: 18px; text-align: center; }
.side-item:hover { color: var(--text-primary); background: var(--surface-raised); }
.side-item.is-active { color: var(--text-primary); background: var(--surface-raised); border-left-color: var(--accent); }
.side-sep { height: 1px; margin: 8px 10px; background: var(--border); }
.conv-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 48px;
  padding: 8px 16px;
  border: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: transparent;
  cursor: pointer;
  transition: background-color 0.12s;
}
.conv-row:last-of-type { border-bottom: 0; }
.conv-row:hover { background: var(--surface-raised); }

.fade-enter-active, .fade-leave-active { transition: opacity 0.18s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
.drawer-enter-active { animation: slideInUp 0.24s cubic-bezier(0.16, 1, 0.3, 1); }
.drawer-leave-active { animation: slideInUp 0.18s ease-in reverse; }

/* 项目块的抬头（640px 以上；更窄的时候全局样式已经让操作换行）：名称、描述和右侧操作一行放不下时，
   把操作换到下一行，项目名称保持完整，不被挤成“门店点数…”这样的省略号 */
@media (min-width: 640px) {
  .panel-head.project-card-head { flex-wrap: wrap; height: auto; min-height: 48px; padding-top: 6px; padding-bottom: 6px; row-gap: 6px; }
}
</style>
