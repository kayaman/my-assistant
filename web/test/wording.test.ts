/**
 * The app says "library", never "vault": every string and JSX text in src/ is scanned for the
 * old word. Identifiers (`vaultId`, `shareVault`), types, imports and comments keep it, as do
 * the few literals below that are keys or paths rather than words someone reads.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { manifest } from '../vite.config';

const webDir = fileURLToPath(new URL('..', import.meta.url));

type Piece = { line: number; text: string };

/** The text of every string, template part and JSX text in `source`, but not in types or imports. */
function strings(source: string, tsx: boolean): Piece[] {
  const sf = ts.createSourceFile(
    'x',
    source,
    ts.ScriptTarget.Latest,
    true,
    tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: Piece[] = [];
  const visit = (n: ts.Node) => {
    let text: string | undefined;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      const p = n.parent;
      const structural =
        ts.isImportDeclaration(p) ||
        ts.isExportDeclaration(p) ||
        ts.isLiteralTypeNode(p) ||
        ts.isExternalModuleReference(p);
      if (!structural) text = n.text;
    } else if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      text = n.text;
    } else if (ts.isJsxText(n)) {
      text = n.text;
    }
    if (text) out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, text });
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * Literals (or parts of one) that say "vault" but are not words a person reads. Each is removed
 * before the check, so the rest of the same string is still checked.
 */
const ALLOWED: RegExp[] = [
  // API paths: the HTTP API keeps /api/vaults.
  /^\/api\/vaults\b/,
  // Storage keys of the mock API's files, like the backend's S3 keys (vaults/<id>/files/<id>).
  /^vaults\//,
  // A bare identifier value: the mock router's 'vaults' segment, pinItem's 'vault' kind.
  /^vaults?$/,
  // CSS class names and element ids, e.g. 'rail-vault', 'set-vault'.
  /^[a-z0-9]+(?:-[a-z0-9]+)+$/,
  // Obsidian's own word for a folder of notes, as in "an Obsidian vault".
  /\bObsidian vault\b/g,
];

const OLD_WORD = /\bvaults?\b/i;

const stillSaysVault = (text: string) =>
  OLD_WORD.test(ALLOWED.reduce((t, a) => t.replace(a, ''), text));

function offenders(source: string, tsx: boolean): Piece[] {
  return strings(source, tsx).filter((p) => stillSaysVault(p.text));
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(name) ? [p] : [];
  });

describe('wording', () => {
  it('finds strings, template parts and JSX text, not comments, types or imports', () => {
    const src = `
      // A vault in a comment.
      import { x } from './vault/model';
      type Kind = 'vault' | 'folder';
      const a = 'New vault';
      const b = \`Leave \${name} vault\`;
      const c = <p>Switch vault</p>;
      const d = <Menu label="Vaults" buttonClassName="rail-vault" />;
      const e = fetch(\`/api/vaults/\${id}\`);
      const f = 'like an Obsidian vault export';
      const g = 'an Obsidian vault, not a vault';
      pinItem(pin, 'vault');
    `;
    expect(offenders(src, true).map((p) => p.text.trim())).toEqual([
      'New vault',
      'vault',
      'Switch vault',
      'Vaults',
      'an Obsidian vault, not a vault',
    ]);
  });

  it('no string in src/ says vault', () => {
    const found: string[] = [];
    for (const file of sourceFiles(join(webDir, 'src'))) {
      const source = readFileSync(file, 'utf8');
      for (const p of offenders(source, file.endsWith('.tsx'))) {
        found.push(`${relative(webDir, file)}:${p.line}: ${p.text.trim()}`);
      }
    }
    expect(found, 'Say "library" in text people read.').toEqual([]);
  });

  it('the page and the installed app do not say vault', () => {
    expect(readFileSync(join(webDir, 'index.html'), 'utf8')).not.toMatch(OLD_WORD);
    expect(`${manifest.name} ${manifest.short_name} ${manifest.description}`).not.toMatch(OLD_WORD);
  });
});
