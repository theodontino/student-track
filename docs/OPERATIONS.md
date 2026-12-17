# 运维手册

## 初始化与升级

使用 Node.js 24 LTS 和 npm 11。项目只支持本机运行，开发和生产命令均绑定 `127.0.0.1`。

```bash
npm install
npx prisma migrate deploy
# 仅用于空白开发库；实际教学数据禁止运行 db:seed
npm run db:seed
npm run dev
```

启动后访问 `http://127.0.0.1:3000`。

### 本机 PDF 版面解析

macOS Full 在 Apple Silicon 上使用 `bash scripts/setup-paddle-ocr.sh` 安装本地工具，需要 uv 和首次下载网络。安装目录为 `$HOME/Library/Application Support/Student Track/Tools/paddle-vl-1.8`。仅校验通过的工具会启用。PDF.js 优先读取文字，PP-DocLayoutV4 与 PDFium 定位图表和嵌入图像，只有无文本页才加载 PaddleOCR-VL 1.8。教学目录仅对无文字页补读。混合文字层、手写与跨页题仍需人工核对。Core 和缺少模型的环境保留基础解析。

### 本机 Agent 入口

默认不启用。需要外部 agent 调用课后业务时，在运行 Student Track 的环境中配置 `STUDENT_TRACK_AGENT_ENABLED=1` 和至少 32 字符的随机 `STUDENT_TRACK_AGENT_TOKEN`，重启服务后按 `docs/AGENT_API.md` 读取能力目录。关闭时设回 `0` 并重启；无需数据库迁移，已有网页和反馈计划不受影响。不要在命令行参数、URL、日志或仓库中保存真实 Token。

### Windows Core 安装与启动

#### 给教师的新 Windows 电脑：钉钉离线完整包（推荐）

Windows Core 没有 MSI/EXE。正式 GitHub Release 的 Windows Core ZIP 必须来自当前版本 release evidence 记录的 `PRODUCT_VERIFIED_SHA` 对应成功 L3 `CI policy` run。`Publish verified release assets` 会先确认 `v<版本>` tag 最终解析到同一产品验证提交，再下载该 run 生成并验收过的 `student-track-core-windows-x64-<SHA>` artifact，将其中的 `StudentTrackCore-Windows-x64-<版本>.zip` 发布到对应 Release；已有同名资产必须先核对 GitHub SHA-256 digest，一致才保留，不一致则失败并拒绝覆盖。

GitHub Actions 的 **Build Windows Core offline package** 继续保留给临时、定向或版本外交付：它只接受完整提交 SHA，并在受控 Windows 环境重新构建和验收离线包。该手动产物不是既有 Release 的默认权威附件；若要作为正式版本分发，必须单独记录来源、验证 SHA 和交付边界。不要从 macOS 复制 `node_modules` 或自行拼装 Windows 包。

教师保存并解压 ZIP，进入 `StudentTrackCore` 文件夹后双击 `Install-StudentTrackCoreOffline.cmd`。安装器会把程序和
便携 Node 24/npm 11 复制到 `%LOCALAPPDATA%\Student Track\`，在本地执行已随包携带的 Prisma migration，并创建桌面
上的 **Student Track Core** 启动入口。整个教师端安装过程不访问 GitHub、nodejs.org、npm、SheetJS 或 Prisma 下载站，
不需要管理员权限，也不会修改系统 Node.js。

离线包包含 Windows x64 的 Core 生产构建、依赖、Prisma 生成物、许可证和对应源码；不包含数据库、`data`、附件、
收件箱、备份、日志、`.env` 或任何教学数据。检测到已有 `app`、便携 Node 或启动入口时，安装器会停止，不能用新 ZIP
直接覆盖运行中的程序。使用随安装生成的卸载入口移除旧程序后，可以保留原数据重新安装；安装器会在既有数据库迁移前
创建并校验备份。如果全新安装中断，只移除本次创建的程序和运行目录，不删除安装前已经存在的教学数据。

#### 联网源码安装（仅开发或网络已确认可用时）

旧的 `StudentTrackCore-Windows-Installer.zip` 只有一个联网引导器，不是离线包：它会下载 GitHub、Node.js 和 npm
依赖。它不适合作为中国大陆教师的默认交付方式，保留仅供开发者或网络条件明确可用的安装场景。

也可以手动下载 `Install-StudentTrackCore.ps1` 后，在 PowerShell 中运行：

```powershell
$installer = Join-Path $env:TEMP "Install-StudentTrackCore.ps1"
Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/theodontino/student-track/releases/download/v1.3.2/Install-StudentTrackCore.ps1" -OutFile $installer
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer
```

联网安装器若检测到 `%LOCALAPPDATA%\Student Track\app`，会停止而不覆盖正在使用的程序。它会在
`%LOCALAPPDATA%\Student Track\` 下安装程序和便携 Node，并创建桌面上的 **Student Track Core** 启动入口以及
运行目录内的卸载入口。卸载旧程序后可以保留原数据重新安装；服务仍只监听 `http://127.0.0.1:3000`。

#### 已有源码和 Node.js 的安装方式

Windows Core 源码安装仅支持 Windows 10/11 x64、Node.js 24 x64 和 npm 11。克隆仓库后，在
PowerShell 中依次运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Prepare-StudentTrackCore.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Start-StudentTrackCore.ps1
```

准备脚本可重复执行：它创建运行目录，执行 `npm ci`、Prisma Client 生成、`migrate deploy` 和 Core
生产构建。数据库不存在时先建立空 SQLite 文件；既有数据库会在迁移前创建并校验备份。脚本不会执行
测试数据 seed，也不会删除数据库、运行数据或已有 LLM 设置。显式配置的 `LLM_SETTINGS_PATH` 仍保持最高
优先级。启动脚本不重复安装或构建，只启动已准备好的生产服务并绑定
`http://127.0.0.1:3000`；PowerShell 窗口需要在使用期间保持运行。

#### Windows Core 卸载并保留数据

先关闭 Student Track Core 启动窗口，再双击 `%LOCALAPPDATA%\Student Track\Uninstall Student Track Core.cmd`。
卸载器只停止该安装目录内的便携 Node 进程，并删除 `app\`、`node\`、启动入口和桌面快捷方式。
`database\`、`data\`、`feedback-attachments\`、`feedback-inbox\` 与 `archives\` 始终保留。

因此卸载不是删除教学数据。重新运行联网或离线安装器会读取原数据库，在 migration 前创建并校验备份。

Windows Core 的私有数据统一位于 `%LOCALAPPDATA%\Student Track\`：

- `database\student-track.db`：SQLite 数据库；
- `data\`：LLM 设置与操作缓存等运行数据；
- `feedback-attachments\`：教师明确标记的反馈附件；
- `feedback-inbox\`：教师主动扫描的材料收件箱；
- `archives\`：迁移前和手动创建的数据库备份。

Core 版不包含录音转写、企微/WCG、本地集成设置与工具状态。录音转写与企微家校在主导航和移动导航
保留为不可点击的 Full 功能；高级工具和系统配置不提供绕行入口，直达受限页面只显示不可用说明，
受限 API 返回 `404 feature_unavailable`。Windows 脚本不会探测、启动或调用仅供 Full 使用的
Apple 语音转写工具，也不会探测、启动或调用仅供 macOS Full 使用的 WCG。普通学生档案、课堂事实、反馈计划和已确认家校沟通仍可使用。
文字型出门测 PDF 由程序内置的本地解析器读取，Windows 和 macOS 都不需要另外安装 Poppler 或 `pdftotext`。

### macOS Full 离线安装与卸载

正式 GitHub Release 的 macOS Full ZIP 同样必须来自 release evidence 记录的 `PRODUCT_VERIFIED_SHA` 对应成功 L3 `CI policy` run。`Publish verified release assets` 在确认 tag 与该 SHA 一致后，发布该 run 已生成并通过安装、回环启动、写入、重启读取、卸载保留数据和重装读取验证的 `StudentTrackFull-macOS-<arm64|x64>-<版本>.zip`；不会在发布阶段重新构建产品包。

GitHub Actions 的 **Build macOS Full offline bundle** 保留给临时或定向构建，只接受完整提交 SHA，并要求在与目标机器相同架构的受控 Mac 上生成。包内 `BUILD-INFO.json` 记录源码提交、Node 版本和架构；Apple Silicon 与 Intel 的 Node、原生依赖和生产构建不能混用。手动 workflow 产物不自动替代既有 Release 附件，除非其来源和验证状态被单独记录。

教师解压后双击 `Install-StudentTrackFullOffline.command`。安装器把程序和便携 Node 复制到
`~/Library/Application Support/Student Track/`，离线执行 Prisma migration，并在运行目录和桌面创建启动、卸载入口。
安装过程不访问 GitHub、Node.js、npm、SheetJS 或 Prisma 下载站，也不修改系统 Node。该 ZIP 不是 `.app`，尚未签名或
公证；首次打开被 Gatekeeper 拦截时，在 Finder 中右键安装脚本并选择“打开”。

1.3.2 的 macOS Full 包同时携带与目标架构一致的 `StudentTrackStepBridgeHost`。启动器为本次进程生成临时回环凭据，
再同时启动 Node 与桥宿主；Node 仍只监听 `127.0.0.1`，Bonjour、TLS、六位码配对和局域网权限只由原生宿主处理。
桥宿主缺失或启动失败只会关闭 STEP 直连，不阻断 Student Track 的普通教学功能。首次配对需要在 macOS“隐私与安全性 →
本地网络”允许 Student Track；长期配对密钥只保存在两端钥匙串，程序目录和数据库不保存密钥。

卸载前关闭 Student Track Full 的 Terminal 窗口，再双击“Uninstall Student Track Full.command”。卸载器只删除
`app/`、`node/` 和启动入口，保留 `database/`、`data/`、`feedback-attachments/`、`feedback-inbox/` 与 `archives/`。
重新安装会在既有数据库 migration 前创建并校验备份，不运行 `db:seed`。

离线包构建脚本只接受干净、已提交、以 Node 24/npm 11 完成的 Full 生产构建：

```bash
STUDENT_TRACK_EDITION=full npm ci
STUDENT_TRACK_EDITION=full npx prisma generate
STUDENT_TRACK_EDITION=full npm run build
STUDENT_TRACK_EDITION=full ./scripts/macos/Build-StudentTrackFullOfflineBundle.sh --output /path/to/empty-output
```

当前离线验收会在隔离 HOME 中执行安装、数据库迁移、回环启动、写入、重启读取、卸载保留数据、重新安装和再次读取。仓库建立 Developer ID 签名与 Apple 公证前，该步骤只称为离线 bundle，不称为 `.app` packaging。

### 运行目录

未配置运行根目录时，现有 macOS/开发环境继续使用项目 `data/`、`archives/` 和原有私有目录。由其他
本机进程启动后端、且工作目录不固定时，可以设置 `STUDENT_TRACK_RUNTIME_ROOT`；其下使用 `data/`、
`feedback-attachments/`、`feedback-inbox/` 和 `archives/`。也可以只设置 `STUDENT_TRACK_DATA_ROOT`
来重定位 LLM 设置、LLM 操作缓存和转写任务：

```bash
STUDENT_TRACK_RUNTIME_ROOT="$HOME/Library/Application Support/Student Track" npm run start
```

组件专用变量 `LLM_SETTINGS_PATH`、`LLM_CACHE_ROOT` 和 `DIARIZE_DATA_DIR` 的优先级高于统一根目录。
附件、收件箱和备份还可分别用 `STUDENT_TRACK_FEEDBACK_ATTACHMENTS_ROOT`、
`STUDENT_TRACK_FEEDBACK_INBOX_ROOT` 和 `STUDENT_TRACK_ARCHIVES_ROOT` 覆盖。数据库始终由标准
`file:` URL 形式的 `DATABASE_URL` 定位；Windows 脚本会自动生成该 URL。设置变量不会自动复制或
迁移旧文件，切换前应先停止 Student Track、备份并核对目标目录。WCG 交换目录继续使用自身配置。

### 隐私安全诊断包

“系统中心 → 维护与操作日志”可下载 JSON 诊断包，教师下载后手动发送给维护人员。文件只在请求内存中生成，
不会保存导出副本，也不会读取或写入 `SystemLog`。它只包含产品版本、edition、操作系统和 Node 运行时摘要、
系统能力、数据库可读状态、迁移状态、数据根目录、诊断账本、反馈附件、反馈收件箱与备份目录的存在/访问状态，
以及最近七天最多 500 条白名单故障事件。
诊断包不包含学生或业务 ID、正文、文件名或路径、目录大小、业务计数、环境变量值、凭据、原始异常、堆栈或
原始系统日志。故障账本只记录诊断 ID、时间、固定功能范围、HTTP 5xx 状态、受控错误码和是否可重试；账本写入失败不会影响业务结果。

## 课后反馈的生成方式与模型

先在“系统中心 → LLM 配置”保存可用的模型档案，再分别选择“分析模型”和“成稿与审核模型”。
生成页复用这两个全局角色的选择器，企微提取模型仍只在系统中心显示；模型实际使用记录写入
`GenerationRecord`，不增加计划级模型覆盖配置。

新计划默认选择“受限反馈”，也可选择“自由反馈”。受限反馈先使用分析模型形成可披露策略，再由程序把允许的内容整理给成稿与审核模型；后者不会收到完整证据包、原始沟通或未披露内容。自由反馈只使用分析模型，直接根据当前对象的冻结、已确认材料成稿。两种方式都执行最终程序核验，教师仍需检查、修改和批准。

生成方式会随计划草稿保存，首次生成后冻结；整份计划要改方式必须“另存为”新计划。受限反馈失败后的普通重试仍使用受限方式；只有教师明确确认“改用自由反馈”后，失败条目以及同批尚未开始的条目才改用自由方式；已成功结果不会重写。历史计划显示“旧生成方式”，保留已有正文的编辑、复核、批准与导出，但开始、继续、重试和批次执行统一返回 `409 legacy_generation_retired`。需要重新生成时，使用“另存为”并明确选择受限或自由反馈。

反馈计划开始生成后，目标条目先进入 `queued`，后台最多并发处理 2 条。教师可以暂停、继续或
单独重试失败条目；暂停只阻止领取新条目，已在运行的最多 2 条完成后计划进入 `paused`。
页面只轮询 `FeedbackPlan` 详情，不依赖浏览器请求或 SSE 生命周期。刷新、断线后已完成结果仍在
计划中；总耗时、成功条目的平均耗时、生成速度和逐条耗时随计划保存，完成后或从历史恢复仍可查看。
暂停时间不计入总运行耗时。进程重启后，继续/开始操作会把没有活动执行器的 `generating` 条目重新入队。条目的实际方式、历次尝试和受限策略检查点随数据库快照恢复，不由浏览器猜测。

默认课后工作台可创建单班反馈计划，也可在当前课次已关联共同课时创建班级组任务。外部文件和课程背景都是可选项：没有上传文件时可直接使用已录入的评价、考勤和事件；独立课次可自定义本课背景，也可明确选择不使用任何课程材料。共同课模式只投料、核对和设置一次，系统仍为每个真实班级课次保存独立材料运行与反馈计划，再由批次统一启动、暂停、恢复和导航。历史批次继续从当前任务或深链接打开、恢复、导出和归档。

“导出新增已批准”按学生条目补导，单班已经导出的条目仍可首次进入批次工作簿；“完整批次重导”要求所有条目批准，相同清单必须再次确认。批次导出只生成 Excel，不生成 WCG 草稿包且不发送。

生成失败只保存脱敏错误摘要，并将条目标为 `generation_failed`；完整失败尝试与显式降级记在条目执行快照，成功的 Strategy、受限 Writer 输入、模型身份和程序审计才进入 `GenerationRecord`。已批准或已导出的正文不能原位覆盖；教师修改后的最终文本是批准和 Excel/WCG 草稿导出的唯一权威。

模型只能在已给定的反馈材料内分析和成稿，不能发现原始评分、考勤或沟通记录本身错误。如果生成背景不对，应先修正源记录，再新建计划生成。内部分析与最终输出会保存在当天的 `data/llm-cache/<上海日期>/feedback/` 操作目录中；内部分析不会进入导出的家长反馈。

## 测试隔离

`npm test`、`npm run test:coverage` 和 `npm run test:e2e` 会在系统临时目录中建立独立 SQLite 数据库，自动执行 migrations 并写入固定测试 fixture。运行器会拒绝使用项目 `dev.db`、`archives/` 或 `data/` 中的路径。

`npm run verify:quick`、`verify:quality`、`verify:browser` 和 `verify:release` 还会在整个验证前后自动比较真实 SQLite 主文件及 `-wal` 文件的 size、mtime 和 SHA-256。真实库原本不存在时，验证结束后也必须保持不存在；任何差异都会使验证失败。`-shm` 是 SQLite 运行期锁与共享内存文件，不作为业务内容指纹。生成指纹期间若仍有业务写入，验证会要求停止写入后重试。

E2E 使用独立应用副本、端口、LLM 配置和转写目录，不复用已运行的开发服务，也不连接真实 LLM。

### 变更分级与 CI 证据

任何本地或 CI 验证开始前，先按累计改动记录一个等级和必要的影响范围。混合改动取最高等级，影响范围取并集；无法可靠分类时按 L2。`privacy:check` 始终执行；Markdown、Schema 或 API 路由变化时追加 `docs:check` 和 `docs:links`。

- **L0 文档改动**：严格限于文档白名单，不含 CI workflow、依赖或构建配置、Prisma 和协议快照。只运行 `docs:check`、`docs:links` 和 `privacy:check`；发布记录另运行 `release:check-version`。不得运行构建、应用测试、E2E 或平台流程。
- **L1 普通应用改动**：运行 lint、typecheck、单元/集成测试和 Chromium 冒烟。
- **L2 平台或构建敏感改动**：运行适用的通用检查，再追加受影响 scope 的平台、集成或 E2E。只有 Windows 敏感改动要求 Windows，只有浏览器敏感改动要求完整浏览器矩阵。
- **L3 发布或高风险改动**：运行当前实际支持的完整发布矩阵，包括 macOS Full 生产构建与启动、Windows Core 离线包构建、安装、启动和重启持久化、Chromium 与 WebKit 发布 E2E，以及发布级隐私、迁移、备份和恢复检查。仓库具备签名和公证流程前，不把 macOS 步骤称为 packaging。

CI 分别记录当前候选 `HEAD_SHA` 和最近完成产品验证的 `PRODUCT_VERIFIED_SHA`，最终 gate 始终在当前 `HEAD_SHA` 上运行。产品改动通过相应门禁后更新 `PRODUCT_VERIFIED_SHA`；其后的严格 L0 提交只重新运行文档与隐私门禁，并在 gate 确认 `PRODUCT_VERIFIED_SHA` 是当前提交的可信祖先、累计差异仍为 L0 后继承产品证据。无法证明时不得继承。workflow 应始终触发，由 job 条件决定运行范围，最终 gate 汇总当前提交所需证据并作为 required check。

同一 `HEAD_SHA` 下，确认属于抖动的失败 job 可以单独重试一次，不重启整个矩阵，也不重跑同一提交中无关的成功 job。修复产生新提交后必须重新分类，并运行该新提交计划要求的全部 job；除严格 L0 按上一段继承产品证据外，不跨 SHA 沿用 job 结果。成功和预期跳过的 job 不需要调查，也不启动审计或评审 subagent；任何 in-scope job 出现失败、超时、取消或异常跳过都必须调查。

需要验证一整个课程反馈周期时，运行：

```bash
npm run test:e2e:course-cycle
```

该命令按现有 migrations 从零建立一次性测试库，写入六讲、两个班级和固定合成学生，启动本机
OpenAI-compatible 固定响应服务，再用 WebKit 跑通班级组日常反馈、阶段趋势、结课总结、暂停恢复、
人工复核、单班与合并导出、no-send 草稿、归档和同材料重建。测试完成后会删除临时数据库、附件
目录和应用副本。它是按需运行的课程周期验收，不加入日常 `verify:quick`，避免重复消耗开发时间。

如果只需要验证教师全程操作页面的日常课后路径，运行：

```bash
npm run test:e2e:teacher-acceptance
```

这条 WebKit 用例不会用测试代码直接调用本仓 API 完成业务动作。教师的投料、异常选择、材料与事实确认、
范围与计划确认、生成、刷新恢复、正文保存、附件、批准、Excel/WCG 草稿下载、归档和历史查看全部通过页面
完成；测试结束前只使用只读请求核验最终快照。

需要在当前本机工作区人工验收课后材料匹配时，先备份并验证数据库，再安装固定合成班级组：

```bash
npm run db:backup
npm run db:verify-backup -- archives/<刚生成的备份>.db
DATABASE_URL=file:./dev.db npx tsx scripts/install-feedback-test-kit.ts
```

该脚本只创建 `test-feedback-kit-` 前缀的测试学期、两个班、六名 ACTIVE 学生、两讲共同课和四个真实课次；重复运行不会重复创建，不会自动投料、写课堂事实或建立反馈计划。测试完成后如需清理，先再次备份，再显式运行 `DATABASE_URL=file:./dev.db npx tsx scripts/remove-feedback-test-kit.ts`。清理脚本只接受固定测试学期 ID 和名称，不自动执行。

浏览器回归还覆盖响应式导航、系统中心、反馈三段流程、历史筛选恢复、URL 教学上下文、学生学期
汇总、AI 工作流和教学总结。`/review` 是独立待复核草案入口；旧 `history?view=drafts` 和
`history?view=ai` 只做兼容重定向，不再写入旧历史系统。

## 教学记忆保留

“系统中心 → 维护与日志”提供教学记忆和 AI 生成审计的人工维护入口。选择班级后，“生成到期长期背景草案”只检查来源课次已满六个月的温层记录，并从对应的已确认学期快照读取受控摘要；没有可靠摘要时会安全跳过，不调用模型。生成后的草案必须由教师逐条核对和确认，确认前不会清理温层细节。

热数据转为学期快照后的 7 天内，同一页面会列出可撤销运行。撤销会恢复运行中涉及的完整生成记录；超过期限后回滚载荷自动清理。已确认长期背景仅供教师内部查看，当前不进入家长反馈 prompt、预览、成稿或导出。

升级前先执行备份，再执行迁移：

```bash
npm run db:backup
npm run db:verify-backup
npx prisma migrate deploy
```

FeedbackPlan 统一历史的迁移还必须记录升级前备份路径、`WorkHistory` 行数和备份 SHA-256。
迁移完成后再次检查 SQLite 完整性、外键、`FeedbackPlan` 及其他关键业务表行数；旧
`WorkHistory` 不转换为 FeedbackPlan。真实运行库升级只允许在已验证备份后执行，日常测试使用
固定合成数据建立的隔离临时库，不读取真实教学库作为自动化测试输入。

涉及 Schema 变更时，先在全新数据库和固定合成旧库上演练全部迁移，并确认既有业务表行数、原字段内容指纹和 SQLite 完整性不变。`db:verify-upgrade` 不读取运行数据库；真实升级是教师批准后的单独操作，先备份并校验。

教学节点与 nullable 评分升级后，旧程序不能正确解释 CHECKPOINT、N/A 与空值。回退时先保留升级后的数据库副本，再恢复升级前备份运行旧版；不能直接用旧程序打开新库，也不能承诺升级后新记录存在于旧备份中。

1.2 beta.1 的共同课迁移只新增班级组、共同课修订和真实课次关联表，不回填或重新解释既有班级、课次、评价、考勤和反馈计划。升级前后的既有业务表行数与内容指纹必须保持一致。

1.2 beta.2 的批次迁移新增反馈批次、批次导出账本以及 `FeedbackPlan`/`FeedbackExportRun` 的可选关联列。既有单班计划和导出运行保持空关联，不回填批次，不改变原状态或导出资格。迁移演练必须同时验证旧单班计划仍可读取和导出。

1.2.0 的公共材料迁移只为 `ClassSession` 增加可空的 `commonMaterialSnapshot` 与 `commonMaterialConfirmedAt`。既有课次为空即表示没有独立快照；已关联共同课的反馈仍以共同课修订为准，不回填或改写历史课堂事实和反馈计划。

1.2.10 的命名计划迁移只为 `FeedbackPlan` 和 `FeedbackPlanBatch` 增加可空显示名称与可空来源关系。既有计划和批次保持未命名，页面使用兼容标题；既有状态、快照、正文、批准、导出和 IntakeRun 关联均不回填、不改写。迁移后须验证自关联外键、历史 V1 快照读取和新旧计划并存。

```bash
npm run db:verify-upgrade
```

## 备份

```bash
npm run db:backup
```

开发环境的备份默认保存在项目 `archives/`；配置 `STUDENT_TRACK_RUNTIME_ROOT` 后保存在运行根目录的
`archives/`，Windows Core 则保存在 `%LOCALAPPDATA%\Student Track\archives\`。每份备份包含：

- SQLite 一致性快照 `.db`
- 同名 `.db.json` 清单
- SHA-256 校验和
- SQLite 完整性检查结果
- 核心表行数摘要
- 若存在课次录音或学生照片，同名 `.db.media/` 媒体快照及逐文件大小、SHA-256 清单

仪表盘的“立即备份”按钮执行相同流程，不会清空或重置数据。

## 恢复演练

恢复演练只读取备份，不修改当前数据库：

```bash
npm run db:verify-backup
npm run db:verify-backup -- archives/student-track_<timestamp>.db
```

建议每次重要迁移后至少验证最新备份。

## 恢复数据库

1. 停止开发或生产服务。
2. 执行恢复命令：

```bash
npm run db:restore -- archives/student-track_<timestamp>.db
```

恢复前会自动创建 `pre-restore_*.db`；存在媒体时同步创建同名媒体快照。恢复后的数据库和媒体逐文件校验都通过后才视为成功；失败时自动恢复数据库与原媒体目录。旧版不含媒体清单的备份只恢复数据库，不删除当前媒体目录。

课次录音和学生照片默认保存在 `~/Library/Application Support/Student Track/student-media/`，可用 `STUDENT_TRACK_MEDIA_ROOT` 覆盖。数据库只保存受控相对定位符、大小和哈希；不要单独移动媒体目录。WCG 学生照片中转默认从 `http://127.0.0.1:3210` 读取，可用 `WECOMCATCH_API_BASE_URL` 指向另一回环端口，不接受局域网或公网地址。

3. 重新启动应用并检查关键页面。

## 重置测试数据

重置是破坏性操作，仅保留为明确的 CLI 命令：

```bash
npm run db:backup
npm run db:reset
```

Web 页面不提供数据库重置入口。

## 助教交回与教师审核

- 在题库的「助教交回 · 标注审核」按维度查看候选。相同前缀只用于分组，展开核对题面和依据后再统一名称。提交前检查所选数量，采纳或驳回需要教师确认凭据。题面已更新时重新读取当前版本再提交。
- 在课后工作台选择学期、班级和正常课次，进入录入阶段的「课堂逐字稿（当前班）」，点击「查看 / 刷新 STEP 录音」。分片齐全后可选择「仅本机转写」。已有转写可直接用于分析，分析失败时无需重复识别。
- 外部助教使用 `read_recording_chunk` 分块读取，提交时用 `quote` 指向本块的证据编号。ST 从原文定位引用。复核时重点检查说话人、化学式与定量关系，避免把转写错误记成学生错误。
- 本机转写与向模型披露逐字稿是两个独立步骤。切换到真实课堂前应核实宿主、数据范围和模型去向。合成演练的授权仅适用于合成数据。

## 本地音频转写

macOS Full 通过 diarize.sh 编译并缓存 native/LocalSpeech.swift，使用系统 SpeechTranscriber 在本机转写，要求 macOS 26 或更新版本、Xcode 命令行工具及已安装的简体中文语音模型。WebM 和 Ogg 输入通过本地 ffmpeg 转码。模型缺失时保留录音并报告失败，不上传音频。旧转写保留，不自动重算。分片文本中的起止秒数相对该分片，叠加课堂偏移定位。逐字稿交给外部 Agent 或配置的模型前需单独确认披露范围。

反馈工作台使用随程序安装的 PDF.js 在本机批量读取文字型出门测 PDF，不调用外部命令，也不访问网络。工作台支持浏览器文件夹选择；浏览器只把本次选中的文件交给 localhost 页面，不会授予长期目录访问权，刷新后如需重新解析应再次选择文件夹。原始 PDF 只在当前服务进程内解析，不写入项目目录、数据库或当前标签页恢复存储；密码保护文件会明确提示不支持，扫描件/OCR 暂不支持。

录音、上传音频、转写结果和运行日志保存在 `data/diarize/`。该目录是运行数据，已被 Git 忽略；数据库备份不会替代这些音频和中间文件的归档需求。

浏览器现场录音依赖麦克风权限和浏览器 `MediaRecorder` 支持。权限被拒绝或浏览器不支持录音时，仍可上传已有音频文件。

## 反馈计划与附件

课后工作台的反馈计划支持班级公共、事件微反馈、阶段趋势和结课教学总结四类类型。教师进入规划后
即创建有名称的可恢复草稿，范围、总体反馈要求和对象约 800ms 自动保存，也可点击保存或按
`Command-S`。开始生成后配置冻结；重新生成不同方案应点击“修正计划”并命名新计划，原计划的正文、
批准和导出保持不变。每个计划保存版本化课程材料、事实与录入来源快照；公共课程材料只作为教学背景，
不能作为学生个人表现证据。个人条目保存本课事实、个人测评/练习证据、沟通偏好和最近 5 次 A/B/C/D 评价摘要。
原始 PDF 不落盘。

生成工作室顶部使用紧凑的当前计划栏；切换计划时在 Drawer 中按当前计划、正在生成、需要继续和最近完成分组，默认只读取当前学期，并支持按计划名称或班级搜索。批次只显示一个业务条目，最近完成默认折叠，完整记录从反馈历史打开。

每张学生反馈卡按当前状态、教师最终正文、计划内容、学生事实、学生趋势和高级选项排列。核验通过时只显示一行结果，有问题时在问题附近给出影响、处理建议和可执行的教师任务入口；计划级 Excel、企微 JSON、归档等操作统一放在计划工具栏。正文约 800ms 防抖自动保存，同时保留手动保存；
没有新修改时按钮显示“已保存”并禁用。已批准或已导出的条目只读，教师最终文本优先于模型原始输出。
默认完整导出会在存在未批准条目时阻断；需要先处理阻断项，或显式选择“仅导出已批准项”。部分导出
会写入 `FeedbackExportRun`，后续补导时以条目 ID 和最终文本哈希提示已导出内容。

教师明确选择“标记发送附件”后，macOS 默认把文件复制到 `~/Library/Application Support/Student Track/feedback-attachments/`；Windows Core 使用 `%LOCALAPPDATA%\Student Track\feedback-attachments\`。也可用 `STUDENT_TRACK_FEEDBACK_ATTACHMENTS_ROOT` 覆盖。目录与文件使用私有权限。数据库只保存文件显示名、MIME、大小、SHA-256 和受控相对定位符；当前 Excel 只导出附件清单，不自动发送。原始课堂 PDF 仍按既有规则只作证据，未被标记为附件时不会复制到该目录。

偏好候选必须在学生档案中由教师确认或拒绝；确认会使相关未批准反馈计划条目标记为 stale，历史已批准版本不变。教师任务在仪表盘和反馈计划中更新为 pending、completed 或 cancelled。

## 统一课后任务材料入口（1.2 Beta 3）

教师在默认 `/feedback` 选择课次后，可以选择处理“本班”或已关联的“共同课”，再把材料拖入页面、选择文件/文件夹，或放入固定收件箱：

```text
~/Library/Application Support/Student Track/feedback-inbox
```

Windows Core 对应 `%LOCALAPPDATA%\Student Track\feedback-inbox\`。也可以用
`STUDENT_TRACK_FEEDBACK_INBOX_ROOT` 指定本机目录。只有教师点击“扫描收件箱”时才会读取；系统不常驻监听、不移动或删除源文件。ZIP 仅支持本次解包的 `.xlsx`、STEP 文本和 PDF；加密、损坏或嵌套 ZIP 会列为异常，解包内容不持久化。浏览器选择或拖入多个文件时会自动拆成不超过 80MB 的连续请求；单个普通文件或 ZIP 仍不得超过 50MB，单份 PDF 不得超过 15MB。超过对应解析上限的单文件不能导入，应先拆分或减小体积。

扫描只整理候选事实，不写课堂事实。单班材料直接进入当前课次；共同课材料先按班级和组内花名册路由，再为每个真实课次形成独立运行。STEP V1 与 V2 文件按各自版本读取，V2 中教师明确填写的完整 A/B/C 和考勤原样进入候选事实。个人 PDF 只有在组内能唯一确定学生及所属真实课次时才自动绑定，否则列为待核对材料；唯一匹配后正确率自动除以 20，并保留一位小数写入 A，不需要逐份批准。新候选与本轮其他来源或既有课堂记录的同一维分数不一致时，第一页显示每个来源和值，教师选择一个候选；已有课堂评分时可以保留现有值，首次建立评分必须选择实际候选。同一学生存在多份个人 PDF 时，即使换算后的 A 相同也必须选择一份，以保证正确率、知识点、错题证据和 A 候选同源。只有冲突维度被挂起，未冲突事实继续保留。教师处理完日期、课次、身份和事实冲突后，再用“确认材料并进入下一步”一次写入各班事实；PDF 仅更新 A 时保留该课次已有 B/C，首次建立评分时没有明确事实的 B/C 保持空值，不再补默认分。部分班级失败时停留第一页并列出失败班级。第二页按“班级组默认、班级例外、学生例外”设置命名计划；计划草稿与启动生成分开，启动失败仍进入工作室重试。第三页使用统一计划工作室，班级组先显示跨班学生清单，学生批准和正文仍归属自己的班级计划。

三步导航在计划执行期间始终可用，当前视图由 `view=intake|plan|studio` 恢复。打开已有计划后，“录入”显示冻结的事实、材料来源、异常处理和确认时间，“规划”显示冻结的范围与配置；它们不是修改事实或回退运行状态的入口。“继续录入事实”建立独立录入，若要采用新增事实，需从录入页明确按当前事实建立新计划。普通“修正计划”则沿用原计划冻结事实。浏览器关闭前若草稿仍有未保存修改会提示。

当前计划栏与切换抽屉显示未归档 Plan/Batch，并优先展示名称；活动计划工具继续作为高级管理入口。归档批次会在事务中同时归档子计划；相同 IntakeRun 可以成为多份计划的来源，因此归档不再是创建修订计划的前置条件。旧 `/api/feedback/tasks` 创建并立即启动入口及其任务编排服务已经删除；工作台只使用正式 Plan/Batch 的创建、草稿保存和启动接口。

## 班级组共同进度（1.2.9，取代 Beta 4 自动规则）

新建或编辑班级组时必须指定成员班中的进度基准班（历史字段名为 `leadClass`）。它只用于形成进度建议，不再触发隐式自动关联。给组内班级新建真实课次时，创建对话框必须先展示班级组、建议讲次和选择原因，教师再明确选择以下一项：

- 按当前建议关联；
- 指定其他可用的共同讲次；
- 建立独立课次。

建议以该班已关联的最高讲次为起点，只向后推进，不回头补第 1 讲等历史缺口。该班尚无共同进度但组已开课、所选日期早于该班最近课次、该班最近一次为独立课次，或其他班尚没有可跟进的下一讲时，系统不代替教师猜测。进度基准班只在教师选择“按当前建议”且没有可用讲次时建立下一讲草稿。

学期详情的班级组管理台按“共同讲次 × 成员班”展示真实课次。表格空格可关联该班已有课次，已关联单元格可解除；下方单独列出组内未关联的真实课次，可手工指定到任一合法讲次。这些纠错只改共同进度关系，不移动评分、考勤或事件。已关联真实课次的讲次不能改序号，但仍可改标题和材料；没有关联、确认修订或反馈引用的误建草稿可删除。

班级离组、换组或更换进度基准班只影响后续建议。打开已有关联的历史课次时，系统以该条 `GroupLessonSession` 还原原班级组；可保持原关联或在同一历史组内调整，不得因当前成员关系而改挂到新组。

反馈页选择组内课次后会显示班级组、进度基准班、讲次和材料确认状态。整理课程材料时会写入当前共同课草稿；本班当前 FeedbackPlan 可使用本次材料快照，同组其他班只有在教师点击确认修订后才读取。既有班级组需补选进度基准班才能得到后续讲次建议，但补选不会自动建课、关联课次或重新解释历史。

## 学期公共材料与主反馈（1.2）

学期详情中的“学期公共材料”是唯一管理入口，并提供 `#semester-common-materials` 稳定锚点。先下载无真实数据的 `.xlsx` 模板；必填列为“课次、群反馈、全对的私反馈、有错误的私反馈”，可选列为“课程主题、统一测评说明、备注”。一个学期只保留一套规范化材料：首次导入直接保存，已有库必须再次确认后整体替换；任一解析错误都会保留旧库。数据库不保存原工作簿、上传路径或文件名。

教师明确建立第 N 讲共同课时，系统自动把材料库第 N 课的主题、群反馈、测评说明、两类私反馈模板及来源复制为草稿，主题作为默认标题；草稿仍须教师确认后才形成共享修订。没有同号材料时保持空白。材料库整体替换不会回写已有共同讲次；需要更新时在讲次上明确选择“重新套用同号材料”，已有内容会要求再次确认。重新套用只改变当前草稿，教师自定义标题、确认修订、真实课次材料和反馈计划快照不变。其他班明确选择已开始的同一 `GroupLesson` 后复用确认材料，不重新录入。独立课次可在三段式反馈第一阶段选择一条材料并明确保存为本课快照。

创建计划时必须明确材料模式：当前共同课确认修订、独立课次快照或不使用。材料只作为课程背景复制进计划快照；后续库更新、共同课草稿修改或课次快照变化不影响既有计划。没有新上传文件时，只要当前课次已有确认课堂事实或明确公共材料，仍可以继续创建计划。

## WCG handoff 与只读花名册

WCG（WeComCatch GUI）是仓库外的独立工具。Student Track 不包含其源码，也不读取或启动其
CLI、配置、archive/gui SQLite、编译产物或备份。

推荐的跨应用交接使用本地文件协议。两端默认共享
`~/Library/Application Support/WCC Student Track Exchange`；如需改目录，
在 Student Track `.env` 设置 `STUDENT_TRACK_WCC_EXCHANGE_ROOT`，并在 WCG
设置相同位置的 `WECOMCATCH_ST_EXCHANGE_ROOT`。WCG 发布完成后可以退出，
Student Track 会独立校验 SHA-256、执行学生匹配与业务提取，并把不含正文和姓名的
回执写回共享目录。详细规则见 `docs/WECOM_FILE_HANDOFF.md`。

首次使用时，在“系统中心 → 集成与工具 → 企微家校工作区”阅读第三方工具使用须知并确认，左侧才显示“企微家校”入口。该确认只保存在当前浏览器本机，须知版本变化时需要重新确认；它不代表已经取得聊天参与者、学生或监护人的授权。隐藏入口不会删除数据库账本、已落盘 handoff 包或回执。

“企微家校”只保留“中转仓库”和“教师复核”。用户显式扫描后，服务依次校验路径、
大小、Schema、SHA-256、包身份和幂等性；唯一匹配学生后才运行二次提取。证据必须
落在同一上海日、学生当前班级且当天只有一个课次时才自动绑定，否则由教师选择。
教师确认草案后才写正式 `Communication`。

1.1 的目录响应声明 `handoff-revisions-v1`。修订包缺少 root、parent、草案或正式
沟通时只进入人工谱系处理；不得创建普通沟通。教师确认 correction 前后应核对差异，
拒绝必须保证原沟通完全不变。若需要回滚 Student Track，先停止 WCG 的修订发布。

企微提取模型在“系统中心 → LLM 配置 → 模型角色分工”单独指定。兼容性顺序固定为 `json_schema + reasoning_effort:none`、保留 Schema 并去掉不兼容的推理参数、再尝试 `json_object`；不允许降级到普通文本。自动提取使用 `wecom-grounded-v5-feedback-triage`：模型只看到 `M001`、`M002` 等短消息引用，必须返回短引用、事实摘要、反馈用途分类、优先级和 1–3 条原文短句；服务校验后恢复真实消息 ID。结构或证据校验失败只进行一次针对性纠错，仍失败即进入复核。网络错误只重试一次；连续 3 个证据失败，或前 20 批累计 5 个证据失败时暂停剩余批次。

联系人消息先按上海日期变化或超过 6 小时的间隔拆为连续交流段，每段最多 30 条和 8000 字符。单条超过 8000 字符时独立成段；超过 20000 字符时不截断、不自动写库，直接等待人工处理。`finish_reason=length` 的多消息段会二分，单条仍截断时暂停。

历史回执修复必须先点击“只读预检”。缺失包、哈希冲突和非终态记录会跳过；合法
已有回执只补 `receiptId` 关联，缺失回执才按既有终态生成。实际执行要求输入
`REPAIR_HANDOFF_RECEIPTS`，并先创建、校验数据库备份。修复不改变包、状态、结果、
草案或正式沟通记录。

## LLM 本机缓存

企微提取、课堂解析、反馈生成和教学总结的模型调用按一次用户操作写入 `data/llm-cache/<上海日期>/<任务类型>/<操作 ID>/`。操作清单和顺序编号的调用目录会保存请求正文、模型正文、可获得的推理内容、结束原因和 token 用量；不保存 API Key、Authorization、Cookie 或原始异常对象。目录权限为 `0700`，文件权限为 `0600`，写入使用临时文件加原子改名。

某任务类型下一次完整成功后，只保留该次成功缓存并清理该类型更早缓存；失败时保留当天记录。跨日首次运行清除旧日期，总容量默认限制为 256MB，运行中的操作不会被自动或手动删除。“维护与日志 → LLM 本机缓存”只展示任务类型、时间、状态、调用次数和大小，并可在确认后清理非活动缓存；接口不会返回提示词、聊天正文、模型正文或推理内容。

Student Track 不管理或删除 LM Studio 自身日志。LM Studio 的开发日志可能包含提示词和响应，并可能快速占用磁盘；需要在 LM Studio 中关闭不必要的开发日志或按其运维方式定期检查和清理，清理前确认没有仍需排障的记录。

## 回收站与事实清理

班级和学期删除后保留 30 天。`predev`、`prestart` 及学期管理页会幂等调用到期清理；没有到期范围时不创建备份。存在到期范围时，系统先使用现有数据库备份服务建立并校验一份快照，任何备份或校验失败都会保留回收站数据，等待下次重试。恢复学期只恢复学期自身；此前单独删除的班级需要再次恢复。

清空课次事实与回收站永久清除都是破坏性操作，但入口行为不同：前者保留课次、沟通、材料、共同课和所有计划结果，并为当前评价追加 `clear` 历史；后者在恢复期结束后删除整个学术范围及受影响的完整多班计划。两个操作都必须先成功创建并校验备份。运行中计划在范围进入回收站前先转为安全暂停请求。

升级到 1.3.0-beta.1 后运行 `npx prisma migrate deploy`。迁移只增加 `Semester.deletedAt`、`Class.deletedAt` 和 `DraftRecord.intakeRunId`；旧数据默认仍可用，历史录入草案继续通过 `feedback-intake:<runId>` 识别，新草案直接记录 `intakeRunId`。

1.3.0-beta.2 不新增 Schema 或 migration，Core 与 Full 共用上述数据库。升级仍执行 `npx prisma migrate deploy` 以确认数据库已追平；Windows 准备脚本会在既有数据库迁移前自动创建并校验备份。

升级到 1.3.0-beta.3 后运行 `npx prisma migrate deploy`。本次迁移为 `FeedbackPlan` 和 `FeedbackPlanBatch` 增加 `generationApproach`，为 `FeedbackPlanItem` 增加 `generationExecutionSnapshot`。历史计划的方式默认为内部 `legacy`，新计划显式写入 `restricted` 或 `free`；Core 与 Full 使用同一 Schema 和 migration。

升级到 1.3.0-beta.4 后运行 `npx prisma migrate deploy`。本次不删除字段或重建表，只把可以同时证明从未进入生成阶段、没有 GenerationRecord、执行快照、正文、批准或导出痕迹的历史顶层 `ready` Plan 改为 `draft`；Batch 只有在全部子 Plan 都满足时才同步改为 `draft`。`FeedbackIntakeRun.planId`、历史 `generationMode`、稳定 ID、正文、批准、导出和生成记录均保留原值。升级既有数据库前仍须先备份并校验。

升级到 1.3.0-beta.5 后运行 `npx prisma migrate deploy`。本次将 `SessionMetric` 与 `SessionMetricHistory` 的 A 分改为 SQLite `REAL`，既有整数会等值保留，B/C/D、课次关系、操作人和历史记录不变；升级既有数据库前仍须先备份并校验。

升级到 1.3.0-beta.6 后运行 `npx prisma migrate deploy` 以确认数据库已追平；本次不新增 migration。学生受限反馈的执行 checkpoint 在现有版本化快照容器内从 V1 重新建立为 V2，不重写历史计划、正文、批准、导出或生成记录。

从稳定版升级到教学节点开发候选前，先创建并校验数据库备份，再运行 `npx prisma migrate deploy`。这条开发线包含 STEP 直连账本与教学节点语义迁移：旧课次映射为正常课，评分与评分历史允许空值，历史原分数等值保留。不能沿用早期“只有桥账本”的回退方式；旧程序不能正确解释检查点和空值，必须保留升级库副本、恢复升级前备份后再运行旧版。

## 发布与封档

### Zhuiver 产品版本分类

发布前先在版本记录中声明上一版本、本版本和 `PATCH`、`MINOR` 或 `MAJOR`，并说明用户产品
主张、核心工作流、领域模型、部署/数据所有权和协议契约是否变化。该分类遵循协议仓库
`Zhuiver.md`，不改变协议 `contractVersion`，也不替代本节的质量、隐私、迁移和真实使用
门禁。页面、文件和代码量不能单独决定版本级别。

先从 `docs/release-evidence/TEMPLATE.md` 复制记录，再运行：

```bash
npm run release:check-version -- docs/release-evidence/X.Y.Z.md
```

检查器通过只表示版本字段和证据结构完整；正式发布仍必须完成下面的 `verify:release`、
当前 `HEAD_SHA` 的 L3 CI gate 和适用的人工边界验收。

正式检查点按以下顺序执行：

```bash
git status --short
npm run db:backup
npm run db:verify-backup
npx prisma migrate status
npm run docs:generate
npm run verify:release
```

`verify:release` 包含完整 Git 历史隐私扫描、数据库升级演练和真实数据库未变化门禁；成功时只输出精简摘要，完整日志保存在 `.verification-logs/`；失败时按摘要指向的单个日志排查。也可以推送候选提交并等待当前 `HEAD_SHA` 的 L3 gate 通过。该 gate 包含 macOS Full 生产构建与启动、完整 Chromium/WebKit、Windows Core 离线包组装、安装、数据库初始化、回环监听和重启持久化；Windows job 不重复执行平台无关质量测试。若产品验证后只追加严格 L0 的发布说明，当前 gate 可以沿用已验证的 `PRODUCT_VERIFIED_SHA`，并在 CI 摘要和发布证据中保留这层关系。自动化通过后可以立即投入真实使用，不等待固定次数的人工课后流程。

人工冒烟只由变化边界触发：WCG Accessibility、会话定位或草稿填入变化时做一次真实“不发送”验证；破坏性 migration 先创建并验证备份，再检查迁移后的完整性、行数和领域不变量；安装、签名或进程托管变化在干净账户验证。没有变化的边界不重复执行人工流程。

验证通过后提交版本文件、创建带说明的 Git 标签并发布对应 GitHub Release。`package.json`、About 页使用的 `src/lib/product-changelog.ts`、标签和 Release 使用同一版本号；每次发布在 changelog 顶部追加简短的用户可感知变化。运行数据和数据库备份不提交 Git。

```bash
git commit -m "Archive vX.Y.Z"
git tag -a vX.Y.Z -m "Student Track vX.Y.Z"
git push origin vX.Y.Z
gh release create vX.Y.Z --verify-tag --generate-notes --title "Student Track vX.Y.Z"
```

GitHub Release 发布后，`Publish verified release assets` 自动以当前版本 release evidence 的 `PRODUCT_VERIFIED_SHA` 作为唯一产品身份，校验 tag 指向后从该提交成功的 L3 `CI policy` run 提取 Windows Core / macOS Full 已验证 artifact，并发布 Windows bootstrap、Windows Core ZIP 和 macOS Full ZIP。发布阶段不重新构建产品；同名资产已存在时必须比较 SHA-256 digest，一致则幂等保留，不一致则失败并拒绝覆盖。最终封档前确认该分发 workflow 成功、Release 上所需资产均为 `uploaded` 且有 digest，再把 run 与 digest 记录回 release evidence。

封档完成后至少保留：可校验的数据库备份、干净工作区、通过的迁移状态、最新生成文档、发布提交、版本标签、可访问的 GitHub Release、成功的分发 workflow 以及 release evidence 中可追溯的资产 digest。

## 后续接手开发

新任务开始前按顺序阅读 `AGENTS.md`、`docs/DOMAIN.md`、`docs/ARCHITECTURE.md` 和与任务相关的代码。先只读确认工作区与近期基线：

```bash
git status --short
git log -5 --oneline
```

随后按计划改动的等级和影响范围选择验证；不得在尚未分类时默认运行 `npm test`、构建、E2E 或平台流程。

本地外部依赖需要单独确认：LLM 配置保存在本机运行配置中；音频转写依赖 Apple Speech；WCG 交付只依赖共享交换目录。核心学生数据以 `dev.db` 及通过验证的 `archives/` 备份为准。

## 本机奖励规则和教师复核

在运行数据目录的 `reward-rules.json` 配置版本列表，也可用 `STUDENT_TRACK_REWARD_RULES` 指定文件路径。以下仅为合成示例，未配置时不结算。

```json
[{"version":"demo-v1","basePoints":3,"eventBps":15000,"periodBps":20000}]
```

每个有效事件的基础分依次乘以事件系数和周期系数（各以 10000 为一倍），最后一次四舍五入到整数。示例每条为 9 分。已结算版本的参数不能改用同一版本号。

教师在本机交互终端执行 `npm run rewards:review -- <班级ID> <YYYY-MM> <规则版本>`，逐项核对事件和积分后按提示确认，直接回车取消。已冻结周期再次打开会列出分录，在命令末尾追加原分录 ID 可复核冲正。每条最多冲正一次。Agent 只可预览与查询，不能代填终端确认。

## 离线导入 chem-qb

先停止其他写入，备份并校验目标库和媒体目录，在副本上演练。目标必须是已完成迁移的 ST SQLite 文件。使用与该实例匹配的现有媒体根目录（即 question-assets 的父目录）。只导入可信的本地材料。

```sh
node --import tsx scripts/import-from-chem-qb.ts --db "$SOURCE_DB" --archive "$ARCHIVE" --root "$SOURCE_ROOT" --target-db "$TARGET_DB"
node --import tsx scripts/import-from-chem-qb.ts --db "$SOURCE_DB" --archive "$ARCHIVE" --root "$SOURCE_ROOT" --target-db "$TARGET_DB" --media-root "$MEDIA_ROOT" --apply
```

第一条只生成计划。第二条重新核验，按来源提交。缺答案的候选单列为 missingAnswer，缺解析且允许导入的标为待补充。重复项跳过，冲突不覆盖。退出码 2 可能表示仍有未处理项，需核对汇总或参数提示。运行错误会停止，已提交的来源保留。修正问题后可重跑。失败后先检查锁和日志，不能根据日志直接删除文件，数据库回滚可能留下已准备的可复用资产。恢复备份时数据库和媒体须配套恢复。

## 统一题库

从「题库 → 管理题库」进入 /questions/library。日常操作只用 ST。原始材料、待修复记录和正式题目分开存储，保存草稿不会改变正式库。核对原件、配图、题干、选项与答案后才转正。公式占位符需人工替换。旧库保留作只读历史来源，不再双写。历史资料上传不会自动重拆所有题目。

本机 Agent 与教师可在 ST 根目录运行以下命令。列表按 30 条分页，末尾可加起始偏移。修订或转正前读取最新版本，写操作通过标准输入传递 JSON。Word 排版需要本机 Python 3、python-docx 和 Pillow。

```sh
npm run -s bank ready 氯水
npm run -s bank pending FORMULA_PLACEHOLDER
npm run -s bank materials 江苏
npm run -s bank write --apply < edit.json
npm run -s bank word teacher practice.docx "$QUESTION_ID"
npm run -s bank shortlist-word student shortlist.docx "$SESSION_ID"
```

写入字段为 action、stem、options（字符串数组）、answer、analysis。new 新建，revise 需 id 和 version，save 与 publish 需待修复 id 和 revision。导出模式可选 student 或 teacher。只在可信本机调用 CLI，不向远程模型传递原始私有数据。

本地候选标签预标注可使用 `npm run -s bank:annotate -- [--limit 20] [--question-id ID] [--only-unannotated] [--rubric PATH] [--apply]`。默认仅预览不写库；指定 `--apply` 时会先在数据库旁 `archives/before-annotate/` 创建通过 `integrity_check` 校验的 SQLite 备份，再仅写入 `source: "ai"` 候选标注（不覆盖教师已确认标注）。该命令仅连接本机 CLI 或回环地址模型服务，不调用远程 API。

题库资产包导出、校验与空白库恢复可使用 `npm run -s bank:bundle`：

```sh
npm run -s bank:bundle -- export /path/to/bundle-dir [--mode shareable_approved|private_local_backup|authorized_student_subset] [--question-ids id1,id2] [--authorized-student-ids s1,s2]
npm run -s bank:bundle -- verify /path/to/bundle-dir
DATABASE_URL=file:/path/to/empty.db STUDENT_TRACK_MEDIA_ROOT=/path/to/student-media npm run -s bank:bundle -- restore /path/to/bundle-dir
```

`export` 要求目标路径为新路径或空目录（若目标非目录或目录非空直接拒绝，防止与既有私有文件混杂残留）。`export` 支持三种显式模式，默认 `shareable_approved`：仅按来源作用域过滤并导出 `usageScope` 明确核准可分享（`shareable` / `public` / `open_teaching` / `team_shared`）的材料与完全出自核准材料的题目，剥离 `originNote`、`changeNote`、`pagesJson`、`page_raster`、`sessionId`、学生档案、作答与选集，并在清单与回执中附带 `manualReviewNotice`（提示 `shareable_approved` 为作用域过滤而非自动脱敏，外部共享前仍须人工复核 `title`、`description`、`evidence` 等自由文本与资产）；未核准（如 `private_teaching`）条目进入 `heldForManualReview` 并在全部挂起时 fail closed；`private_local_backup` 明确标记为本地私有迁移备份（保留全部本地材料、原始图片、`originNote`、`changeNote` 与 `pagesJson`，剔除学生作答与 `response_crop`）；`authorized_student_subset` 需显式传入 `authorizedStudentIds` 才导出对应授权学生数据。`verify` 核对 `manifest.json` 路径边界、SHA-256 校验和及隐私模式策略违规（`policyViolations`）；`restore` 先执行完整校验，发现缺失、损坏或策略违规时直接列出明细并拒绝写库，校验通过后幂等恢复媒体与数据库记录。

首次整库合并时，在前述 --apply 命令后加 --merge 可保留未拆题材料及原始题目记录。仅在首次迁移阶段使用，不用它同步人工修订。另有 Sprint 0 数据时，先运行 node --import tsx scripts/bank-sprint.ts "$SOURCE_ROOT" 预览，核对后追加 --apply。仅导入已启用且原卷已在 ST 中的记录。

## 旧版 MathType 公式恢复

在 ST 根目录用 Node 24 运行 `node --import tsx scripts/bank-formulas.ts` 预览。只接受本地 SQLite、可信的 DOCX、Python 3.9+ 和 data/tools 下校验过的 Apple Silicon 版 mtef-go。重建来源见 scripts/mtef-go.INFO。二进制不进 Git。

停止其他写入后追加 `--apply`，会在库旁 archives/before-formulas 备份。处理未修订的待修复记录和可逐字段复现的首轮机器草稿，逐题提交。仅公式问题、原文唯一对齐、结构化字段公式全部与原卷预览交叉核对、答案解析齐全的记录才转正。其余仅保存有依据的部分为草稿。原始记录保留。机器核对仅覆盖公式转写，不验证原卷化学结论。仅当修订号为 1、草稿逐字段等于首轮算法输出且能进一步减少占位符时才续写草稿。分式转写为带括号的除法，等号下方条件置于等号后的〔〕内。运行 python3 scripts/test_bank_formulas.py 检查转写规则。
