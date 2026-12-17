# 发布与兼容性

本文件只维护**当前产品版本的跨组件兼容关系和发布边界**。产品版本唯一来源是根 `package.json`；版本历史、Zhuiver 分类理由和每次验证证据保存在 `docs/release-evidence/`、Git tag 与 GitHub Release 中，不在这里重复维护一份时间线。

## 当前发布基线

| 组件 | 版本 | 当前关系 |
|---|---:|---|
| Student Track | 2.0.0-rc.3 | **macOS Full 教学工作台候选，尚未通过发布验收**。在 beta.1 教学节点基线上增加默认关闭的本地 agent 操作面；STEP 实验桥和 WCG no-send 契约保持现有边界。 |
| WCG（WeComCatch GUI） | 0.6.0 | 当前正式 WCG；与 ST 通过 `protocol-st-wcg` 管理的 handoff、receipt、已批准草稿包和只读花名册目录契约协作，并保持 no-send 边界。 |
| STEP | 0.3.2 | 当前对接版本（build 5）。iPhone 版可与 ST 进行实验性附近直连；Android 0.1.0-alpha.1 通过 STEP V1/V2 文件与 ST 协作，尚不支持附近直连。 |

Student Track 与 WCG 的正式业务交付仍以本地文件为主；在线耦合包含 WCG 用户显式刷新时调用 ST 的认证只读花名册 API，以及 beta.2 实验期由 ST 从 WCG 本机回环接口拉取教师已确认的学生照片候选。WCL（WeComCatch Legacy）只保留历史 OpenClaw 能力，不参与当前交付链。

跨仓字段、目录、哈希、错误码、capability、授权、no-send 与兼容矩阵的 canonical 来源是 `theodontino/protocol-st-wcg`。本仓 `docs/contracts/` 只保存同步快照，`WECOM_FILE_HANDOFF.md` 只说明 Student Track 适配行为。

## 当前联合验证边界

- **Student Track Core**：继续阻断全部录音转写与企微/WCG Full 集成；不得因为构建在 Windows 上而意外开放 Full 能力。
- **Student Track Full**：保持 WCG handoff、教师批准和 no-send 草稿边界；受限 Writer 只读取服务端披露输入，legacy 历史计划只读其生成记录且不再继续调用模型。
- **离线交付**：Windows Core 与 macOS Full 安装包不携带教学数据；卸载保留数据库和运行目录。macOS ZIP 在签名与公证完成前不称为 `.app` 正式安装包。
- **WCG**：联合验证聚焦 handoff 谱系、已批准反馈草稿不发送填入、会话定位、输入框安全复核和协议兼容性；WCG 自身 SwiftUI / FastAPI / Accessibility 内部接口不属于 ST 协议快照。

当前 Student Track 版本的完整发布证据必须存在于 `docs/release-evidence/<package version>.md`，并通过发布记录检查器；本文件不复制 CI job 数量、运行 URL 或一次性验收状态。

## STEP Bridge 的发布边界

ST ↔ STEP 当前桥接是 `experimental`，不属于 Student Track 当前稳定产品承诺，也不作为正式协议交付条件。现阶段只保证当前已验证的 ST + STEP 组合；实验文件格式可以随两端数据模型调整，旧实验格式不承诺长期兼容。

当前开发线与 STEP 0.3.2 的 iPhone 实验性附近直连保持兼容；联合真机验收尚未完成。传输只由教师显式触发，不在后台轮询或同步；ST Web 仍只监听 `127.0.0.1`，原生宿主负责 Bonjour、TLS、配对和局域网连接。Android 0.1.0-alpha.1、Windows Core、非 macOS 环境以及任一端直连不可用时继续使用人工花名册 JSON 与 STEP V1/V2 文本。

ST 与 STEP 的正式协议治理入口仍为 `theodontino/Protocol-of-sts`。当前附近直连和媒体字段继续作为两端开发线中的实验桥，不将历史延期 RFC 当作实现蓝图或兼容承诺；形成正式兼容承诺前仍须在协议仓库收敛范围。

当前开发组合已接通实验媒体通道：STEP 0.3.2 只采集、传输录音和照片并长期保存已接收头像；ST 按课次长期归档录音、负责转写和待复核教学事实，也维护学生照片版本主档。WCG 只把教师明确选择的企微缓存图片放入本机候选队列，ST 主动拉取后再次复核并把当前头像增量下发 STEP。媒体档案随数据库备份一起校验和恢复。自动后台同步、照片自动匹配、正式跨版本兼容和联合真机验收仍不在当前声明内；见产品 Issue #111、WCG Issue #22 与 `protocol-st-wcg` Issue #2。

实验期仍保持稳定安全边界：`studentId` 精确匹配、班级和目标课次一致、确定性课堂事实不由 LLM 改写或补分、模型失败不阻断教师复核、坐标和触控 UI 数据不进入 ST、教师确认前不写正式记录。

## 发布门禁

Student Track 的验证按影响范围分为 L0–L3。发布候选按 L3 运行当前实际支持的完整矩阵；所有 `verify:*` 命令自动确认真实 SQLite 主文件与 WAL 的 size、mtime、SHA-256 未变化。

CI 分别记录当前候选 `HEAD_SHA` 与最近完成产品验证的 `PRODUCT_VERIFIED_SHA`。只有后续累计改动严格属于 L0 且当前文档 gate 通过时，才允许继承产品证据；版本、产品、构建、平台、数据库或协议输入变化时必须重新完成对应验证。

人工冒烟只由相关边界变化触发，例如 WCG Accessibility/草稿填入、破坏性 migration、安装签名或进程托管。已经通过且输入未变化的范围不重复验收。

## 发布时的文档检查

每次发布至少确认：

- 根 `README.md` 展示的当前版本与 `package.json` 一致；
- 本文件的 Student Track 当前版本与 `package.json` 一致；
- `docs/release-evidence/<version>.md` 存在并记录该版本的 Zhuiver 与验证证据；
- `docs/WECOM_FILE_HANDOFF.md` 只描述 ST 适配行为，不重新声明协议或产品配对版本；
- `docs/ARCHITECTURE.md`、`docs/DOMAIN.md`、`docs/OPERATIONS.md` 仍与当前运行链路一致；
- 自动生成的路由和 Schema 文档没有漂移。

接口、已接受协议或数据迁移发生不兼容变化时，先更新 canonical 契约和测试，再发布实现。
