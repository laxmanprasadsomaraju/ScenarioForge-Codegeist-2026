import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The `permissions.scopes` of the manifest this build is deployed with (the
 * root manifest.yml; on a deploy branch it is the environment's own manifest).
 * Read at build time so Settings lists exactly what this build requests.
 * Minimal reader for the two-space-indented block Forge manifests use.
 */
export function manifestScopes(root = path.resolve(import.meta.dirname, '../..')): string[] {
  const text = readFileSync(path.join(root, 'manifest.yml'), 'utf8');
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^permissions:\s*$/.test(l));
  if (start < 0) return [];
  const scopes: string[] = [];
  let inScopes = false;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break; // next top-level key
    if (/^ {2}scopes:\s*$/.test(line)) {
      inScopes = true;
      continue;
    }
    if (inScopes && /^ {2}\S/.test(line)) break; // next permissions key
    const m = inScopes ? /^\s+-\s+'?([a-z:-]+)'?\s*$/.exec(line) : null;
    if (m) scopes.push(m[1]!);
  }
  return scopes;
}
