import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearAssetUrlCache, resolveMapPreviewUrl } from '../../src/game/assetUrls';
import { compileMapText, readMapContent } from '../../tools/compile-map';
import { buildMapManifest, contentHash } from '../../tools/map-manifest';

const content = readMapContent();

describe('mirror-xy symmetry (card 1301)', () => {
  it('mirrors the top-left quarter across x, y and both, with start slots in that order', () => {
    const text = [
      '# name: Probe',
      '# theater: temperate',
      '# players: 4',
      '# size: 6 6',
      '# symmetry: mirror-xy',
      '[terrain]',
      '1..',
      '.^.',
      '..r',
      '[objects]',
      'tree 2 0',
      '[ai]',
      'expansion 0 2 1',
      'chokepoint 1 0 1',
    ].join('\n');
    const { json, map } = compileMapText(text, 'probe.map.txt', content, { checks: false });
    expect(json.terrain.rows).toEqual(['......', '.^..^.', '..rr..', '..rr..', '.^..^.', '......']);
    expect(map.starts.map((s) => [s.slot, s.x, s.y])).toEqual([
      [0, 0, 0],
      [1, 5, 0],
      [2, 0, 5],
      [3, 5, 5],
    ]);
    expect(json.objects!.map((o) => (o.kind === 'tree' ? [o.x, o.y] : []))).toEqual([
      [2, 0],
      [3, 0],
      [2, 5],
      [3, 5],
    ]);
    expect(json.ai!.expansions).toEqual([
      { x: 0, y: 2, near: 0 },
      { x: 5, y: 2, near: 1 },
      { x: 0, y: 3, near: 2 },
      { x: 5, y: 3, near: 3 },
    ]);
    expect(json.ai!.chokepoints).toHaveLength(4);
  });

  it('a named bridge across an axis stays one bridge; its far image gets its own name', () => {
    const text = [
      '# name: Probe',
      '# theater: temperate',
      '# players: 1',
      '# size: 8 6',
      '# symmetry: mirror-xy',
      '[terrain]',
      '1...',
      '.r#r',
      '.r#r',
      '[bridges]',
      'span 2 2',
    ].join('\n');
    const { json } = compileMapText(text, 'probe.map.txt', content, { checks: false });
    // The deck at x=2 joins its y mirror into one bridge; the x mirror at x=5 is another.
    expect(json.bridges!.map((b) => [b.id, b.cells!.length])).toEqual([
      ['span', 4],
      ['span_x', 4],
    ]);
  });
});

describe('map manifest previews', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    clearAssetUrlCache();
  });

  it('hashes each preview PNG next to the maps and resolves it through the manifest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'im-previews-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'alpha.json'), '{"id":"alpha"}\n');
    mkdirSync(join(dir, 'previews'));
    writeFileSync(join(dir, 'previews', 'alpha.png'), 'png-bytes');
    writeFileSync(join(dir, 'previews', 'alpha.0000000000.png'), 'stale');
    const m = buildMapManifest(dir);
    const hashed = `alpha.${contentHash(Buffer.from('png-bytes'))}.png`;
    expect(m.previews).toEqual({ alpha: `assets/maps/previews/${hashed}` });
    expect(readFileSync(join(dir, 'previews', hashed), 'utf8')).toBe('png-bytes');
    expect(existsSync(join(dir, 'previews', 'alpha.0000000000.png'))).toBe(false);
    const ok = (): Promise<Response> => Promise.resolve(new Response(JSON.stringify(m), { status: 200 }));
    expect(await resolveMapPreviewUrl('alpha', '/', ok)).toBe(`/assets/maps/previews/${hashed}`);
    expect(await resolveMapPreviewUrl('beta', '/', ok)).toBe('/assets/maps/previews/beta.png');
  });
});
