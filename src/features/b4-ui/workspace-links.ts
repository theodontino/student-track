const panels: Record<string,string> = {"#rc-profile":"students","#rc-policy":"classes","#rc-feedback":"business","#rc-prep":"teaching","#rc-relationship":"business","#rc-operations":"approvals","#b5-pop":"students","#b5-student-work":"students","#b5-class-overview":"classes","#b5-renewal":"business","#b5-commitments":"business","#b5-approvals":"approvals","#b5-teaching-tools":"teaching","#lesson-prep":"teaching"};

export function workspacePanel(hash: string) {
  return panels[hash];
}
