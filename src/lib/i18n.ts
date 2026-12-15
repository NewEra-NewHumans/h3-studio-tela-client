export type Lang = 'zh' | 'en' | 'zh-tw';
const zh = {
  app: 'H3 Studio-Tela客户端', swap: '视频换人', generate: '视频生成', image: '超清生图', upscale: 'AI 超分',
  models: '模型管家', queue: '任务队列', gallery: '作品画廊', engine: '引擎与显卡', settings: '设置',
  beginner: '新手模式', pro: '专业模式', prompt: '提示词', negative: '负面提示词',
  submit: '提交生成', engineMissing: '引擎未接入', check: '参数体检',
  refVideo: '参考视频', charImage: '新角色图', refImages: '参考图', refAudio: '参考音频（可选）',
  firstFrame: '首帧图', lastFrame: '尾帧图（可选）', inputMedia: '输入图片/视频',
  pick: '选择文件', addImage: '添加参考图', trial: '5 秒试片',
  width: '宽度', height: '高度', duration: '时长（秒）', steps: '采样步数', cfg: 'CFG', seed: '种子（-1 随机）',
  precision: '模型精度', sampler: '采样器', lora: 'LoRA 路径（可选）', loraStrength: 'LoRA 强度',
  upscaleFactor: '放大倍率', vramStrategy: '显存策略', device: '显卡',
  aiWrite: 'AI 写词', aiWriteHint: '需在设置里开启并填自己的 API key（默认关）',
};
const en: typeof zh = {
  app: 'H3 Studio Client', swap: 'Video Swap', generate: 'Video Generate', image: 'HD Image', upscale: 'AI Upscale',
  models: 'Model Manager', queue: 'Task Queue', gallery: 'Gallery', engine: 'Engine & GPU', settings: 'Settings',
  beginner: 'Beginner', pro: 'Pro', prompt: 'Prompt', negative: 'Negative prompt',
  submit: 'Generate', engineMissing: 'Engine not connected', check: 'Parameter check',
  refVideo: 'Reference video', charImage: 'New character image', refImages: 'Reference images', refAudio: 'Reference audio (optional)',
  firstFrame: 'First frame', lastFrame: 'Last frame (optional)', inputMedia: 'Input image/video',
  pick: 'Pick file', addImage: 'Add reference image', trial: '5s trial',
  width: 'Width', height: 'Height', duration: 'Duration (s)', steps: 'Steps', cfg: 'CFG', seed: 'Seed (-1 random)',
  precision: 'Precision', sampler: 'Sampler', lora: 'LoRA path (optional)', loraStrength: 'LoRA strength',
  upscaleFactor: 'Upscale factor', vramStrategy: 'VRAM strategy', device: 'GPU',
  aiWrite: 'AI prompt writer', aiWriteHint: 'Enable in Settings with your own API key (off by default)',
};
export const t = (lang: Lang) => (lang === 'zh-tw' ? zhTw : lang === 'en' ? en : zh);
// v0.2: Traditional Chinese (own translation) — t() extended below via t3.
const zhTw: typeof zh = {
  app: 'H3 Studio-Tela用戶端', swap: '影片換人', generate: '影片生成', image: '超清生圖', upscale: 'AI 超分',
  models: '模型管家', queue: '任務佇列', gallery: '作品畫廊', engine: '引擎與顯示卡', settings: '設定',
  beginner: '新手模式', pro: '專業模式', prompt: '提示詞', negative: '負面提示詞',
  submit: '提交生成', engineMissing: '引擎未接入', check: '參數體檢',
  refVideo: '參考影片', charImage: '新角色圖', refImages: '參考圖', refAudio: '參考音訊（可選）',
  firstFrame: '首幀圖', lastFrame: '尾幀圖（可選）', inputMedia: '輸入圖片/影片',
  pick: '選擇檔案', addImage: '添加參考圖', trial: '5 秒試片',
  width: '寬度', height: '高度', duration: '時長（秒）', steps: '採樣步數', cfg: 'CFG', seed: '種子（-1 隨機）',
  precision: '模型精度', sampler: '採樣器', lora: 'LoRA 路徑（可選）', loraStrength: 'LoRA 強度',
  upscaleFactor: '放大倍率', vramStrategy: '顯存策略', device: '顯示卡',
  aiWrite: 'AI 寫詞', aiWriteHint: '需在設定裡開啟並填自己的 API key（預設關）',
};
export type Lang3 = 'zh' | 'zh-tw' | 'en';
export const t3 = (lang: Lang3) => (lang === 'zh-tw' ? zhTw : lang === 'en' ? en : zh);
