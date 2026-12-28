# Student Track

高中化学教师的本机教学工作台。把一次课的考勤、评分和课堂观察放在一起，课后按学生核对反馈草稿，确认后导出 Excel。下次上课前，可以从学生档案回看上次的表现和待跟进事项。

[下载 1.4.0](https://github.com/theodontino/student-track/releases/tag/v1.4.0) · [历次更新](https://github.com/theodontino/student-track/releases) · [安装与备份](docs/OPERATIONS.md) · [助教接入](docs/AGENT_API.md)

## 下载与安装

第一次安装，按电脑型号下载下面的 ZIP。两个包都自带运行环境，解压后即可离线安装，无需另装 Node.js。

| 电脑 | 下载 | 解压后双击 | 日常启动 |
| --- | --- | --- | --- |
| Apple 芯片 Mac | [macOS Full · arm64](https://github.com/theodontino/student-track/releases/download/v1.4.0/StudentTrackFull-macOS-arm64-1.4.0.zip) | `Install-StudentTrackFullOffline.command` | 桌面的 `Student Track Full.command` |
| Windows 10 / 11，64 位 x64 | [Windows Core · x64](https://github.com/theodontino/student-track/releases/download/v1.4.0/StudentTrackCore-Windows-x64-1.4.0.zip) | 进入 `StudentTrackCore`，运行 `Install-StudentTrackCoreOffline.cmd` | 桌面的 **Student Track Core** |

- 启动后保留启动窗口，在本机浏览器打开 `http://127.0.0.1:3000`。程序和教学数据保存在这台电脑上。
- macOS Full 提供录音转写和企微资料交接，Windows Core 不包含这两项功能。
- Mac 包尚未签名或公证。可在安装前比对 [SHA-256 校验值](https://github.com/theodontino/student-track/releases/download/v1.4.0/SHA256SUMS.txt)。发布页单列的 Windows 脚本用于联网安装，离线安装只需表中的 ZIP。
- **从 1.3.1 升级**，先备份旧程序、数据库、附件和媒体，再关闭启动窗口。使用离线包的老师可通过随程序提供的卸载入口保留数据，再安装新版。不要用旧程序打开升级后的数据库。[备份与恢复](docs/OPERATIONS.md#备份)

## 用第一节课熟悉工作台

1. **建班和导入名单**　在「学期 / 课次」建立学期、班级和课次。在「学生档案」预览 Excel 名单，核对班级和学生后导入。
2. **记录课堂**　在「手动评分」选择班级和课次，记录出勤和各项表现。没采集到的分数可以留空。只有学生实际得了零分时才填 0。
3. **整理反馈**　打开「课后工作台」，核对本节共同内容和学生个人记录，选定反馈对象并保存计划。需要生成草稿时先配置模型或接入助教。教师可以逐人修改、批准，再导出 Excel。
4. **接着跟进**　在「反馈历史」找回上次的反馈，在「学生仪表」查看待办和提醒。要比较全班情况，打开「班级仪表」。

## 1.4.0 有哪些变化

比如，你想在两节课之间补记一次小测，又不想让后面的授课编号全部变化。

- **单独记录检查点**　把小测记作教学检查点，保留测评结果，不增加正常授课次数，也不计入课堂考勤分母。
- **重排课次时保留授课编号**　调整时间线后，仍可按原来的授课编号核对课堂记录。检查点不占用授课编号。
- **课后工作可以交接**　开启本机助教接口后，授权助教可以查找课次、整理材料、接续反馈计划。教师仍能回到原计划核对和修改。

[查看版本兼容性](docs/RELEASES.md) · [查看安装包来源和验证范围](docs/release-evidence/1.4.0.md)

## 数据与可选功能

**先确认数据交给谁。** 本机助教接口默认关闭。使用云端模型或外部助教时，所选教学材料和学生记录可能离开本机。启用前请核对服务提供方、授权范围和本次需要的资料。教师掌握审批和发送决定。[隐私说明](docs/PRIVACY.md)

- **课堂与家校**　「教学总结」按课次或日期汇总课堂事实。「数据导出」可导出学生档案、班级归属、评分、事件、沟通与考勤。企微资料可通过 WCG 交接，教师在工作台复核。
- **STEP 课堂采集**　可手动交接名册和课堂文件。macOS Full 与 iPhone 的附近直连仍为试验功能，需要教师主动发送和接收。请核对班级、课次与学生身份，确认后再写入课堂记录。支持范围见[配对说明](docs/RELEASES.md)。

<details>
<summary><strong>开发者入口 · 从源码启动</strong></summary>

当前开发版本为 **1.4.0**（Zhuiver `MINOR`）。在独立目录准备 Node.js 24 LTS 和 npm 11。下例使用 Bash 或 zsh，Windows 开发者可查看[源码安装步骤](docs/OPERATIONS.md#已有源码和-nodejs-的安装方式)。以下命令用于新建开发环境。运行数据库迁移前，确认 `.env` 中的 `DATABASE_URL` 指向开发库。

```bash
git clone https://github.com/theodontino/student-track.git
cd student-track
npm ci
cp -n .env.example .env
npx prisma generate
npx prisma migrate deploy
npm run dev
```

默认地址为 `http://127.0.0.1:3000`。如有服务正在运行，使用空闲端口，例如 `npm run dev -- --port 3100`。仅在新建的空白演示库上使用 `npm run db:seed`。正式教学库不要执行此命令。

日常检查运行 `npm run verify:quick`。安装脚本、数据目录和恢复步骤见[运维手册](docs/OPERATIONS.md)。

</details>

[文档索引](docs/README.md) · [架构设计](docs/ARCHITECTURE.md) · [参与开发](CONTRIBUTING.md) · [开发规则](AGENTS.md)

## 许可证

Copyright © 2026 theodontino。

本项目自本次许可证更新起采用 [Apache License, Version 2.0](LICENSE)，SPDX 标识为 `Apache-2.0`。允许使用、修改、分发和商业使用，须遵守许可证规定。

本许可证仅适用于本项目中有权按 Apache-2.0 授权的软件与文档。第三方代码、依赖及其版权、许可和 NOTICE 声明仍适用各自条款；分发安装包或其他制品时须满足相应第三方许可义务。学生数据、聊天记录、录音、运行数据库、日志、导出文件及其他用户内容不因本许可证而获得公开授权。

此前按 AGPL-3.0-only 发布的历史版本及已经授予的许可不受本次变更影响。
