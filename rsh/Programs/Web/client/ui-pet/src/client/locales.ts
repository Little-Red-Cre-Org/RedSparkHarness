/** `pet` namespace dictionaries. */
export const zh = {
  'character.redspark-kitsune': '赤绯',
  'character.aria': '赤绯，RedSpark 的狐耳伙伴',
  'interact': '和{name}打招呼',
  'speech.idle': '{name}在这里，等你的奇思妙想。',
  'speech.thinking': '{name}思考中...',
  'speech.waiting': '{name}正在等你确认。',
  'speech.error': '遇到一点问题，{name}正在检查。',
  'speech.complete': '完成啦！今天也一起让想象发生吧！',
  'speech.coding': '{name}正在专心 Coding。',
  'speech.working': '{name}正在处理工具任务。',
  'speech.sleeping': '{name}休息一下，很快回来。',
  'speech.planning': '{name}正在整理计划。',
  'speech.compacting': '{name}正在整理上下文资料。',
  'speech.focused': '{name}正在持续专注处理任务。',
  'motion.pause': '暂停动效',
  'motion.enable': '启用动效',
  'motion.resume': '唤醒{name}',
  'settings.group': '个性化',
  'settings.title': '桌宠',
  'settings.description': '让角色跟随智能体运行状态，并在会话中悬浮显示',
  'settings.enable': '显示桌宠',
  'settings.desktop': '在桌面置顶显示',
  'speech.desktopError': '桌面悬浮窗未能更新，请重新开启桌面显示。',
  'settings.character': '角色',
  'settings.variant': '形态',
  'settings.normal': '正常版',
  'settings.chibi': 'Q版',
  'settings.import': '导入桌宠 PNG',
  'settings.importHelp': '选择透明背景的角色 PNG（最大 4 MB、4096 × 4096）。图片保存在本地设置中。',
  'settings.importError': '导入或保存失败，请检查 PNG 格式、图片大小及设置写入权限。',
  'settings.customName': '自定义桌宠',
  'settings.remove': '移除当前自定义桌宠',
} satisfies Record<string, string>

/** Locale key union. */
export type PetKey = keyof typeof zh

/** English dictionary checked against the Chinese key set. */
export const en = {
  'character.redspark-kitsune': 'Kitsune',
  'character.aria': 'Kitsune, RedSpark’s fox companion',
  'interact': 'Say hello to {name}',
  'speech.idle': '{name} is here, waiting for your next spark.',
  'speech.thinking': '{name} is thinking…',
  'speech.waiting': '{name} is waiting for your confirmation.',
  'speech.error': 'Something went wrong. {name} is checking it.',
  'speech.complete': 'Done! Let’s make imagination happen again today!',
  'speech.coding': '{name} is focused on coding.',
  'speech.working': '{name} is running a tool.',
  'speech.sleeping': '{name} is resting and will be back soon.',
  'speech.planning': '{name} is organizing the plan.',
  'speech.compacting': '{name} is organizing context notes.',
  'speech.focused': '{name} is staying focused on the long-running task.',
  'motion.pause': 'Pause motion',
  'motion.enable': 'Enable motion',
  'motion.resume': 'Wake {name}',
  'settings.group': 'Personalization',
  'settings.title': 'Desktop pet',
  'settings.description': 'Show a companion that follows agent state and floats in conversations',
  'settings.enable': 'Show desktop pet',
  'settings.desktop': 'Float above desktop windows',
  'speech.desktopError': 'The desktop pet could not update. Toggle desktop display to retry.',
  'settings.character': 'Character',
  'settings.variant': 'Style',
  'settings.normal': 'Normal',
  'settings.chibi': 'Chibi',
  'settings.import': 'Import pet PNG',
  'settings.importHelp': 'Choose a transparent character PNG (up to 4 MB and 4096 × 4096). The image is stored in local settings.',
  'settings.importError': 'Import or save failed. Check the PNG format, image size, and settings write permissions.',
  'settings.customName': 'Custom pet',
  'settings.remove': 'Remove selected custom pet',
} satisfies Record<PetKey, string>

declare module '@redspark/rsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    pet: PetKey
  }
}
