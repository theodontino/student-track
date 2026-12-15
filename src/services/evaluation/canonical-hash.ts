import { sha256 } from "@/services/feedback-plan-audit";

export function canonicalJson(value: unknown): string {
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
