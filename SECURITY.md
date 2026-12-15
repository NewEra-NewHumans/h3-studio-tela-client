# 安全说明（自研实现）

本软件全部代码为全新自研，不复制任何第三方界面代码、文案或素材。安全设计如下：

## 渲染进程隔离
- Electron `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webSecurity: true`
- CSP：默认只允许 self；脚本仅 self/blob；对象/表单/框架全禁
- 窗口打开一律拒绝；导航只允许 file:// 与本地开发地址；权限请求一律拒绝
- 预加载桥只暴露白名单方法，渲染进程无 Node 权限

## IPC
- 每个通道注册即白名单，并校验发送者必须是本窗口渲染进程
- 参数类型/长度校验（字符串上限、数组上限、数值范围）；非法直接拒绝

## 子进程（引擎）
- 只执行检测到的指定引擎二进制（用户指定路径 / engine 文件夹 / PATH 中的 tela）
- `spawn` argv 数组 + `shell: false`，提示词等内容永不进入 shell，防命令注入
- nvidia-smi 同样 argv 数组调用

## 网络（本地优先，默认不联网）
- 渲染进程网络守卫：默认拦截一切外网请求；仅用户开启 AI 写词且点击写词时临时放行 https
- 模型下载（主进程）：仅 https + 主机白名单（HuggingFace/hf.co/ModelScope/GitHub 及其子域，
  严格后缀匹配防仿冒主机），重定向逐跳校验，断点续传，SHA256 校验失败删坏文件
- 自更新只查 GitHub Release（用户点击触发），不自动下载替换
- MCP Server 只监听 127.0.0.1 + 随机令牌鉴权，默认关闭

## 密钥与日志
- API key 用 Electron safeStorage（系统加密）存储；系统加密不可用时拒绝保存，绝不明文落盘
- 引擎日志、错误信息、任务记录统一脱敏（sk-、Bearer、api_key/token/password 等）

## 文件安全
- 删除只允许模型目录 / 输出目录内的文件（路径包含校验），ComfyUI 复用文件不误删
- 导入配方/项目/ComfyUI 工作流：大小上限、原型污染键剔除、数值钳制、路径穿越拒绝
- 导出文件名清洗；画廊 .meta.json 只存脱敏参数

## 待确认
- 引擎与模型权重的商用许可证（发用户/收费前核查）
- 代码签名未做，安装包会触发 SmartScreen/Gatekeeper 提示

## v0.2.1 审核追加
- 密钥只在主进程使用，渲染进程只能查询是否已保存；secrets.bin 权限 0600。
- 引擎执行限定文件名 tela/tela.exe，不做 cwd/PATH 搜索；引擎参数旗标白名单；输出限定输出目录内。
- 模型下载必须带 SHA256 pin 且不超过预期大小上限；删除限定安全目录+扩展名白名单+真实路径校验（防符号链接逃逸）。
- MCP 校验 Host 头、恒定时间比较令牌、收件箱上限 50。
