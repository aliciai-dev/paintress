/**
 * 查看器界面文案（中/英）。
 *
 * 规则：默认跟随浏览器语言，`navigator.language` 以 zh 开头为中文，其余一律英文
 * （operator 2026-11-12 定：「支持检测浏览器设置的语言，不是中文就是英文」）。
 * 用户手动切换后写入 localStorage，优先于浏览器语言。
 */

export type Lang = 'zh' | 'en';

export interface Messages {
  projects: string;
  noProjects: string;
  projectFiles: (count: number) => string;
  designs: string;
  depth: string;
  noFiles: string;
  marks: string;
  clear: string;
  findBoard: string;
  findBoardHint: string;
  liveReload: string;
  reconnecting: string;
  refreshList: string;
  pickProject: string;
  pickFile: string;
  fit: string;
  fitTitle: string;
  actualSize: string;
  actualSizeTitle: string;
  rerender: string;
  allBoards: string;
  canvasBackground: string;
  language: string;
  unwatch: string;
  unwatchTitle: string;
  unwatchBody: (name: string) => string;
  closeServer: string;
  closeServerTitle: string;
  closeServerBody: (pid: number, connections: number) => string;
  cancel: string;
  serverClosed: string;
  serverClosedHint: string;
  updateAvailable: (latest: string, current: string) => string;
  updateTitle: string;
  updatePrompt: string;
  updateSteps: string;
  updateRepo: string;
  copy: string;
  copied: string;
  close: string;
  versionTitle: string;
  /** 项目行上的 agent 在线指示灯悬停文案 */
  agentOnline: string;
  fontBadge: (loaded: number, total: number) => string;
  fontMissing: (list: string) => string;
  fontTitle: (total: number) => string;
  /** 单帧导出 */
  exportFrame: string;
  exportScale: string;
  /** 多稿快速切换 */
  quickSwitch: string;
  quickSwitchPlaceholder: string;
  quickSwitchEmpty: string;
  quickSwitchHint: string;
  /** 设计稿列表的「最近编辑」标识：金点 = 金边还在，时间文字 = 文件被写过 */
  justNow: string;
  minutesAgo: (count: number) => string;
  hoursAgo: (count: number) => string;
  recentEditTitle: (time: string, nodes?: number) => string;
  /** 只读属性面板 */
  inspector: string;
  inspectorEmpty: string;
  inspectorGroups: {
    identity: string;
    geometry: string;
    layout: string;
    appearance: string;
    text: string;
    other: string;
  };
  /** ref 实例覆写了多少后代 */
  inspectorDescendants: (count: number) => string;
  /** 无激活项目时的关窗倒计时 */
  noActiveProjects: string;
  closingIn: (seconds: number) => string;
  /** 倒计时卡片正文：服务已在关（daemon 自己退出 / 手动关服务） */
  closingAuto: string;
  /** 倒计时卡片正文：项目被 agent 全收走，还能被重新接入撤销 */
  closingWaitAgent: string;
  /** 浏览器拒绝脚本关窗（标签有过浏览历史）时的说明 */
  closeBlockedHint: string;
  /** 刚打开页面、还没有任何项目时的等待文案 */
  waitingForAgent: string;
  /** 画布左侧笔记抽屉 / 右上浮动工具条与面板 */
  notes: string;
  notesTitle: string;
  canvasTools: string;
  presets: string;
  components: string;
  closePanel: string;
  presetEmpty: string;
  presetHint: string;
  presetColor: string;
  presetSpacing: string;
  presetFont: string;
  presetGroups: string;
  presetGroupsEmpty: string;
  presetRadius: string;
  presetFontSize: string;
  componentsEmpty: string;
  componentsHint: string;
  componentsCount: (count: number) => string;
}

const MESSAGES: Record<Lang, Messages> = {
  zh: {
    projects: '项目',
    noProjects: '还没有注册项目',
    projectFiles: (count) => `${count} 个设计稿`,
    designs: '设计稿',
    depth: 'depth',
    noFiles: '没有 .ptr / .pen 文件',
    marks: '标记',
    clear: '清空',
    findBoard: '定位画板',
    findBoardHint: '先选中一个组件',
    liveReload: '实时刷新',
    refreshList: '刷新列表',
    pickProject: '从左侧选择项目',
    pickFile: '从左侧选择一个设计稿',
    fit: '适应',
    fitTitle: '适应窗口（Shift+1）',
    actualSize: '1:1',
    actualSizeTitle: '100%（Ctrl/Cmd+0）',
    rerender: '重新渲染',
    allBoards: '全部',
    canvasBackground: '画布背景',
    language: '界面语言',
    unwatch: '解绑',
    unwatchTitle: '解绑项目',
    unwatchBody: (name) =>
      `「${name}」将从项目列表中移除。设计稿文件不受影响；agent 下次启动会自动重新注册。`,
    closeServer: '关闭服务器',
    closeServerTitle: '关闭 web 进程',
    closeServerBody: (pid, connections) =>
      `将断开 ${connections} 个长连接并停止进程 pid ${pid}。之后可用 paintress web 重新启动。`,
    cancel: '取消',
    serverClosed: '服务已关闭',
    serverClosedHint: '可以关闭此页面；需要时重新启动 paintress web。',
    updateAvailable: (latest, current) => `新版 v${latest}（当前 v${current}）`,
    updateTitle: '有新版本',
    updatePrompt: '把 paintress 升级到最新版：npm install -g paintress@latest，完成后重启 MCP 会话。',
    updateSteps: '把上面这句话交给你的 AI 即可；或自己在终端执行那条命令。',
    updateRepo: 'GitHub',
    copy: '复制',
    copied: '已复制',
    close: '关闭',
    versionTitle: '版本',
    agentOnline: 'agent 已接入',
    fontBadge: (loaded, total) => `字体 ${loaded}/${total}`,
    fontMissing: (list) => `字体缺失：${list}（已用替代字体）`,
    fontTitle: (total) => `${total} 个字体已加载`,
    reconnecting: '连接断开，正在重连…',
    exportFrame: '导出 PNG',
    exportScale: '倍率',
    quickSwitch: '切换设计稿',
    quickSwitchPlaceholder: '输入文件名过滤…',
    quickSwitchEmpty: '没有匹配的设计稿',
    quickSwitchHint: '↑↓ 选择 · Enter 打开 · Esc 关闭',
    justNow: '刚刚',
    minutesAgo: (count) => `${count} 分钟前`,
    hoursAgo: (count) => `${count} 小时前`,
    recentEditTitle: (time, nodes) =>
      nodes === undefined ? `最近编辑：${time}` : `最近编辑：${time} · ${nodes} 个节点`,
    inspector: '属性',
    inspectorEmpty: '选中画布里的一个节点，这里显示它的属性。',
    inspectorGroups: {
      identity: '标识',
      geometry: '几何',
      layout: '布局',
      appearance: '外观',
      text: '文本',
      other: '其它',
    },
    inspectorDescendants: (count) => `ref 覆写了 ${count} 个后代`,
    noActiveProjects: '无激活项目',
    closingIn: (seconds) => `窗口将在 ${seconds} 秒后关闭`,
    closingAuto: '窗口会自动关闭，不用手动操作。',
    closingWaitAgent: '窗口会自动关闭，agent 接入即取消。',
    closeBlockedHint: '浏览器不允许自动关闭，请手动关掉这个标签。',
    waitingForAgent: '等待 agent 接入 —— 在项目里让 AI 操作设计稿，这里会自动出现。',
    notes: '笔记',
    notesTitle: '设计笔记',
    canvasTools: '画布工具',
    presets: '预设',
    components: '组件',
    closePanel: '关闭',
    presetEmpty: '还没有预设。让 agent 先把颜色和倒角定下来。',
    presetHint: '改一个值，画布立刻更新。',
    presetColor: '颜色',
    presetSpacing: '间距',
    presetFont: '字体',
    presetGroups: '预设组（谱式）',
    presetGroupsEmpty: '还没有预设组；让 agent 用 preset 把一组属性框起来。',
    presetRadius: '倒角',
    presetFontSize: '字号',
    componentsEmpty: '还没有组件。让 agent 把做好的组件登记进组件库。',
    componentsHint: '画新组件之前，先看这里有没有能复用的。',
    componentsCount: (count) => `${count} 个组件`,
  },
  en: {
    projects: 'Projects',
    noProjects: 'No projects registered yet',
    projectFiles: (count) => `${count} design${count === 1 ? '' : 's'}`,
    designs: 'Designs',
    depth: 'depth',
    noFiles: 'No .ptr / .pen files',
    marks: 'Marks',
    clear: 'Clear',
    findBoard: 'Find board',
    findBoardHint: 'Select a component first',
    liveReload: 'Live reload',
    refreshList: 'Refresh',
    pickProject: 'Pick a project on the left',
    pickFile: 'Pick a design on the left',
    fit: 'Fit',
    fitTitle: 'Fit to window (Shift+1)',
    actualSize: '1:1',
    actualSizeTitle: '100% (Ctrl/Cmd+0)',
    rerender: 'Re-render',
    allBoards: 'All',
    canvasBackground: 'Canvas background',
    language: 'Language',
    unwatch: 'Unbind',
    unwatchTitle: 'Unbind project',
    unwatchBody: (name) =>
      `“${name}” will be removed from the project list. Design files are untouched; the agent re-registers it on next start.`,
    closeServer: 'Stop server',
    closeServerTitle: 'Stop web process',
    closeServerBody: (pid, connections) =>
      `This drops ${connections} live connection${connections === 1 ? '' : 's'} and stops process pid ${pid}. Restart later with paintress web.`,
    cancel: 'Cancel',
    serverClosed: 'Server stopped',
    serverClosedHint: 'You can close this page; run paintress web to start it again.',
    updateAvailable: (latest, current) => `v${latest} available (running v${current})`,
    updateTitle: 'Update available',
    updatePrompt: 'Upgrade paintress to the latest version: npm install -g paintress@latest, then restart the MCP session.',
    updateSteps: 'Hand that line to your AI, or run the command yourself in a terminal.',
    updateRepo: 'GitHub',
    copy: 'Copy',
    copied: 'Copied',
    close: 'Close',
    versionTitle: 'Version',
    agentOnline: 'Agent attached',
    fontBadge: (loaded, total) => `Fonts ${loaded}/${total}`,
    fontMissing: (list) => `Missing fonts: ${list} (substituted)`,
    fontTitle: (total) => `${total} fonts loaded`,
    reconnecting: 'Connection lost, reconnecting…',
    exportFrame: 'Export PNG',
    exportScale: 'Scale',
    quickSwitch: 'Switch file',
    quickSwitchPlaceholder: 'Type to filter files…',
    quickSwitchEmpty: 'No matching design files',
    quickSwitchHint: '↑↓ choose · Enter open · Esc close',
    justNow: 'just now',
    minutesAgo: (count) => `${count} min ago`,
    hoursAgo: (count) => `${count} h ago`,
    recentEditTitle: (time, nodes) =>
      nodes === undefined ? `Last edited ${time}` : `Last edited ${time} · ${nodes} node${nodes === 1 ? '' : 's'}`,
    inspector: 'Properties',
    inspectorEmpty: 'Select a node on the canvas to see its properties.',
    inspectorGroups: {
      identity: 'Identity',
      geometry: 'Geometry',
      layout: 'Layout',
      appearance: 'Appearance',
      text: 'Text',
      other: 'Other',
    },
    inspectorDescendants: (count) => `overrides ${count} descendant${count === 1 ? '' : 's'}`,
    noActiveProjects: 'No active projects',
    closingIn: (seconds) => `This window closes in ${seconds}s`,
    closingAuto: 'This window closes itself — no need to do anything.',
    closingWaitAgent: 'This window closes itself; an agent reattaching cancels it.',
    closeBlockedHint: 'The browser blocked the automatic close — please close this tab manually.',
    waitingForAgent: 'Waiting for an agent — ask your AI to touch a design and it shows up here automatically.',
    notes: 'Notes',
    notesTitle: 'Design notes',
    canvasTools: 'Canvas tools',
    presets: 'Presets',
    components: 'Components',
    closePanel: 'Close',
    presetEmpty: 'No presets yet. Ask the agent to fix colors and corner radii first.',
    presetHint: 'Change a value and the canvas updates immediately.',
    presetColor: 'Colors',
    presetSpacing: 'Spacing',
    presetFont: 'Fonts',
    presetGroups: 'Preset groups',
    presetGroupsEmpty: 'No preset groups yet — ask the agent to define one.',
    presetRadius: 'Corner radius',
    presetFontSize: 'Font size',
    componentsEmpty: 'No components yet. Ask the agent to register the ones it built.',
    componentsHint: 'Check here before building a new component.',
    componentsCount: (count) => `${count} component${count === 1 ? '' : 's'}`,
  },
};

export function messages(lang: Lang): Messages {
  return MESSAGES[lang];
}

interface BrowserLanguage {
  language?: string;
  languages?: readonly string[];
}

/** 浏览器语言 → 界面语言：中文（zh / zh-CN / zh-TW …）之外全部归英文 */
export function detectLang(nav: BrowserLanguage | undefined): Lang {
  const first = nav?.languages?.[0] ?? nav?.language ?? '';
  return first.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

const LANG_KEY = 'paintress:lang';

export function isLang(value: unknown): value is Lang {
  return value === 'zh' || value === 'en';
}

/** 已存的手动选择优先，否则按浏览器语言检测 */
export function initialLang(): Lang {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (isLang(stored)) return stored;
  } catch {
    /* 存储不可用时忽略 */
  }
  return detectLang(typeof navigator === 'undefined' ? undefined : navigator);
}

export function rememberLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    /* 存储不可用时忽略 */
  }
}
