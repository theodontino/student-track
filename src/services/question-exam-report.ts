type Entry = {
  questionId: string;
  questionNo: string;
  maxScore: number | null;
  examHistory: {
    school: string;
    year: number;
    district: string;
    kind: string;
    paperKey: string;
    versionId: string;
  }[];
};
export function examReport(
  sources: Map<string, Entry[]>,
  versions: Map<string, string | null>,
  matches: Set<string>,
) {
  const groups = new Map<
    string,
    {
      district: string;
      school: string;
      year: number;
      kind: string;
      papers: Set<string>;
      hits: Set<string>;
      scores: Map<string, number | null>;
    }
  >();
  for (const [id, places] of sources) {
    for (const p of places) {
      const e = p.examHistory[0];
      if (!e || e.versionId !== versions.get(id)) continue;
      const { district, school, year, kind, paperKey } = e;
      const key = JSON.stringify([district, school, year, kind]);
      const g = groups.get(key) ?? {
        district,
        school,
        year,
        kind,
        papers: new Set<string>(),
        hits: new Set<string>(),
        scores: new Map<string, number | null>(),
      };
      g.papers.add(paperKey);
      if (matches.has(id)) {
        g.hits.add(paperKey);
        const position = JSON.stringify([paperKey, p.questionNo]);
        const prev = g.scores.get(position);
        g.scores.set(
          position,
          prev !== undefined && prev !== p.maxScore ? null : p.maxScore,
        );
      }
      groups.set(key, g);
    }
  }
  return Array.from(groups.values(), (g) => {
    const scores = [...g.scores.values()].filter(
      (x): x is number => x !== null,
    );
    return {
      district: g.district,
      school: g.school,
      year: g.year,
      kind: g.kind,
      papers: g.papers.size,
      hits: g.hits.size,
      positions: g.scores.size,
      knownScores: scores.length,
      points: scores.length ? scores.reduce((a, b) => a + b, 0) : null,
    };
  }).sort(
    (a, b) => b.year - a.year || a.school.localeCompare(b.school, "zh-CN"),
  );
}
