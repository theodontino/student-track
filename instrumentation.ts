import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async () => {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ recordDiagnosticFailure }, { createDiagnosticId }] = await Promise.all([
      import("@/lib/diagnostics"),
      import("@/lib/api-error-core"),
    ]);
    await recordDiagnosticFailure({
      diagnosticId: createDiagnosticId(),
      source: "server.unhandled",
      status: 500,
      code: "unhandled_server_error",
      retryable: false,
    });
  }
};

// Keep scheduler dependencies out of the Edge compilation (SQLite, native media).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build" || !process.env.DATABASE_URL ||
        process.env.STUDENT_TRACK_RESET_SCHEDULER !== "1") return;
    const { prisma } = await import("@/lib/prisma");
    const { runDueResets } = await import("@/services/evaluation/reset-scheduler");
    const tick = async () => {
      try { await runDueResets(prisma); }
      catch { console.warn("自动清算检查失败，稍后重试"); }
      finally { setTimeout(tick, 60000).unref(); }
    };
    void tick();
  }
}
