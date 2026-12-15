import { z } from "zod";

export const dimensions = ["initiative", "compliance", "internal", "ability", "relationship", "external"] as const;
export const curveSchema = z
  .strictObject({
    low: z.number().positive(),
    threshold: z.number().positive(),
    max: z.number().lt(100),
  })
  .refine((c) => c.low < c.threshold && c.threshold < c.max);
const policy = z.strictObject({
  halfLifeDays: z.number().positive(),
  staleDays: z.number().positive(),
  stalePolicy: z.enum(["decay", "withhold"]),
  minEpisodes: z.int().positive(),
  minSessions: z.int().nonnegative(),
  minCoverage: z.number().min(0).max(1),
  gain: z.number().positive(),
  shrinkage: z.number().nonnegative(),
  earlyWeight: z.number().nonnegative(),
  sourceWeights: z.record(z.string(), z.number().nonnegative()),
  typeWeights: z.record(z.string(), z.number().nonnegative()),
  verificationWeights: z.record(z.string(), z.number().nonnegative()),
  repeatWeights: z.array(z.number().nonnegative()).min(1),
});
// Optional on legacy rule snapshots: absence preserves the original content hash
// and means that no automatic publication or override is authorized.
export const productionRuleSchema = z.strictObject({
  dimension:z.enum(dimensions).exclude(["external"]),
  source:z.enum(["event","question_response"]),
  type:z.string().trim().min(1).max(100),
  method:z.enum(["deterministic","llm"]),
  deterministicGrade:z.int().min(-5).max(5).optional(),
  rubric:z.string().trim().min(1).max(2000),
  auto:z.boolean(),
  minConfidence:z.number().min(0.8).max(1),
  maxAutoGrade:z.int().min(0).max(3),
  minMultiplier:z.number().min(0.5).max(1),
  maxMultiplier:z.number().min(1).max(1.5),
  maxExtraWeightPerSession:z.number().min(0).max(2),
}).refine(r=>r.method==="deterministic" ? r.source==="question_response" && r.deterministicGrade!==undefined : r.deterministicGrade===undefined,
  "确定性评价仅允许明确作答分类和教师指定档位");
export const productionSchema=z.strictObject({
  enabled:z.boolean(),
  policies:z.array(productionRuleSchema).max(100),
}).refine(p=>new Set(p.policies.map(r=>JSON.stringify([r.dimension,r.source,r.type,r.method]))).size===p.policies.length,
  "重复自动评价准入规则");
export const rulesSchema = z
  .strictObject({
    version: z.string().trim().min(1),
    curve: curveSchema,
    floor: z.number().positive(),
    participation: z.strictObject({
      complianceShare: z.number().min(0).max(1),
      reference: z.number().positive().max(1),
      epsilon: z.number().positive().max(1),
      minFactor: z.number().positive().max(1),
      maxFactor: z.number().min(1),
    }),
    policies: z.record(z.enum(dimensions), policy),
    production:productionSchema.optional(),
  })
  .refine((r) => r.floor < r.curve.max);

function initial(halfLifeDays: number, level = false) {
  return {
    halfLifeDays,
    staleDays: 2 * halfLifeDays,
    stalePolicy: level ? "withhold" : "decay",
    minEpisodes: level ? 3 : 1,
    minSessions: level ? 2 : 0,
    minCoverage: level ? 0.5 : 0,
    gain: 1,
    shrinkage: 3,
    earlyWeight: 1,
    sourceWeights: { example: 1 },
    typeWeights: { example: 1 },
    verificationWeights: { verified: 1 },
    repeatWeights: [1],
  };
}

// Synthetic calibration candidate only. Never used by the live grade or reward services.
export const experimentalRules = rulesSchema.parse({
  version: "example-2",
  curve: { low: 5, threshold: 75, max: 99 },
  floor: 0.1,
  participation: { complianceShare: 0.8, reference: 0.7, epsilon: 0.1, minFactor: 0.7, maxFactor: 1.3 },
  policies: {
    initiative: initial(28),
    compliance: initial(28),
    internal: initial(42),
    ability: initial(56, true),
    relationship: initial(42, true),
    external: { ...initial(90), stalePolicy: "withhold" },
  },
});

// Starting point for explicit teacher review, not a calibrated or automatically
// active rule. Unmapped event types remain unknown. No source implies a grade.
export const teacherCalibrationCandidate = rulesSchema.parse({
  ...experimentalRules,
  version: "teacher-calibration-candidate-1",
  policies: Object.fromEntries(dimensions.map(d => [d, {
    ...experimentalRules.policies[d],
    sourceWeights: d === "external" ? { school_exam: 1 } : { event: 1, question_response: 1 },
    typeWeights: d === "external" ? { ranked_exam: 1 } :
      d === "relationship" ? { "家校沟通": 1, "学生反馈": 1 } :
      { "课堂表现": 1, "测验成绩": 1, "学习行为": 1, "积极回答": 1,
        independent_correct: 1, independent_wrong: 1, prompted_correct: 1, prompted_wrong: 1, unknown: 1 },
    verificationWeights: { teacher_confirmed: 1 },
  } ])),
});

// Separate opt-in template; registering or viewing does not activate anything.
export const productionCalibrationCandidate=rulesSchema.parse({
  ...teacherCalibrationCandidate,version:"teacher-production-candidate-1",
  policies:Object.fromEntries(dimensions.map(d=>[d,{
    ...teacherCalibrationCandidate.policies[d],
    verificationWeights:{...teacherCalibrationCandidate.policies[d].verificationWeights,policy_confirmed:1},
    ...(d==="relationship"?{sourceWeights:{...teacherCalibrationCandidate.policies[d].sourceWeights,communication:1},
      typeWeights:{...teacherCalibrationCandidate.policies[d].typeWeights,confirmed_communication:1}}:{}),
  }])),
  production:{enabled:false,policies:[
    {dimension:"internal",source:"question_response",type:"independent_correct",method:"deterministic",deterministicGrade:2,
      rubric:"真实独立正确作答；此档位为未校准候选。",auto:true,minConfidence:1,maxAutoGrade:2,minMultiplier:.5,maxMultiplier:1.5,maxExtraWeightPerSession:1},
    {dimension:"initiative",source:"event",type:"积极回答",method:"llm",
      rubric:"仅明确自发学习行为。没有充分事实、重要负向或描述冲突须等待教师确认；不猜学生内心。",
      auto:true,minConfidence:.95,maxAutoGrade:2,minMultiplier:.5,maxMultiplier:1.5,maxExtraWeightPerSession:1},
  ]},
});
