// Local launch recipes, not a list of certified products. Never accept commands from the renderer.
export const acpCatalog = {
  antigravity: { name: 'Antigravity', commands: ['agy'], args: ['acp'] },
  auggie: { name: 'Auggie', commands: ['auggie'], args: ['--acp'] },
  cline: { name: 'Cline', commands: ['cline'], args: ['--acp'] },
  codebuddy: { name: 'CodeBuddy', commands: ['codebuddy'], args: ['--acp'] },
  cursor: { name: 'Cursor Agent', commands: ['cursor-agent'], args: ['--disable-auto-update', 'acp'] },
  deveco: { name: 'DevEco Code', commands: ['deveco'], args: ['acp'] },
  droid: { name: 'Droid', commands: ['droid'], args: ['exec', '--output-format', 'acp'] },
  gemini: { name: 'Gemini CLI', commands: ['gemini'], args: ['--acp', '--approval-mode', 'default'] },
  copilot: { name: 'GitHub Copilot', commands: ['copilot'], args: ['--acp'] },
  goose: { name: 'Goose', commands: ['goose'], args: ['acp'] },
  kilo: { name: 'Kilo Code', commands: ['kilo'], args: ['acp'] },
  kimi: { name: 'Kimi Code', commands: ['kimi', 'kimi-code'], args: ['acp'] },
  kiro: { name: 'Kiro CLI', commands: ['kiro-cli'], args: ['acp', '--agent-engine', 'v3', '--auth-method', 'cli'] },
  mimo: { name: 'MiMo', commands: ['mimo'], args: ['acp'] },
  qoderCN: { name: 'Qoder CN', commands: ['qoderclicn'], args: ['--acp'] },
  qwen: { name: 'Qwen Code', commands: ['qwen'], args: ['--acp'] },
} as const;

export type CatalogId = keyof typeof acpCatalog;
export const catalogIds = Object.keys(acpCatalog) as CatalogId[];

// The plain DevEco Code label is reserved for the built-in executor.
export function catalogName(id: CatalogId) {
  return id === 'deveco' ? 'DevEco Code · ACP' : acpCatalog[id].name;
}

// Qwen's verified Node adapter supplies --acp itself. Keep existing stored records compatible.
export function catalogArgs(id: CatalogId): string[] {
  return id === 'qwen' ? [] : [...acpCatalog[id].args];
}

export function matchesCatalog(spec: { template: CatalogId | 'custom'; args: string[] }) {
  if (spec.template === 'custom') return true;
  const args = catalogArgs(spec.template);
  return args.length === spec.args.length && args.every((arg, index) => spec.args[index] === arg);
}
