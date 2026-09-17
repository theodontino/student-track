import { ServiceError } from "@/services/service-error";

export const STEP_BRIDGE_HOST_TOKEN_HEADER = "x-student-track-step-bridge-token";

export function assertStepBridgeHostRequest(request: Request) {
  const expected = process.env.STUDENT_TRACK_STEP_BRIDGE_TOKEN?.trim();
  if (!expected) throw new ServiceError("STEP 直连宿主尚未启动", 503);
  if (request.headers.get(STEP_BRIDGE_HOST_TOKEN_HEADER) !== expected) {
    throw new ServiceError("STEP 直连宿主授权无效", 401);
  }
}
