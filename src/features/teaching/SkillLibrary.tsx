"use client";
import {useEffect,useState} from "react";
import {Copy,Files,History,Library,Plus,BookOpen} from "lucide-react";
import {requestJson} from "@/lib/api-client";
import {methods,presets,skillIds,fromPreset,workflowSchema,transferSchema,type Workflow,type RegisteredSkill} from "@/lib/contracts/teaching-skills";
import type {LessonPrepSessionOption} from "@/features/b4-ui/B4LessonPrepSlice";
import "./SkillLibrary.css";

const endpoint="/api/teaching/skills";
const fields=["name","input","steps","output"] as const;
const labels={name:"流程名称",input:"需要的输入",steps:"工作步骤",output:"交付成果"};
type Draft={id:string;revision:number;value:Workflow};

function display(w:Workflow,key:keyof Workflow){
  if(key==="enabled")return w.enabled?"启用":"停用";
  if(key==="lesson")return w.lesson?`${w.lesson.minutes} 分钟 · 巡堂 ${w.lesson.walk} 分钟 · ${w.lesson.restrictions}`:"无";
  return w[key]??"无";
}

export function SkillLibrary({semesterId,classId,sessions,initialSession,fixedSession,selectionId,budget}:{
  semesterId:string;classId:string;sessions:readonly LessonPrepSessionOption[];initialSession:string|null;fixedSession?:boolean;selectionId?:string;budget?:{minutes:number;walkMinutes:number};
}){
  const [mine,setMine]=useState<RegisteredSkill[]>([]);
  const [active,pick]=useState<string>("st-lesson-prep");
  const [old,compare]=useState<number>();
  const [draft,edit]=useState<Draft>();
  const [chosen,choose]=useState(initialSession??"");
  const session=fixedSession?initialSession:chosen;
  const [note,setNote]=useState("");
  const [loading,load]=useState(true);
  const [busy,setBusy]=useState(false);
  const [notice,notify]=useState("");
  const [failure,fail]=useState("");
  const [retry,retryLoad]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    requestJson<RegisteredSkill[]>(endpoint,{signal:controller.signal}).then(rows=>{
      if(!controller.signal.aborted){setMine(rows);fail("")}
    }).catch(()=>{if(!controller.signal.aborted)fail("个人流程加载失败")})
      .finally(()=>{if(!controller.signal.aborted)load(false)});
    return ()=>controller.abort();
  },[retry]);
  const entry=mine.find(s=>s.id===active);
  const latest=entry?.history[0];
  const previous=entry?.history.find(s=>s.revision===old);
  const value=latest??fromPreset(skillIds.find(k=>k===active)??"st-lesson-prep");
  const skill=presets[value.base];
  const lesson=sessions.find(s=>s.id===session);
  const stale=skill.version!==value.baseVersion;
  const scope={semesterId,classId,...(selectionId?{selectionId}:{}),...(lesson?{sessionId:lesson.id,sessionCode:lesson.code}:{})};
  const task=[
    "使用 "+value.base+" v"+skill.version+" 执行「"+value.name+"」"+(latest?" r"+latest.revision:"")+"。只用已授权的 ST MCP。",
    "范围 "+JSON.stringify(scope),
    value.method?"参考教学方法 "+value.method+"。如无已确认的定义，先询问我，不自行推测。":"",
    value.lesson?`默认课长 ${value.lesson.minutes} 分钟，内含巡堂 ${value.lesson.walk} 分钟。选题限制：${value.lesson.restrictions||"按本班已确认进度"}。本次教师明确调整时间时重新校验总预算。`:"",
    "输入要求："+value.input,"步骤："+value.steps,"交付："+value.output,
    budget&&value.lesson?`本课实际预算优先：总计 ${budget.minutes} 分钟，其中巡堂 ${budget.walkMinutes} 分钟。`:"",
    note.trim()?"本次要求："+note.trim():"",
    "允许的业务操作："+skill.tools.join("、")+"。可先用目录及只读名册、课次查询核对范围。",
    "确认点："+skill.gate+" 只做研究和候选，禁止正式写入、代批、发送、跨库或调用外部脚本。缺工具请明确标记。"
  ].filter(Boolean).join("\n");
  function select(id:string){pick(id);compare(undefined);notify("");setNote("")}
  function begin(source:Workflow,copy:boolean){
    notify("");
    const {name,base,method,input,steps,output,enabled,lesson}=source;
    edit({id:copy?crypto.randomUUID():active,revision:copy?0:latest!.revision,
      value:{name:copy?name+" · 我的流程":name,base,method,input,steps,output,enabled,lesson,baseVersion:presets[base].version}});
  }
  async function importFile(file:File){
    try{
      if(file.size>64000)throw Error();
      const {workflow}=transferSchema.parse(JSON.parse(await file.text()));
      if(workflow.baseVersion!==presets[workflow.base].version)throw Error();
      edit({id:crypto.randomUUID(),revision:0,value:{...workflow,enabled:false}});
      notify("导入预览 · 默认为停用，请逐项核对文本后保存。");
    }catch{notify("文件无效、超过 64 KB 或基础技能版本不匹配。仅支持 ST 流程 JSON。")}
  }
  function download(){
    if(!latest)return;
    const {name,base,method,input,steps,output,enabled,lesson,baseVersion}=latest;
    const data=transferSchema.parse({format:"st-workflow-v1",workflow:{name,base,method,input,steps,output,enabled,lesson,baseVersion}});
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
    const a=document.createElement("a");a.href=url;a.download=value.base+"-r"+latest.revision+".json";a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function save(form:HTMLFormElement){
    if(!draft||busy)return;
    const secret=form.elements.namedItem("teacher") as HTMLInputElement;
    const header=secret.value;
    secret.value="";
    const parsed=workflowSchema.safeParse(draft.value);
    if(!parsed.success){notify("请完整填写各栏，巡堂必须短于总课时。");return}
    setBusy(true);
    try{
      const saved=await requestJson<RegisteredSkill>(endpoint,{method:"POST",
        headers:{"Content-Type":"application/json","x-st-teacher-confirmation":header},
        body:JSON.stringify({id:draft.id,expectedRevision:draft.revision,workflow:parsed.data})});
      setMine(rows=>[saved,...rows.filter(r=>r.id!==saved.id)]);
      edit(undefined);select(saved.id);notify("已保存为 r"+saved.history[0].revision+"，尚未委派");
    }catch(e){notify(e instanceof Error?e.message:"保存失败")}finally{setBusy(false)}
  }
  async function copy(text:string){
    try{await navigator.clipboard.writeText(text);notify("已复制，请在外部助教中提交。")}
    catch{notify("剪贴板不可用，请展开任务全文手动复制。")}
  }
  return <div className="skill-library" id="b5-teaching-tools">
    <aside>
      <h3><Library size={16}/>预设技能</h3>
      {skillIds.map(id=><button key={id} disabled={!!draft} aria-pressed={active===id} onClick={()=>select(id)}>{presets[id].name}</button>)}
      <h3>我的工作流</h3>
      {failure?<button onClick={()=>retryLoad(x=>x+1)}>{failure} · 重试</button>:loading?<p>读取中…</p>:!mine.length?<p>选择预设，复制并定制。</p>:null}
      <button disabled={!!draft||loading||!!failure} onClick={e=>e.currentTarget.nextElementSibling instanceof HTMLInputElement && e.currentTarget.nextElementSibling.click()}>导入 ST 流程</button>
      <input type="file" hidden accept=".json" aria-label="选择 ST 流程文件" onChange={e=>{
        const file=e.currentTarget.files?.[0];e.currentTarget.value="";if(file)void importFile(file);
      }}/>
      {mine.map(({id,history:[w]})=><button key={id} disabled={!!draft} aria-pressed={active===id} onClick={()=>select(id)}>{w.name} <small>{w.enabled?"r"+w.revision:"已停用"}</small></button>)}
    </aside>
    <div className="domain-stack">
      {draft?<section><form onSubmit={e=>{e.preventDefault();void save(e.currentTarget)}}>
        <h3>{draft.revision?"修订流程":"登记个人流程"} · {presets[draft.value.base].name}</h3>
        <p>仅保存可复用的文字说明。不要填写学生姓名、联系人、口令或脚本。班级与课次在委派时选择。</p>
        <fieldset disabled={busy}>
          {fields.map(key=><label key={key}>{labels[key]}
            <textarea required rows={key==="steps"?5:key==="name"?1:2} maxLength={key==="steps"?3000:key==="name"?60:500}
              value={draft.value[key]} onChange={e=>edit({...draft,value:{...draft.value,[key]:e.target.value}})}/>
          </label>)}
          {draft.value.lesson&&<div className="skill-budget">
            <label>总时长（分钟）<input required min={5} max={240} type="number" value={draft.value.lesson.minutes||""}
              onChange={e=>edit({...draft,value:{...draft.value,lesson:{...draft.value.lesson!,minutes:Number(e.target.value)}}})}/></label>
            <label>其中巡堂（分钟）<input required min={0} max={draft.value.lesson.minutes-1} type="number" value={draft.value.lesson.walk}
              onChange={e=>edit({...draft,value:{...draft.value,lesson:{...draft.value.lesson!,walk:Number(e.target.value)}}})}/></label>
            <label>选题限制<textarea maxLength={500} rows={2} value={draft.value.lesson.restrictions}
              onChange={e=>edit({...draft,value:{...draft.value,lesson:{...draft.value.lesson!,restrictions:e.target.value}}})}/></label>
          </div>}
          <label>关联教学方法<select value={draft.value.method??""} onChange={e=>edit({...draft,value:{...draft.value,method:methods.find(m=>m===e.target.value)??null}})}>
            <option value="">不指定</option>{methods.map(m=><option key={m}>{m}</option>)}
          </select></label>
          <label><input type="checkbox" checked={draft.value.enabled} onChange={e=>edit({...draft,value:{...draft.value,enabled:e.target.checked}})}/> 启用此流程</label>
          <p>{presets[draft.value.base].gate} 基础技能 v{draft.value.baseVersion}。保存会追加新版本，保留历史。</p>
          <label>教师确认凭据<input name="teacher" type="password" required autoComplete="off" placeholder="仅用于本次登记"/></label>
          <div className="domain-actions"><button type="submit">确认保存</button><button type="button" onClick={()=>{edit(undefined);notify("")}}>取消</button></div>
        </fieldset>
      </form></section>:<>
        <section>
          <div className="skill-header"><h3>{value.name}</h3>
            {entry&&<button onClick={download}>导出流程</button>}
            {entry&&<button onClick={()=>begin(value,false)}>编辑</button>}
            <button disabled={loading||!!failure} onClick={()=>begin(value,true)}>{entry?<Files size={14}/>:<Plus size={14}/>}复制为个人流程</button>
          </div>
          <small>{value.base} · v{value.baseVersion} {latest&&" · 修订 r"+latest.revision} {value.method&&" · "+value.method}</small>
          {stale&&<p role="alert">基础技能已更新，重新编辑确认后才可委派。</p>}
          <dl>
            {value.lesson&&<><dt>时间预算</dt><dd>{value.lesson.minutes} 分钟 · 含巡堂 {value.lesson.walk} 分钟</dd>
            <dt>选题限制</dt><dd>{value.lesson.restrictions||"按本班已确认进度"}</dd></>}
            <dt>输入</dt><dd>{value.input}</dd>
            <dt>步骤</dt><dd>{value.steps}</dd>
            <dt>产物</dt><dd>{value.output}</dd>
            <dt>教师确认</dt><dd>{skill.gate}</dd>
          </dl>
          <details><summary>委派工具范围 · {skill.tools.length} 项</summary><p>{skill.tools.join(" · ")}</p><p>范围用于指导外部助教，实际可用性与权限由宿主和 ST 服务决定。</p></details>
        </section>
        {entry&&latest&&entry.history.length>1&&<section><h3><History size={16}/>版本对照</h3>
          <select aria-label="选择历史版本" value={old??""} onChange={e=>compare(Number(e.target.value))}>
            <option value="">选择历史修订</option>{entry.history.slice(1).map(h=><option key={h.revision} value={h.revision}>r{h.revision} · {new Date(h.at).toLocaleString()}</option>)}
          </select>
          {previous&&<>
            {Object.entries({...labels,lesson:"备课条件",method:"教学方法",enabled:"启用状态",baseVersion:"基础版本"}).map(([k,title])=>{
              const key=k as keyof Workflow;
              return JSON.stringify(previous[key])===JSON.stringify(latest[key])?null:<div className="skill-diff" key={k}><strong>{title}</strong><div>r{previous.revision}　{display(previous,key)}</div><div>当前　{display(latest,key)}</div></div>
            })}
            <button onClick={()=>begin(previous,false)}>以 r{previous.revision} 为基础恢复并复核</button>
          </>}
        </section>}
        <section><h3>本次委派</h3>
          <label>课次<select disabled={fixedSession} value={lesson?.id??""} onChange={e=>choose(e.target.value)}>
            <option value="">{skill.session?"请选择目标课次":"当前班级 · 不限课次"}</option>
            {sessions.map(l=><option value={l.id} key={l.id}>{l.date} · {l.displayLabel||l.code}</option>)}
          </select></label>
          {session&&!lesson&&<p role="alert">指定课次不在当前可用范围，请重新选择。</p>}
          <textarea aria-label="本次要求" rows={2} placeholder="只对本次有效，例如保留进门测，给分层练习增加五分钟" value={note} onChange={e=>setNote(e.target.value)}/>
          <details><summary>预览任务全文</summary><pre>{task}</pre></details>
          <button className="skill-copy" disabled={!!(budget&&value.lesson&&(!(budget.minutes>budget.walkMinutes)||budget.walkMinutes<0))||stale||!value.enabled||!semesterId||!classId||((!!session||skill.session)&&!lesson)} onClick={()=>copy(task)}><Copy size={14}/>复制给助教</button>
        </section>
        <section><h3><BookOpen size={16}/>教学方法库</h3>
          <p>方法用于讨论和关联，不自动部署为技能。</p>
          <div className="domain-actions">{methods.map(method=><button key={method} onClick={()=>copy("按已确认的 "+method+" 方法讨论教学安排。缺少定义时先询问教师。仅讨论，不写入。\n"+JSON.stringify(scope))}>{method}</button>)}</div>
        </section>
      </>}
      {notice&&<p role="status">{notice}</p>}
    </div>
  </div>;
}
