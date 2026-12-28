export type StepBridgeHostPhase = "idle" | "ready" | "pairing" | "error";
export type StepBridgeLocalNetworkState = "unknown" | "ready" | "denied";

export interface StepBridgeHostReport {
  phase: StepBridgeHostPhase;
  paired: boolean;
  pairingCode?: string;
  pairId?: string;
  localNetwork: StepBridgeLocalNetworkState;
  errorCode?: string;
}

interface StepBridgeRuntimeState {
  receiveEnabled: boolean;
  pairingVersion: number;
  cancelPairingVersion: number;
  forgetPairingVersion: number;
  hostReport: StepBridgeHostReport | null;
  hostReportedAt: number;
}

const globalState = globalThis as typeof globalThis & {
  __studentTrackStepBridgeRuntime?: StepBridgeRuntimeState;
};

function state() {
  globalState.__studentTrackStepBridgeRuntime ??= {
    receiveEnabled: false,
    pairingVersion: 0,
    cancelPairingVersion: 0,
    forgetPairingVersion: 0,
    hostReport: null,
    hostReportedAt: 0,
  };
  return globalState.__studentTrackStepBridgeRuntime;
}

export function getStepBridgeControlState() {
  const current = state();
  return {
    receiveEnabled: current.receiveEnabled,
    pairingVersion: current.pairingVersion,
    cancelPairingVersion: current.cancelPairingVersion,
    forgetPairingVersion: current.forgetPairingVersion,
  };
}

export function updateStepBridgeHostReport(report: StepBridgeHostReport) {
  const current = state();
  current.hostReport = report;
  current.hostReportedAt = Date.now();
}

export function stepBridgeRuntimeStatus(now = Date.now()) {
  const current = state();
  const hostAvailable = Boolean(current.hostReport) && now - current.hostReportedAt <= 5_000;
  return {
    hostAvailable,
    receiveEnabled: current.receiveEnabled,
    host: hostAvailable ? current.hostReport : null,
  };
}

export function applyStepBridgeControlAction(input:
  | { action: "start_pairing" }
  | { action: "cancel_pairing" }
  | { action: "forget_pairing" }
  | { action: "set_receive"; enabled: boolean }
) {
  const current = state();
  if (input.action === "start_pairing") current.pairingVersion += 1;
  if (input.action === "cancel_pairing") current.cancelPairingVersion += 1;
  if (input.action === "forget_pairing") current.forgetPairingVersion += 1;
  if (input.action === "set_receive") current.receiveEnabled = input.enabled;
  return getStepBridgeControlState();
}

export function resetStepBridgeRuntimeStateForTests() {
  delete globalState.__studentTrackStepBridgeRuntime;
}
