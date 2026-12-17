import { builtinModules } from 'node:module';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * Every package a workspace package loads at run time must be its own dependency. A production
 * image is built with `pnpm deploy --prod`, which keeps only the declared dependencies: an import
 * that works in the workspace — where the package lies next door — crashes the service at start
 * (the worker on 2026-12-17: `ERR_MODULE_NOT_FOUND` for `@roi-dealer/domain`).
 */

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const BUILTINS = new Set(builtinModules);

/** `import … from 'x'`, `export … from 'x'`, `import 'x'` and `import('x')` — not `import type`. */
const STATIC = /(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
const DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.d.ts') ? [path] : [];
  });
}

function packageOf(specifier: string): string | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) {
    return undefined;
  }
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
  return BUILTINS.has(name) ? undefined : name;
}

function runtimeImports(code: string): Set<string> {
  const names = new Set<string>();
  for (const match of code.matchAll(STATIC)) {
    if (match[1] !== undefined) continue;
    const name = packageOf(match[2] ?? '');
    if (name !== undefined) names.add(name);
  }
  for (const match of code.matchAll(DYNAMIC)) {
    const name = packageOf(match[1] ?? '');
    if (name !== undefined) names.add(name);
  }
  return names;
}

const workspaces = ['apps', 'packages'].flatMap((group) =>
  readdirSync(join(ROOT, group))
    .map((name) => join(ROOT, group, name))
    .filter((dir) => {
      try {
        return (
          statSync(join(dir, 'package.json')).isFile() && statSync(join(dir, 'src')).isDirectory()
        );
      } catch {
        return false;
      }
    }),
);

describe('workspace dependencies', () => {
  it('finds the apps and packages', () => {
    expect(workspaces.length).toBeGreaterThan(10);
  });

  it.each(workspaces.map((dir) => [dir.slice(ROOT.length), dir]))(
    '%s declares every package it loads at run time',
    (_name, dir) => {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
        readonly name: string;
        readonly dependencies?: Readonly<Record<string, string>>;
        readonly peerDependencies?: Readonly<Record<string, string>>;
      };
      const declared = new Set([
        manifest.name,
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.peerDependencies ?? {}),
      ]);
      const missing = new Set<string>();
      for (const file of sourceFiles(join(dir, 'src'))) {
        if (/\.test\.ts$/.test(file)) continue;
        for (const name of runtimeImports(readFileSync(file, 'utf8'))) {
          if (!declared.has(name)) missing.add(`${name} (${file.slice(dir.length + 1)})`);
        }
      }
      expect([...missing]).toEqual([]);
    },
  );
});
