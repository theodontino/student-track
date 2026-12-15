import { sha256 } from "@/services/feedback-plan-audit";

export function assertJsonValue(value: unknown): void {
  if (value === null) return;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return;
  if (kind === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite number in canonical JSON");
    return;
  }
  if (kind === "undefined" || kind === "bigint" || kind === "function" || kind === "symbol") {
    throw new Error(`Unsupported canonical JSON value type: ${kind}`);
  }
  if (Array.isArray(value)) {
    for (const item of value) assertJsonValue(item);
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error("Unsupported non-plain object in canonical JSON");
  }
  for (const child of Object.values(value as Record<string, unknown>)) {
    assertJsonValue(child);
  }
}

export function canonicalJson(value: unknown): string {
  assertJsonValue(value);
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}

export function canonicalSha256(value: unknown): string {
  return sha256(canonicalJson(value));
}
