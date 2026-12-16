# 测试记录

## v0.3.3（2026-12-16）引擎 CLI 校准

- 触发：Maria 首次真实生成引擎退出码 1，日志尾部为 usage/help，系命令编译层自创参数
  （--mode/--model-dir/--precision/--ref-video/--output 等）引擎不认。
- 校准依据：上游 sfumato-ai/tela 官方 docs/cli.md（只读核对，未运行上游代码）。
- `npm test` 85/85（新增 v033 6 项：四工作区参数映射、旧参数零残留、错误行优先）；
  构建通过，主进程语法、workflow YAML 通过。
- 未实测：Maria 机器真实生成（待 v0.3.3 发版后她重试同一任务）。

## v0.3.2（2026-12-15）模型直链 pin

- 官方源核实（HF API，2026-12-15）：sfumato-ai/MiniMax-H3-INT4、MiniMax-H3-NVFP4、
  Viggle-Remake-INT4/NVFP4、Comfy-Org/MiniMax-H3、MiniMax-H3-Image、SeedVR2、RelayVSR、
  lightx2v/Minimax-h3-Turbo、Pika-Labs/Pika-H3-Flex-Turbo-LoRA、FastVideo/FastH3-Omni-Comfy
  逐文件取 size + LFS sha256 pin 入 catalog（28/42 条）；hf-mirror 同 /resolve/main/ 格式
  （实测当时 502，格式已核实）；ModelScope API 查无此仓库，保持未 pin 不编造。
- 下载器实测（真实网络）：小文件全量下载 + SHA256 校验 + 子目录落盘通过；
  音频 VAE（605MB）8 分片下载中途取消，分片保留，续传继续增长（13.3MB→20.6MB）。
- `npm test` 79/79（新增 v032 5 项：pin 完整性/镜像格式/子目录/组合推荐/队列计划）；
  `npm run build` 通过；主进程语法检查通过。
- 未实测：大模型（10GB+）完整下载（逻辑与小文件同路，断点续传已验证）；Maria 机器
  D:\\ComfyUI 目录实际落盘与引擎加载（需她下载后确认）。


## v0.1.0（2026-12-15）

- `npm test`：13/13 通过（参数门禁 L0–L6、帧网格对齐、显存估算、NVFP4 架构拦截、命令编译、种子落值、日志进度解析、队列状态机/重排/重试、nvidia-smi 解析、模型目录必需项）
- `npm run build`：通过（tsc + vite 6.4.6，JS 176 kB / gzip 57 kB）
- `node --check electron/main.cjs` / `preload.cjs`：通过
- Mock 引擎管线：用假引擎脚本模拟 `--version` 探测与任务子进程日志/进度/产物落盘，队列串行与失败重试逻辑由单元测试覆盖

## 未实测（需 Maria 的 NVIDIA 机器）

- 真实 tela 引擎生成（换人/生成/生图/超分效果与速度）：本机无 NVIDIA 显卡与引擎二进制
- 引擎 CLI 参数名与实际引擎版本的逐项核对（命令编译按公开约定实现，首次联调时校准）
- 模型真实下载：目录条目暂未内置直链 URL（待按上游官方源逐项 pin 地址与 SHA256），下载器逻辑（续传/白名单/校验）已实现
- Electron GUI 真机启动、Windows 安装包安装、SmartScreen 提示
- AI 写词真实接口（无 key，未实测；请求构造与错误处理已实现）

## v0.2.0（2026-12-15）自有版面 + 全功能 + 安全强化

- 版面重构（原创）：顶部创作台导航 + 左侧项目栏 + 中央画布舞台 + 右侧参数抽屉 + 底部任务带；
  自创墨青/青柠/琥珀配色、深浅主题；与参考软件布局/配色/文案均不同，README 已写原创声明
- 补齐二三期：故事板多镜/首尾串联、长视频分窗、局部重绘、配音、续写、色彩迁移、切镜检测、
  三种对比模式、参考素材权重编译、超分模型选择+二采接力+串联、多 LoRA 叠串、ControlNet、
  Steering、guidance/SLG、调度器/Sigma 曲线、专家参数、配方保存导入导出+ComfyUI 工作流提取、
  项目保存、模型库扩至 42 条+组合下载+附加目录、任务暂停、画廊分页/批量删/去重/孤儿清理/
  参数记录、提示词库/@引用/结构检查、MCP Server（回环+令牌）、自更新检查、繁体中文、doctor 自检、
  硬件监控；待接入项（环境修复/量化/AI 识别/拆分拼接/模型直链）界面明确标注
- 安全：IPC 发送者校验+参数校验、safeStorage 密钥、渲染进程网络守卫（默认不联网）、
  引擎 argv 防注入、删除目录限定、导入防穿越/原型污染、日志脱敏；SECURITY.md
- `npm test`：26/26 通过（新增 13 项：分窗/故事板/配方往返/导入防穿越/ComfyUI 提取/脱敏/
  主机白名单/全功能门禁/命令编译/队列暂停/目录规模/繁体）
- `npm run build`：通过（JS 214.58 kB / gzip 69.22 kB，CSS 7.87 kB）
- `node --check electron/main.cjs / preload.cjs`：通过

## v0.2.0 未实测（需 Maria 的 NVIDIA 机器）

- 真实引擎生成与 CLI 参数逐项校准（同 v0.1.0 说明）
- MCP 真实外部 AI 调用、safeStorage 真机加密、Windows 安装包真机安装
- 模型真实下载（直链待 pin）、AI 写词真实接口（无 key）

## v0.2.1 安全审核修复
- 生成 package-lock.json，CI 改 npm ci；npm audit 端点被本地 registry 策略拒绝（403 policy_denied），依赖漏洞以 WebSearch 交叉核对（见安全审核报告）。
- API key 不再下发渲染进程（AI 写词改主进程调用）；引擎只允许名为 tela(.exe) 的二进制；下载强制 SHA256 pin+大小上限；删除/输出目录与扩展名守卫；MCP Host 校验+恒定时间令牌比较+收件箱上限；CSP 收紧 connect-src；dev/preview 只绑 127.0.0.1。
- 测试 32/32 通过，构建通过。

## v0.3.0（2026-12-15）P0 功能差距补齐

- 新增纯逻辑 `src/lib/v03.ts` + 主进程模块 `electron/features03.cjs`（自有版面/自研实现，
  安全措施延续 v0.2.1 不回退）。
- `npm test`：新增 `tests/v03.test.ts` 25 项（快捷键映射、历史归档/批量删/重跑、队列重启恢复、
  PNG/JPEG+EXIF/WebP/GIF/MP4 tkhd 自研探测、上传去重、非 ASCII 中转命名与参数改写、日志脱敏、
  提示词结构校验+一次纠错重试、@联想、词库迁移、RefMod 校验/归一化、分片规划、多源选择与
  未 pin 不编造、组合包引用、自更新版本/跳过/资产选择、MCP 工具面、拆分计划/concat 转义、
  向导进度、三语词条对齐、镜像主机白名单）。
- 主进程集成实测（mock Electron ctx + 真 ffmpeg 8.1.2 + 真 HTTP 回环）：MP4 探测 320×240、
  SHA-256、中文路径中转到 ASCII 目录、末帧提取、故事板拆分 2 段、无损拼接、输出目录外拆分被拒、
  日志脱敏、未 pin/无 SHA/非白名单主机下载被拒、更新包非白名单被拒、MCP 11 工具 tools/list 与
  逐个调用（上传不透明 ID 且不泄路径、类型不符拒绝、四类提交、末帧、队列/历史/能力/状态、取消事件）、
  令牌轮换后旧令牌 401。
- `npm run build` + `node --check electron/*.cjs`：通过（见发版记录）。

## v0.3.0 未实测（需 Maria 机器/key/官方源 pin）

- 真实引擎生成与 CLI 旗标联调（同前）；分片下载对真实 HF/ModelScope 源的实测（直链未 pin，
  逻辑与守卫已测）；LLM 模型列表/连通/写词真实接口（无 key）；自更新真实 Release 下载
  （仓库尚无 Release）；MCP 局域网模式真机；Electron GUI 真机与 Windows 安装包。

## v0.3.1（2026-12-15）引擎探测/一键下载 + 显卡自动匹配

- 新增 `electron/engine031.cjs`：探测候选（用户指定→应用 engine/→`%LOCALAPPDATA%\tela`→`.tela`→
  常见英文目录→PATH，只认确切文件名 tela(.exe)）；官方 Releases 按驱动选包
  （R580+ cu134 / R572+ cu128，变体缺失回退并标记）；下载断点续传、大小校验、官方 SHA256
  （asset digest 或 SHA256SUMS，如有）校验；自研 ZIP 解压（zip slip/符号链接/条目数/总量上限）；
  旧引擎保留 `engine-old-*` 备份；下载前界面明示来源/版本/大小约 500MB 并二次确认。
- 显卡自动匹配 `src/lib/gpu.ts`：nvidia-smi 增加 compute_cap；架构映射 sm_86/89/120(+121)、
  引擎包、精度（50 系 NVFP4、30/40 系 INT4）、显存档位/预算/参数默认值；每张卡首次检测自动应用
  （签名去重，不反复覆盖用户修改），向导/引擎页/设置显示，不支持显卡明确提示。
- 模型默认目录改 `%USERPROFILE%\.tela\models`，旧应用内 models/ 与 ComfyUI 继续扫描；
  向导引擎+模型两步真实引导（最小组合清单+大小+打开/切默认目录）。
- `npm test` 74/74（新增 v031 15 项：架构映射/驱动选包/显存档位/不支持提示、探测候选、
  官方包选择回退、SHA256SUMS 解析、zip slip 拒绝与正常解压找 tela.exe）；`npm run build` 通过。
- 未实测：真实官方引擎包下载/解压/生成（需 Maria Windows + NVIDIA 机器首次联调）、
  模型官方 HF 直链 pin（未编造，仍待核实后启用一键下载权重）。
