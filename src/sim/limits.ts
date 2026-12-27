// Resource budgets are execution settings, never rules governing a world's inhabitants.
export const INPUT_BYTES=1024*1024;
export const FILE_BYTES=128*1024*1024;
export const MAX_CELLS=8_000_000;
// Count work within one cascading trigger, independently from turns on the world clock.
export const TRIGGER_WORK=100_000;
export const PENDING_FIELDS=10;
export class SimulationBudgetError extends Error {}
export interface Budget {steps:number;days:number}
export const defaultBudget:Budget={steps:32,days:720};
export function checkText(text:string) {
  if(new TextEncoder().encode(text).byteLength>INPUT_BYTES) throw new Error('输入超过 1 MiB 安全预算，请分批提交，内容未截断。');
}
export function checkFileBytes(bytes:number) {
  if(bytes>FILE_BYTES) throw new Error('文件超过 128 MiB 导入安全预算，未读取或改写原记录。');
}
export function checkBudget(b:Budget) {
  if(!Number.isSafeInteger(b.steps)||b.steps<1||b.steps>10000||!Number.isSafeInteger(b.days)||b.days<1||b.days>100000)
    throw new Error('每批可设置 1 到 10000 步、1 到 100000 日。总时长不受每批大小限制。');
}
export function estimatedCells(b:Pick<import('./model').RuleBook,'actors'|'sites'|'items'|'resources'|'skills'|'attributes'|'roads'|'groups'>) {
  const goods=b.items.length+b.resources.length;
  return b.actors.length*(40+goods+b.skills.length+b.attributes.length)+b.sites.length*(18+4*goods)+b.roads.length*3+b.groups.length*12;
}
export function checkCapacity(b:Parameters<typeof estimatedCells>[0]){
  const estimate=estimatedCells(b);
  if(estimate>MAX_CELLS)throw new Error('初始展开约 '+estimate+' 个字段，超过本机安全预算 '+MAX_CELLS+'。请减少同时展开的配置，未删减任何内容。');
}
