import type { SVGProps } from "react";

const paths: Record<string, string> = {
  tag: "M3 3h8l10 10-8 8L3 11zM7 7h1",
  density: "M3 5h18M3 12h18M3 19h18M7 3v4m10 3v4M9 17v4",
  alert: "M12 3 2 21h20L12 3Zm0 6v5m0 3v.3",
  check: "m4 12 5 5L20 6",
  eye: "M2 12Q12 -3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  agent: "M5 7h14v13H5zM12 3v4M9 12v1m6-1v1M9 17h6M2 11v5m20-5v5",
  dashboard: "M3 3h7v7H3V3Zm11 0h7v4h-7V3ZM3 14h7v7H3v-7Zm11-3h7v10h-7V11Z",
  feedback: "M4 4h16v12H8l-4 4V4Zm4 4h8M8 12h5",
  score: "m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z",
  entry: "M4 19.5V5a2 2 0 0 1 2-2h11l3 3v13.5a1.5 1.5 0 0 1-1.5 1.5H5.5A1.5 1.5 0 0 1 4 19.5ZM8 8h8M8 12h8M8 16h5",
  audio: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 9a7 7 0 0 0 14 0M12 19v3",
  students: "M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm13 10v-2a4 4 0 0 0-3-3.87M16 2.13a4 4 0 0 1 0 7.75",
  courses: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5v14Zm0 0V5.5M8 7h8",
  report: "M5 3h14v18H5V3Zm4 13v-4m3 4V8m3 8v-6",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5m4-2v6l4 2",
  export: "M12 3v12m-4-4 4 4 4-4M4 19h16",
  wecom: "M4 5.5h11a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H9l-4 3v-3.7a3 3 0 0 1-1-2.3v-4a3 3 0 0 1 3-3Zm14 4.2h1a2 2 0 0 1 2 2v3a2 2 0 0 1-.7 1.5V19l-3-1.8h-3",
  system: "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm0-12v2m0 13v2m8.5-8.5h-2m-13 0h-2m14.5-6-1.4 1.4M7.4 16.6 6 18m12 0-1.4-1.4M7.4 7.4 6 6",
  menu: "M4 6h16M4 12h16M4 18h16",
  close: "M6 6l12 12M18 6 6 18",
};

export function AppIcon({ name, ...props }: SVGProps<SVGSVGElement> & { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}><path d={paths[name]} /></svg>;
}
