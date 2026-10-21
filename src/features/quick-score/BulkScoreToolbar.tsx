import { Badge, Toolbar } from "@/components/ui";
import { DIM_CONFIG } from "@/lib/constants";
import { disabledDimensions } from "@/lib/session-semantics";
import type { CardScore } from "@/lib/types";
import type { SessionInfo } from "@/lib/types";

export default function BulkScoreToolbar({ cards, changedCount, absentCount, session, onSet }: { cards: CardScore[]; changedCount: number; absentCount: number; session?: SessionInfo | null; onSet: (dimension: "A" | "B" | "C", value: number | null) => void }) {
  const disabled = disabledDimensions(session);
  const readOnlyCount = cards.filter((card) => card.editable === false).length;
  const noEditableCards = readOnlyCount === cards.length;
  const descriptors = typeof session?.metricDescriptors === "string"
    ? JSON.parse(session.metricDescriptors) as Partial<Record<"A" | "B" | "C" | "D", string>>
    : session?.metricDescriptors ?? {};
  return (
    <Toolbar className="quick-score-bulk">
      <div className="quick-score-bulk__title">
        <strong>批量设置</strong>
        <span>整班统一调整后，仍可单独修改学生。</span>
        {readOnlyCount > 0 && <small>历史记录学生只读，不参与批量调整。</small>}
        {cards.some((card) => card.assessmentStatus) && <small>原始成绩对应的 A 不参与批量改分，请使用原始成绩入口。</small>}
      </div>
      <div className="quick-score-bulk__dimensions">
        {DIM_CONFIG.map((dimension) => (
          <div key={dimension.key} className="quick-score-bulk__dimension">
            <span>{descriptors[dimension.key] || dimension.label}</span>
            {disabled.includes(dimension.key) ? <span className="text-xs text-gray-400">N/A</span> : <div>{[0, 1, 2, 3, 4, 5].map((score) => (
              <button key={score} type="button" disabled={noEditableCards} onClick={() => onSet(dimension.key, score)} className={`quick-score-value quick-score-value--${score}`}>{score}</button>
            ))}<button type="button" disabled={noEditableCards} onClick={() => onSet(dimension.key, null)} className="quick-score-value quick-score-value--clear">清空</button></div>}
          </div>
        ))}
      </div>
      <div className="quick-score-bulk__status">
        <Badge tone={changedCount > 0 ? "info" : "neutral"}>已修改 {changedCount}/{cards.length} 人</Badge>
        {absentCount > 0 && <Badge tone="danger">{absentCount} 人缺勤</Badge>}
      </div>
    </Toolbar>
  );
}
