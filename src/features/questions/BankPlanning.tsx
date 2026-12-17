"use client";
import { useState } from "react";
import type { PickedPaperQuestion } from "./IndependentPaperPanel";
import type { compareBudget, suggestions } from "@/services/bank-planning";
import { requestJson } from "@/lib/api-client";
import { dimensions } from "@/lib/contracts/question-network";
import css from "./QuestionNetwork.module.css";

type Inputs = { items: PickedPaperQuestion[]; refresh: () => void };
type Suggest = Awaited<ReturnType<typeof suggestions>>;
type Plan = Awaited<ReturnType<typeof compareBudget>>;
function Planning({ items, refresh }: Inputs) {
  const [ideas, show] = useState<Suggest>(),
    [plan, result] = useState<Plan>(),
    [message, say] = useState(""),
    [busy, wait] = useState(false);
  async function perform(task: () => Promise<void>) {
    wait(true);
    say("");
    try {
      await task();
    } catch (e) {
      say(e instanceof Error ? e.message : "无法执行");
    } finally {
      wait(false);
    }
  }
  const pins = items.map(({ questionId, versionId }) => ({
    questionId,
    versionId,
  }));
  const api = "/api/questions/network";
  return (
    <details className={css.net}>
      <summary>题篮研究 · 批量标注与课时取舍（{items.length} 题）</summary>
      <p className={css.note}>
        按题篮顺序，规则提取的候选仅供逐条校准。未选中的内容不保存。
      </p>
      <button
        disabled={busy}
        onClick={() =>
          perform(async () =>
            show(
              await requestJson<Suggest>(api, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "suggest", items: pins }),
              }),
            ),
          )
        }
      >
        提取候选标注
      </button>
      {ideas &&
        (!ideas.length ? (
          <p>没有新的规则候选。</p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              (
                e.currentTarget.elements.namedItem("secret") as HTMLInputElement
              ).value = "";
              void perform(async () => {
                const accepted = ideas.flatMap((i, n) =>
                  form.has("ok" + n)
                    ? [
                        {
                          questionId: i.questionId,
                          versionId: i.versionId,
                          original: i.original,
                          tag: form.get("tag" + n),
                          evidence: i.evidence,
                          dimension: i.dimension,
                        },
                      ]
                    : [],
                );
                if (!accepted.length) throw new Error("请勾选已核实的标注");
                const d = await requestJson<{ count: number }>(api, {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "x-st-teacher-confirmation": String(form.get("secret")),
                  },
                  body: JSON.stringify({
                    action: "calibrate",
                    items: accepted,
                  }),
                });
                say("已保存 " + d.count + " 项教师标注");
                show(undefined);
                result(undefined);
                refresh();
              });
            }}
          >
            <div className={css.scroll}>
              {ideas.map((i, n) => (
                <div className={css.row} key={n}>
                  <label>
                    <input name={"ok" + n} type="checkbox" /> 第{i.index + 1}题
                    · {dimensions[i.dimension]}
                  </label>
                  <input name={"tag" + n} defaultValue={i.tag} />
                  <small>依据「{i.evidence}」</small>
                </div>
              ))}
            </div>
            <div className={css.row}>
              <input
                type="password"
                required
                name="secret"
                placeholder="教师确认口令"
                autoComplete="off"
              />
              <button disabled={busy}>只确认勾选项</button>
            </div>
          </form>
        ))}
      <form
        onChange={() => result(undefined)}
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          void perform(async () => {
            const scope = {
              minutes: Number(form.get("total")),
              reserved: Number(form.get("reserved")),
              covered: String(form.get("covered"))
                .split(/[,，、]/)
                .map((t) => t.trim())
                .filter(Boolean),
              items: pins.map((p, n) => ({
                ...p,
                minutes: Number(form.get("m" + n)),
                practiceMinutes: Number(form.get("practice" + n)),
                followupMinutes: Number(form.get("follow" + n)),
                locked: form.has("l" + n),
              })),
            };
            result(
              await requestJson<Plan>(api, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "budget", ...scope }),
              }),
            );
          });
        }}
      >
        <div className={css.row}>
          <label>
            总课时（分钟）
            <input
              type="number"
              min={1}
              max={480}
              name="total"
              defaultValue={120}
              required
            />
          </label>
          <label>
            预留巡堂及其他环节
            <input
              type="number"
              min={0}
              name="reserved"
              defaultValue={20}
              required
            />
          </label>
          <input name="covered" placeholder="已学先备，以逗号分隔" />
        </div>
        <div className={css.scroll}>
          <table>
            <thead>
              <tr>
                <th>题目</th>
                <th>总分钟 / 其中独练 / 合讲时补讲</th>
                <th>保留</th>
                <th>核对建议</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, n) => {
                const r = plan?.rows[n];
                return (
                  <tr key={item.questionId}>
                    <td>
                      {n + 1}. {item.stem.slice(0, 18)}
                    </td>
                    <td>
                      <input
                        type="number"
                        required
                        name={"m" + n}
                        min={1}
                        max={240}
                        defaultValue={5}
                      />
                      <input
                        aria-label="其中独练分钟"
                        type="number"
                        min={0}
                        name={"practice" + n}
                        defaultValue={1}
                      />
                      <input
                        aria-label="合讲时补讲分钟"
                        type="number"
                        min={0}
                        name={"follow" + n}
                        defaultValue={1}
                      />
                    </td>
                    <td>
                      <input type="checkbox" name={"l" + n} />
                    </td>
                    <td>
                      {r
                        ? r.reason +
                          (r.compareWith
                            ? " · 对照第" + r.compareWith + "题"
                            : "")
                        : "—"}
                      {r && !r.blocked && r.unique.length > 0 && (
                        <small> · 独有考法 {r.unique.join("、")}</small>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <button disabled={busy}>比较课时方案</button>{" "}
        <small>每题默认 5 分钟，按实际情况调整。</small>
        {plan && (
          <p>
            可用 {plan.available} 分 · 原定 {plan.total} 分 · 合讲后估计{" "}
            {plan.remaining} 分 · 仍超 {plan.over} 分<br />
            {plan.basis}
          </p>
        )}
      </form>
      <p role="status">{message}</p>
    </details>
  );
}
export function BankPlanning(props: Inputs) {
  return props.items.length ? (
    <Planning
      {...props}
      key={JSON.stringify(props.items.map((i) => i.versionId))}
    />
  ) : null;
}
