import { DIM_CONFIG } from "@/lib/constants";
import { disabledDimensions, usesAttendance } from "@/lib/session-semantics";
import type { CardScore, SessionInfo } from "@/lib/types";
import { isQuickScoreCardReadOnly, quickScoreChanges, type OriginalScore } from "./score-changes";

interface Props {
  cards: CardScore[];
  originals: Map<string, OriginalScore>;
  genders: Map<string, string>;
  session?: SessionInfo | null;
  onScore: (index: number, dimension: "A" | "B" | "C", value: number | null) => void;
  onPresent: (index: number) => void;
  onNote: (index: number, note: string) => void;
}

export default function StudentScoreGrid({ cards, originals, genders, session, onScore, onPresent, onNote }: Props) {
  const disabled = disabledDimensions(session);
  const attendanceEnabled = usesAttendance(session);
  const descriptors = typeof session?.metricDescriptors === "string"
    ? JSON.parse(session.metricDescriptors) as Partial<Record<"A" | "B" | "C" | "D", string>>
    : session?.metricDescriptors ?? {};
  return (
    <div className="quick-score-grid">
      {cards.map((card, index) => {
        const changes = quickScoreChanges(card, originals.get(card.studentId));
        const changed = Object.keys(changes).length > 0;
        const readOnly = isQuickScoreCardReadOnly(card);
        return (
          <article key={card.studentId} className={`quick-score-card ${changed ? "is-changed" : ""} ${card.present === false ? "is-absent" : ""}`}>
            <header>
              <div className={`quick-score-card__avatar ${genders.get(card.studentId) === "男" ? "is-male" : "is-female"}`} aria-hidden="true">{card.studentName[0]}</div>
              <span className="quick-score-card__name">{card.studentName}</span>
              {readOnly && <small>历史记录 · 只读</small>}
              {readOnly ? <span className="quick-score-attendance is-unrecorded" aria-label="考勤不适用">N/A</span> : attendanceEnabled ? (
                <button type="button" onClick={() => onPresent(index)} title={card.present === null ? "点击标记出勤" : card.present ? "点击标记缺勤" : "点击标记出勤"} className={`quick-score-attendance ${card.present === true ? "is-present" : card.present === false ? "is-absent" : "is-unrecorded"}`}>
                  {card.present === null ? "未录入" : card.present ? "✓ 到" : "✕ 缺"}
                </button>
              ) : <span className="quick-score-attendance is-unrecorded" aria-label="考勤不适用">N/A</span>}
            </header>
            <div className="quick-score-card__dimensions">
              {DIM_CONFIG.map((dimension) => {
                const score = card[`score${dimension.key}` as keyof CardScore] as number | null;
                const isDisabled = disabled.includes(dimension.key);
                const derived = dimension.key === "A" && Boolean(card.assessmentStatus);
                return (
                  <div key={dimension.key} className="quick-score-card__dimension">
                    <span>{descriptors[dimension.key] || dimension.label}</span>
                    <output className="col-start-1 row-start-2 text-[0.65rem] text-gray-500" aria-label={`${card.studentName} ${dimension.key} 当前分数`}>
                      {isDisabled ? "N/A" : score === null ? "未录入" : score}{!isDisabled && `score${dimension.key}` in changes ? " · 已修改" : ""}
                    </output>
                    {derived && !isDisabled && !readOnly && <small>由原始成绩与状态决定，请在“录入原始成绩”中修改。</small>}
                    {!isDisabled && !derived && !readOnly && <div className="col-start-2 row-start-1 row-span-2">
                      {[0, 1, 2, 3, 4, 5].map((value) => (
                        <button
                          key={value}
                          type="button"
                          data-score={value}
                          onClick={() => onScore(index, dimension.key, value)}
                          className={`quick-score-card__value ${value === score ? "scale-110 is-selected" : ""}`}
                        >
                          {value}
                        </button>
                      ))}
                      <button type="button" data-score="clear" onClick={() => onScore(index, dimension.key, null)} className={`quick-score-card__value quick-score-card__clear ${score === null ? "scale-110 is-selected" : ""}`}>
                        清空
                      </button>
                    </div>}
                  </div>
                );
              })}
            </div>
            <div className="quick-score-card__note">
              {readOnly ? <span aria-label="备注不可编辑">不可编辑</span> : card.note.length > 0 ? (
                <textarea aria-label={`${card.studentName}备注`} value={card.note} onChange={(event) => onNote(index, event.target.value)} rows={2} placeholder="备注" />
              ) : (
                <button type="button" onClick={() => onNote(index, " ")}>+ 添加备注</button>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
