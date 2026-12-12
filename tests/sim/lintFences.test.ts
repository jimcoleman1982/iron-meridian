import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd: ROOT });

async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: ROOT + filePath });
  return (result?.messages ?? []).map((m) => m.ruleId ?? 'parse-error');
}

describe('simulation lint fences', () => {
  it('bans Math.random and float trig in src/sim and src/core', async () => {
    const code = 'export const a = Math.random();\nexport const b = Math.sqrt(4) + Math.atan2(1, 1);\n';
    expect(await ruleIds(code, 'src/sim/probe.ts')).toEqual([
      'no-restricted-properties',
      'no-restricted-properties',
      'no-restricted-properties',
    ]);
    expect(await ruleIds(code, 'src/core/probe.ts')).toHaveLength(3);
  });

  it('bans clocks and DOM globals in the sim', async () => {
    const code = 'export const t = Date.now() + performance.now();\nexport const d = document.title;\n';
    const ids = await ruleIds(code, 'src/sim/probe.ts');
    expect(ids).toContain('no-restricted-properties');
    expect(ids).toContain('no-restricted-globals');
  });

  it('bans browser-side imports in the sim', async () => {
    for (const spec of ['../render/renderer', '../../ui/sidebar', '../input/mouse', 'pixi.js', 'node:fs', 'path', 'fs']) {
      const ids = await ruleIds(`import { x } from '${spec}';\nexport const y = x;\n`, 'src/sim/systems/probe.ts');
      expect(ids, spec).toContain('no-restricted-imports');
    }
  });

  it('lets the sim import its own path folder', async () => {
    const ids = await ruleIds("import { findPath } from '../path/astar';\nexport const f = findPath;\n", 'src/sim/systems/probe.ts');
    expect(ids).not.toContain('no-restricted-imports');
  });

  it('allows the same code outside the fence', async () => {
    const code = "import { Application } from 'pixi.js';\nexport const a = Math.random() + Date.now();\nexport const app = Application;\n";
    expect(await ruleIds(code, 'src/render/probe.ts')).toEqual([]);
  });
});
