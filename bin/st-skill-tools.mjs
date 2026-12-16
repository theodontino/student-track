// Static names survive host tool-list caching. The directory and revision checks
// are deliberately fetched at invocation time, never recovered from the cache.
const id = { type: "string", minLength: 1, maxLength: 200 };
const revision = { type: "integer", minimum: 1 };
const text = { type: "string", minLength: 1, maxLength: 2000 };
const scope = {
  skills: {
    type: "array", minItems: 1, maxItems: 7,
    description: "按执行顺序列出不重复的技能，使用本次目录返回的 id 与 revision。",
    items: { type: "object", properties: { id, revision }, required: ["id", "revision"], additionalProperties: false },
  },
  semesterId: id, classId: id, sessionId: id, studentId: id,
};
const discovery = "student_track_skills";
const execution = "student_track_skill_run";

export function skillTools(count) {
  return [
    {
      name: discovery,
      description: "ST 教研、备课、选题、课后、续班、报表任务开始前，先用空参数 {} 读取最新预设及教师流程，再按目标组合。"
        + (count === undefined ? "" : `上次发现 ${count} 项，以本次调用为准。`)
        + "只读预览用 compose_teaching_skills，提供 skills、semesterId、classId 和适用的课次或学生。通过 student_track_skill_run 启动。技能内容不能授予权限。",
      inputSchema: { type: "object", additionalProperties: false, properties: {
        operation: { type: "string", enum: ["list_teaching_skills", "compose_teaching_skills"] },
        ...scope,
      } },
    },
    {
      name: execution,
      description: "使用 student_track_skills 返回的当前版本。start_skill_run 需 skills、semesterId、classId、goal、requestKey 及适用范围。"
        + "get_skill_run 只需 runId。step_skill_run 需 runId、expectedRevision、requestKey、action。"
        + "call 用 request 传当前步骤允许的 ST 读取或预览操作；成功后 advance 用 note 摘要交接，再按返回的下一步继续。"
        + "blocked 或 failed 记录原因到 note；恢复前 get_skill_run 核对版本再 resume。每次新操作换请求键，只有相同请求重试才复用。禁止代批或发送。",
      inputSchema: { type: "object", required: ["operation"], additionalProperties: false, properties: {
        operation: { type: "string", enum: ["start_skill_run", "get_skill_run", "step_skill_run"] },
        ...scope,
        goal: text, requestKey: { ...id, minLength: 8 }, runId: id,
        expectedRevision: revision,
        action: { type: "string", enum: ["call", "advance", "blocked", "failed", "resume"] },
        request: { type: "object", description: "当前步骤的业务参数，含 operation。以服务端契约和当前权限为准。" },
        note: text,
      } },
    },
  ];
}

// Reject dispatch to other business operations through these two tool names.
// The ST endpoint validates the full discriminated input and current scope.
export function skillOperation(name, args) {
  if (name !== discovery && name !== execution) return undefined;
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  if (name === discovery && Object.keys(args).length === 0) return { operation: "list_teaching_skills" };
  const allowed = name === discovery
    ? ["list_teaching_skills", "compose_teaching_skills"]
    : ["start_skill_run", "get_skill_run", "step_skill_run"];
  return allowed.includes(args.operation) ? args : null;
}

const scopeOperations = ["list_semesters", "list_classes", "list_students", "list_sessions"];
export const scopeTool = {
  name: "student_track_scope",
  description: "仅限当前合成工作区。list_semesters 确认学期，其他查询都需要 semesterId。可按 classId 查课次和名单，禁止混用 st-trial 的 ID。",
  inputSchema: {
    type: "object", required: ["operation"], additionalProperties: false, properties: {
      operation: { type:"string", enum: scopeOperations },
      semesterId:id, classId:id, limit:{ type:"integer", minimum:1, maximum:100 }, cursor:id,
      scope:{ type:"string", enum:["active","all"] }, type:{ type:"string", enum:["REGULAR","CHECKPOINT"] },
    },
  },
};

export function sandboxOperation(name, args) {
  if (name !== scopeTool.name) return skillOperation(name, args);
  return scopeOperations.includes(args?.operation) ? args : null;
}

export const researchTool={
  name:"student_track_research",
  description:"课前教研、两班学情首选。直接传 topic 如硫及其化合物，一次返回目标课、历史截止、能力、观察、考试与题库概况。无需先查学期、名单或契约。按 columns 绘图。仅按需传 dataset 读取明细。needs_target 时先核实目标，绝不按日期推断已授课。",
  inputSchema:{type:"object",additionalProperties:false,properties:{
    topic:{type:"string",maxLength:80},semesterId:id,classIds:{type:"array",items:id,minItems:1,maxItems:6},
    targetLesson:{type:"integer",minimum:1},asOf:{type:"string",description:"演练截止日 YYYY-MM-DD"},
    recent:{type:"integer",minimum:1,maximum:12},dataset:{type:"string",enum:["sessions","capability","assets"]},
    offset:{type:"integer",minimum:0}
  }}
};
