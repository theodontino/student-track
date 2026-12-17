import LocalToolStatusPanel from "@/components/system/LocalToolStatusPanel";
import StepBridgePanel from "@/components/system/StepBridgePanel";
import { PageHeader } from "@/components/ui";
import WeComAccessPanel from "@/features/wecom/WeComAccessPanel";
import { getProductCapabilities } from "@/lib/product-edition";

export default function IntegrationsPanel() {
  const capabilities = getProductCapabilities();
  return <main className="system-integrations-workspace"><PageHeader title="集成与本地工具" description="检查 STEP、WeComCatch、Apple 本机语音识别 及本机依赖，启用可选的本地工具入口。" />{capabilities.stepDirectBridge && <StepBridgePanel />}<LocalToolStatusPanel /><div id="wecom-access" className="system-integration-anchor"><WeComAccessPanel /></div></main>;
}
