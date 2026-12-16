import { ArrowDown, ArrowUp, X } from "lucide-react";
import { fromPreset, presets, skillIds, type SkillId, type Workflow } from "@/lib/contracts/teaching-skills";

export function stages(value: Workflow): SkillId[] {
  return [value.base, ...(value.chain ?? [])];
}

export function WorkflowChain({ value, onChange }: {
  value: Workflow;
  onChange?: (value: Workflow) => void;
}) {
  const list = stages(value);
  const chain = list.slice(1);
  function update(next: SkillId[]) {
    const lesson = [value.base, ...next].includes("st-lesson-prep")
      ? value.lesson ?? fromPreset("st-lesson-prep").lesson : undefined;
    onChange?.({ ...value, chain: next, lesson });
  }
  function move(index: number, delta: number) {
    const next = [...chain];
    next.splice(index + delta, 0, ...next.splice(index, 1));
    update(next);
  }
  return <div className="skill-chain">
    <h4>执行顺序 · {list.length} 步</h4>
    <ol>{list.map((id, i) => {
      const stage = presets[id];
      return <li key={id}>
        <span>{i + 1}</span>
        <div>
          <b>{stage.name}</b> <small>v{stage.version} {i === 0 && "· 主技能"}</small>
          <small>{stage.output}</small>
        </div>
        {onChange && i > 0 && <div className="skill-order">
          <button type="button" disabled={i === 1} aria-label={"上移" + stage.name}
            onClick={() => move(i - 1, -1)}><ArrowUp size={14} /></button>
          <button type="button" disabled={i === list.length - 1} aria-label={"下移" + stage.name}
            onClick={() => move(i - 1, 1)}><ArrowDown size={14} /></button>
          <button type="button" aria-label={"移除" + stage.name}
            onClick={() => update(chain.filter(k => k !== id))}><X size={14} /></button>
        </div>}
      </li>;
    })}</ol>
    {onChange && <fieldset>
      <legend>选择后续步骤，依次沿用前一步的产物</legend>
      {skillIds.filter(id => id !== value.base).map(id =>
        <label key={id}><input type="checkbox" checked={chain.includes(id)}
          onChange={e => update(e.target.checked ? [...chain,id] : chain.filter(k => k !== id))}/>
          {presets[id].name}
        </label>)}
    </fieldset>}
  </div>;
}
