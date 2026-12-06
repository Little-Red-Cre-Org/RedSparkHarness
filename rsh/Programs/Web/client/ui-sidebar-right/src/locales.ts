/** Locale keys for native Session details copy. */
export type NativeRightbarKey =
  | 'details' | 'overview' | 'activity' | 'sections' | 'session' | 'sessionId' | 'workingDirectory'
  | 'createdAt' | 'lastActive' | 'status' | 'statusBlank' | 'statusRunning' | 'statusCompleted' | 'statusIdle'
  | 'parentSession' | 'agentPreset' | 'turns' | 'userMessages' | 'assistantMessages' | 'toolCalls'
  | 'inputTokens' | 'outputTokens' | 'latestModel' | 'provider' | 'model' | 'reasoningEffort'
  | 'requestContext' | 'contextWindow' | 'activityScope' | 'loadingHistory' | 'historyUnavailable' | 'noHistory' | 'noSession' | 'close'
  | 'files' | 'filePreview' | 'filesLoading' | 'filesEmpty' | 'filesNoMatches' | 'filesTruncated' | 'filesOther' | 'filesUnavailable'
  | 'fileFollowUnavailable' | 'noWorkspace' | 'chooseFile' | 'fileLoading' | 'fileUnavailable' | 'fileUnsupported'
  | 'reloadFiles' | 'reloadPreview' | 'loadMore' | 'fileCopy' | 'fileCopied' | 'fileFootnotes' | 'htmlPreview'
  | 'pdfPreview' | 'imagePreview' | 'openDocuments' | 'closeDocument' | 'filterFiles' | 'showFileTree' | 'hideFileTree'
  | 'workspaceTools' | 'changes' | 'sideChat' | 'askSideChat' | 'openInCenter' | 'backToConversation'
  | 'resizeWorkspacePanes' | 'resizeWorkspacePanesHint'
  | 'refreshChanges' | 'loadingChanges' | 'changesUnavailable' | 'changesTruncated' | 'noChanges'
  | 'openDiffs' | 'showChangesList' | 'hideChangesList'
  | 'gitMissing' | 'notRepository' | 'unsupportedWorkspace' | 'diffUnavailable' | 'diffTruncated'
  | 'stagedChanges' | 'workingChanges' | 'untrackedChanges' | 'conflictedChanges'
/** Chinese native Session details copy. */
export const zh = {
  details: '会话详情', overview: '概览', activity: '活动', sections: '会话详情分类', session: '会话',
  sessionId: '会话 ID', workingDirectory: '工作目录', createdAt: '创建时间', lastActive: '最近活动',
  status: '状态', statusBlank: '新会话', statusRunning: '运行中', statusCompleted: '已完成', statusIdle: '空闲',
  parentSession: '父会话', agentPreset: 'Agent 预设', turns: '轮次', userMessages: '用户消息',
  assistantMessages: '助手消息', toolCalls: '工具调用', inputTokens: '输入 tokens', outputTokens: '输出 tokens',
  latestModel: '最近使用的模型', provider: '提供方', model: '模型', reasoningEffort: '推理强度', requestContext: '请求上下文',
  contextWindow: '上下文窗口', activityScope: '统计范围仅限 Host 返回的历史记录。',
  loadingHistory: '正在读取会话历史…', historyUnavailable: '会话历史暂不可用。',
  noHistory: '此会话还没有可统计的活动。', noSession: '请先选择会话。', close: '关闭工作区面板',
  files: '文件', filePreview: '文件预览', filesLoading: '正在读取…', filesEmpty: '此目录为空。', filesNoMatches: '没有匹配的已加载文件。',
  filesTruncated: '部分条目未显示。', filesOther: '此条目无法预览。', filesUnavailable: '无法读取此文件。',
  fileFollowUnavailable: '实时文件更新暂不可用。', noWorkspace: '此会话没有工作目录。',
  chooseFile: '请在“文件”中选择一个文件进行预览。', fileLoading: '正在读取文件…',
  fileUnavailable: '无法读取或预览此文件。', fileUnsupported: '不支持此图片格式。',
  reloadFiles: '重新读取文件', reloadPreview: '重新读取预览', loadMore: '加载更多',
  fileCopy: '复制', fileCopied: '已复制', fileFootnotes: '脚注', htmlPreview: 'HTML 文档预览',
  pdfPreview: 'PDF 文档预览', imagePreview: '图片预览：{name}',
  openDocuments: '已打开的文档', closeDocument: '关闭 {name}', filterFiles: '筛选已加载文件',
  showFileTree: '显示文件树', hideFileTree: '隐藏文件树',
  workspaceTools: '工作区', changes: '变更', sideChat: '侧边会话', askSideChat: '在侧边会话中提问',
  openInCenter: '在中间打开', backToConversation: '返回主会话', refreshChanges: '刷新变更',
  resizeWorkspacePanes: '调整预览与文件列表宽度', resizeWorkspacePanesHint: '拖动调整宽度，双击恢复默认比例',
  loadingChanges: '正在读取变更…', changesUnavailable: '无法读取版本控制状态。',
  changesTruncated: '部分变更未显示。', noChanges: '当前没有改动。',
  openDiffs: '已打开的差异', showChangesList: '显示变更列表', hideChangesList: '隐藏变更列表',
  gitMissing: '宿主未安装 Git。', notRepository: '此工作区没有 Git 仓库。',
  unsupportedWorkspace: '此工作区暂不支持版本控制。',
  diffUnavailable: '无法读取此改动。', diffTruncated: '部分差异未显示。',
  stagedChanges: '已暂存', workingChanges: '未暂存', untrackedChanges: '未跟踪', conflictedChanges: '冲突',
} as const satisfies Record<NativeRightbarKey, string>
/** English native Session details copy. */
export const en = {
  details: 'Session details', overview: 'Overview', activity: 'Activity', sections: 'Session detail sections', session: 'Session',
  sessionId: 'Session ID', workingDirectory: 'Working directory', createdAt: 'Created', lastActive: 'Last active',
  status: 'Status', statusBlank: 'New', statusRunning: 'Running', statusCompleted: 'Completed', statusIdle: 'Idle',
  parentSession: 'Parent Session', agentPreset: 'Agent preset', turns: 'Turns', userMessages: 'User messages',
  assistantMessages: 'Assistant messages', toolCalls: 'Tool calls', inputTokens: 'Input tokens', outputTokens: 'Output tokens',
  latestModel: 'Latest model', provider: 'Provider', model: 'Model', reasoningEffort: 'Reasoning effort', requestContext: 'Request context',
  contextWindow: 'Context window', activityScope: 'Counts reflect only the history returned by the Host.',
  loadingHistory: 'Loading Session history…', historyUnavailable: 'Session history is unavailable.',
  noHistory: 'This Session has no activity to summarize yet.', noSession: 'Select a Session first.', close: 'Close workspace panel',
  files: 'Files', filePreview: 'Preview', filesLoading: 'Loading…', filesEmpty: 'This directory is empty.', filesNoMatches: 'No loaded files match this filter.',
  filesTruncated: 'Some entries are hidden.', filesOther: 'This entry cannot be previewed.', filesUnavailable: 'This file could not be read.',
  fileFollowUnavailable: 'Live file updates are unavailable.', noWorkspace: 'This Session has no workspace.',
  chooseFile: 'Select a file from Files to preview it.', fileLoading: 'Loading file…',
  fileUnavailable: 'This file could not be read or previewed.', fileUnsupported: 'This image format is not supported.',
  reloadFiles: 'Reload files', reloadPreview: 'Reload preview', loadMore: 'Load more',
  fileCopy: 'Copy', fileCopied: 'Copied', fileFootnotes: 'Footnotes', htmlPreview: 'HTML document preview',
  pdfPreview: 'PDF document preview', imagePreview: 'Image preview: {name}',
  openDocuments: 'Open documents', closeDocument: 'Close {name}', filterFiles: 'Filter loaded files',
  showFileTree: 'Show file tree', hideFileTree: 'Hide file tree',
  workspaceTools: 'Workspace', changes: 'Changes', sideChat: 'Side chat', askSideChat: 'Ask in side chat',
  openInCenter: 'Open in center', backToConversation: 'Back to main chat', refreshChanges: 'Refresh changes',
  resizeWorkspacePanes: 'Resize preview and file list', resizeWorkspacePanesHint: 'Drag to resize. Double-click to reset.',
  loadingChanges: 'Loading changes…', changesUnavailable: 'Source control status could not be read.',
  changesTruncated: 'Some changes are hidden.', noChanges: 'No changes in this workspace.',
  openDiffs: 'Open diffs', showChangesList: 'Show changes list', hideChangesList: 'Hide changes list',
  gitMissing: 'Git is unavailable on the Host.', notRepository: 'This workspace has no Git repository.',
  unsupportedWorkspace: 'Source control is unavailable for this workspace.',
  diffUnavailable: 'This diff could not be read.', diffTruncated: 'Some of the diff is hidden.',
  stagedChanges: 'Staged', workingChanges: 'Unstaged', untrackedChanges: 'Untracked', conflictedChanges: 'Conflicts',
} satisfies Record<NativeRightbarKey, string>
