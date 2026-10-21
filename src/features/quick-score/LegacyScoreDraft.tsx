import { metricEnabled, usesAttendance } from "@/lib/session-semantics";
import type { CardScore, SessionInfo } from "@/lib/types";
import { isQuickScoreCardReadOnly, SCORE_FIELDS, type ScoreField } from "./score-changes";

const labels: Record<ScoreField, string> = { scoreA: "A", scoreB: "B", scoreC: "C", present: "考勤", note: "备注" };

export function LegacyScoreDraft({ cards, currentCards, session, onRestore, onDismiss }: {
  cards: CardScore[];
  currentCards: CardScore[];
  session?: SessionInfo | null;
  onRestore: (studentId: string, field: ScoreField) => void;
  onDismiss: () => void;
}) {
  if (cards.length === 0) return null;
  return (
    <details className="rounded-lg border p-3 my-3">
      <summary>旧版草稿（未自动恢复）</summary>
      <p>当前显示的是最新评分。旧草稿没有记录修改了哪些维度，请只恢复你需要的字段。</p>
      {cards.map((card) => (
        <div key={card.studentId} className="my-2 flex flex-wrap items-center gap-2">
          <strong>{card.studentName}</strong>{isQuickScoreCardReadOnly(card) && <small>历史记录 · 只读</small>}
          {SCORE_FIELDS.map((field) => {
            const value = field === "present"
              ? card.present === null ? "未录入" : card.present ? "出勤" : "缺勤"
              : field === "note" ? card.note : card[field] === null ? "未录入" : String(card[field]);
            if (field === "note" && !value.trim()) return null;
            const unavailable = field === "scoreA" ? !metricEnabled(session, "A")
              : field === "scoreB" ? !metricEnabled(session, "B")
                : field === "scoreC" ? !metricEnabled(session, "C")
                  : field === "present" ? !usesAttendance(session) : false;
            const current = currentCards.find((item) => item.studentId === card.studentId);
            return (
              <button key={field} type="button" className="rounded border px-2 py-1"
                disabled={unavailable || !current || isQuickScoreCardReadOnly(current)}
                aria-label={`恢复${card.studentName}的${labels[field]}为${value}`}
                onClick={() => onRestore(card.studentId, field)}>
                恢复 {labels[field]}：{value}
              </button>
            );
          })}
        </div>
      ))}
      <button type="button" onClick={onDismiss}>不再保留这份旧草稿</button>
    </details>
  );
}
