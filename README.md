# Student Track

高中化学教师 Web 智能学生追踪系统。

[下载 Student Track 1.4.0](https://github.com/theodontino/student-track/releases/tag/v1.4.0) · [安装包与验证说明](docs/release-evidence/1.4.0.md)

**核心工作流**：`家校背景 + 课堂记录 → 教师确认 → 上下文组装 → LLM 反馈草稿 → Excel 导出`

当前开发版本为 **1.4.0**（Zhuiver `MINOR`）。教师可管理课次与检查点、整理课堂材料、复核课后反馈，并按需启用本机助教接口。

从 1.3.1 升级前请备份数据库与媒体，保留可恢复的旧程序。请勿用 1.4.0 降级打开更高版本的数据库。外部助教接口默认关闭，教师控制授权和发送。参阅[兼容性说明](docs/RELEASES.md)与[发行记录](docs/release-evidence/1.4.0.md)。

## 实验性能力：STEP Bridge

Student Track 当前包含实验性的 STEP 人工文件桥和 macOS Full ↔ iPhone STEP 附近直连，用于验证 ST 与 STEP 之间的真实课次、班级花名册和课堂事实流转。该能力**不属于当前稳定产品承诺，也不作为当前 Student Track 的正式跨仓协议交付要求**。

当前直连只在教师明确发送、接收或刷新回执时工作，不做后台同步。ST 把真实课次的学期、班级和稳定授课编号交给 STEP；STEP 完成课堂后沿用同一绑定回传，ST 自动检索目标课次并再次核对稳定 ID、课次编码和花名册。时间线重排不改变稳定授课编号；检查点不占号、不参与 STEP。

当前实验桥只保证当前已验证的 ST + STEP 组合可用；文件头、字段和 adapter 可以随两端数据模型继续调整，旧实验格式不承诺长期兼容。直连使用最小传输账本处理重试、修订和教师确认回执，但仍不建立正式 compatibility matrix。

仍然保持少数硬边界：按稳定 `studentId` 精确匹配；班级和目标课次必须一致；STEP 的确定性课堂事实不由 LLM 改写或补分；模型失败不能阻断教师复核；坐标和触控 UI 数据不得进入 ST；教师确认前不写正式记录。

`Protocol-of-sts` 已退休为只读历史档案，不再作为 STEP 产品实现门禁；历史 RFC 不作为实现蓝图或兼容承诺。当前实验桥由两端产品 Issue 和配对测试维护，本轮实施范围见 GitHub Issue #96，长期跟踪见 #43。

## 快速启动

本项目使用 Node.js 24 LTS 和 npm 11，并且只支持本机 `127.0.0.1` 访问。

```bash
git clone https://github.com/theodontino/student-track.git
cd student-track
npm install
npx prisma migrate deploy # 首次运行及升级执行迁移
# 仅用于空白开发库；实际教学数据和 Windows 离线包禁止运行 db:seed
npm run db:seed
npm run dev              # → http://127.0.0.1:3000
npm run verify:quick
```

给教师安装 Windows 10/11 x64 的 Core 时，优先使用发布者通过钉钉发送的
`StudentTrackCore-Windows-x64-<版本>.zip`：解压后进入 `StudentTrackCore`，双击
`Install-StudentTrackCoreOffline.cmd`。该完整包已经携带 Windows Node、依赖、Prisma 生成物和 Core 生产构建，
安装时不需要访问 GitHub、Node.js 或 npm。

给教师安装 macOS Full 时，使用与目标 Mac 架构一致的
`StudentTrackFull-macOS-<arm64|x64>-<版本>.zip`。解压后双击
`Install-StudentTrackFullOffline.command`；完整包已经携带 Node 24、依赖、Prisma 生成物和 Full
生产构建。macOS ZIP 不是已签名或公证的 `.app`，首次打开可能需要在 Finder 中右键选择“打开”。

Windows 与 macOS 安装后都会在运行目录创建卸载入口。卸载只移除程序、便携 Node 和快捷方式，
保留数据库、LLM 设置、附件、收件箱和备份；再次安装会继续使用原数据库。

源码安装只面向开发者；它需要 Node.js 24 x64 和 npm 11：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Prepare-StudentTrackCore.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Start-StudentTrackCore.ps1
```

该入口把私有数据放在 `%LOCALAPPDATA%\Student Track\`，不会写入测试数据。支持范围、目录布局、
重复准备和升级备份规则见[运维手册](docs/OPERATIONS.md#windows-core-安装与启动)。

## 工程文档

- [领域模型](docs/DOMAIN.md)：系统中的核心概念与统一术语
- [架构设计](docs/ARCHITECTURE.md)：分层、数据流和稳定业务约束
- [运维手册](docs/OPERATIONS.md)：迁移、备份、恢复和发布
- [设计决策](docs/DECISIONS.md)：少量需要长期保留的技术选择
- [隐私方针](docs/PRIVACY.md)：禁止提交内容、开发约束与公开发布检查
- [UX 规范](docs/UX.md)：页面模板、视觉、状态反馈与响应式约束
- [发布与兼容性](docs/RELEASES.md)：当前版本、WCG 配对版本与文档更新规则
- [Agent 业务接口](docs/AGENT_API.md)：启用、操作目录、课后流程与恢复方式
- [参与开发](CONTRIBUTING.md)：Issue 与开发流程
- [AI 规则](AGENTS.md)：AI 修改代码时必须遵守的边界

任务进度、Bug、Feature 和技术债使用 GitHub Issues 跟踪，不写入长期工程文档。

## 技术栈

- **框架**: Next.js 16 (App Router)
- **ORM**: Prisma 7 + libsql (SQLite)
- **LLM**: OpenAI 兼容接口，可保存并切换多个云端或本地 LM Studio 配置
- **测试**: Vitest，包含纯函数、API 与数据库集成测试
- **浏览器回归**: Playwright，使用独立临时数据库和应用副本
- **样式**: Tailwind CSS 4

测试命令会在系统临时目录中创建数据库，不会读写项目的 `dev.db`。

## 功能

| 模块 | 功能 |
|------|------|
| 学生仪表 / 班级仪表 | 学生警告与教师待办、可解释的持续关注和考勤提醒；独立的班级预警与四维概况 |
| 学生档案 | 按学期班级分组/折叠、搜索、学期 active/inactive 名单状态、综合分排序、悬停预览、标签、Excel 名单预览导入和四维平均表现 |
| 手动评分 | 卡片评分、考勤勾选、批量设置、当前标签页草案保留 |
| 课后工作台 | 统一事实录入、命名计划、队列生成、全过程回看、安全修订、教师编辑批准和 Excel 导出 |
| 教学总结 | 按课次或日期汇总确定性教学事实，按需生成教师 AI 解读，并管理可追溯的家校沟通观察 |
| 数据导出 | 6 Sheet Excel：档案/学期班级归属/指标/事件/沟通/考勤，日期范围可恢复 |
| 学期管理 | 学期列表/详情、学期班级创建与编辑、课次创建/删除/排序 |
| 系统中心 | 四套本地配色、LLM 配置、WeCom/FunASR 集成状态、第三方工具入口、数据库备份、操作日志、项目介绍与开源许可 |
| 企微家校 | 阅读第三方工具使用须知后启用；显式扫描 WCG handoff 包及不可变修订、在本机完成提取与 replacement/correction 教师复核，并写回不可变回执 |

## 前端结构

- `src/app/` 只保留路由组合与旧路由重定向。
- `src/features/` 按教学上下文、录入、反馈、评分、报告、学生、课程和系统划分职责。
- `src/components/ui/` 提供轻量设计系统；`src/lib/api-client.ts` 统一 JSON 请求、错误和下载行为。
- 根路径 `/` 默认进入学生仪表；`/dashboard/classes` 展示班级仪表。两个仪表共享当前学期上下文，学生仪表优先展示警告和教师待办。
- 教学上下文使用 `semesterId`、内部 `classId`、兼容班级显示名和 `sessionCode` 查询参数，刷新与工作台跳转后可以恢复。
- 录入、复核、反馈、评分、日报、导出和转写选择会在当前浏览器标签页内自动保留；凭据和未提交的本地文件不会写入恢复存储。
- 课后工作台保持“录入 → 规划 → 生成”三段；三段可随时回看并以 URL 恢复。录入确认后的事实独立保存，规划草稿以命名 FeedbackPlan/Batch 自动保存，生成开始后只能通过新计划修订。
- `/feedback/tools` 提供人工事实、PDF、公共材料、特殊计划、手工批次和活动任务管理，但不再维护第二套反馈步骤或恢复状态。
- 外观提供经典、暮蓝、星云和平衡星云四套配色，默认使用平衡星云；选择只保存在当前浏览器，不写入学生或教学数据。
- `/entry`、`/input`、`/report`、`/settings`、`/system-logs` 和 `/past-overview` 继续作为兼容入口；旧草案和 AI 历史参数分别重定向到 `/review` 与系统中心维护页。

## 许可证

Copyright © 2026 theodontino。

本项目自本次许可证更新起采用 [Apache License, Version 2.0](LICENSE)，SPDX 标识为 `Apache-2.0`。允许使用、修改、分发和商业使用，须遵守许可证规定。

本许可证仅适用于本项目中有权按 Apache-2.0 授权的软件与文档。第三方代码、依赖及其版权、许可和 NOTICE 声明仍适用各自条款；分发安装包或其他制品时须满足相应第三方许可义务。学生数据、聊天记录、录音、运行数据库、日志、导出文件及其他用户内容不因本许可证而获得公开授权。

此前按 AGPL-3.0-only 发布的历史版本及已经授予的许可不受本次变更影响。
