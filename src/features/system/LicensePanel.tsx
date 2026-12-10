import { readFile } from "node:fs/promises";
import path from "node:path";
import { Badge, PageHeader, Section, StatusBanner } from "@/components/ui";

export default async function LicensePanel() {
  const licenseText = await readFile(path.join(process.cwd(), "LICENSE"), "utf8");
  return <main className="system-license-workspace">
    <PageHeader title="开源许可" description="Student Track 的软件许可与数据边界。" actions={<Badge tone="info">Apache-2.0</Badge>} />
    <StatusBanner tone="warning">许可证只覆盖本项目有权授权的软件和文档；第三方组件遵循各自许可，不授予任何学生数据、聊天记录、音频、日志或导出内容的公开权限。</StatusBanner>
    <Section title="Apache License, Version 2.0" description="以下文本直接读取项目根目录的 LICENSE 文件。">
      <pre className="system-license-text">{licenseText}</pre>
    </Section>
  </main>;
}
