import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'bun:test';
import ts from 'typescript-api';
import * as derive from '../src/next-derive.ts';
import * as stale from '../src/next-stale.ts';

const src = join(import.meta.dir, '..', 'src');
const files = readdirSync(src).filter(name => /^next-(derive|stale)(-.*)?\.ts$/.test(name));

test('next entry points preserve the public exports from before the split', () => {
  expect(Object.keys(derive).sort()).toEqual([
    'pendingComposeOther', 'SCENE_OPTIONS_REPAIR_ACT', 'POST_RIG_REASK_PREFIX',
    'POST_CONTEXT_REMEDY_SOURCE', 'adoptionMove', 'pendingCompositionPlacement',
    'interviewQuestionMoves', 'stepPlanChatMove', 'interviewPlanMoves', 'runnableNextMoves',
    'withReplacedRigPostAnswers', 'postAnswerNewerThan', 'directionCommentFields', 'deriveNextProject',
  ].sort());
  expect(Object.keys(stale).sort()).toEqual([
    'currentOutputMove', 'adoptedRigInventoryMatches', 'amendedRigConfig', 'rigVisibleSwayMove',
    'stagedMotionRigStatus', 'withStaleOutputs',
  ].sort());
});

test('next derivation and stale modules form an acyclic graph including type imports and re-exports', () => {
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const tree = ts.createSourceFile(file, readFileSync(join(src, file), 'utf8'), ts.ScriptTarget.Latest);
    const edges: string[] = [];
    graph.set(file, edges);
    const barrel = file === 'next-derive.ts' || file === 'next-stale.ts';
    if (barrel) {
      for (const statement of tree.statements) {
        expect(ts.isExportDeclaration(statement) && statement.exportClause !== undefined
          && ts.isNamedExports(statement.exportClause) && statement.moduleSpecifier !== undefined).toBe(true);
      }
    }
    function visit(node: ts.Node) {
      if (node.kind === ts.SyntaxKind.AnyKeyword) throw new Error(`Explicit any in ${file}`);
      const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
        : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0]
        : undefined;
      if (specifier && ts.isStringLiteralLike(specifier)) {
        const target = resolve(src, specifier.text);
        const match = files.find(name => join(src, name) === target || join(src, name) === target + '.ts');
        if (match) edges.push(match);
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
    if (barrel) expect(edges.length).toBeGreaterThan(0);
  }

  const visited = new Set<string>();
  function walk(file: string, path: string[]) {
    if (path.includes(file)) throw new Error([...path, file].join(' -> '));
    if (visited.has(file)) return;
    for (const edge of graph.get(file) ?? []) walk(edge, [...path, file]);
    visited.add(file);
  }
  walk('next-derive.ts', []);
  walk('next-stale.ts', []);
  expect([...visited].sort()).toEqual(files.sort());
});

test('no next-*.ts helper imports ./next.ts directly or via inline import type query', () => {
  const allNextHelpers = readdirSync(src).filter(name => /^next-.*\.ts$/.test(name));
  const offenders: string[] = [];
  for (const file of allNextHelpers) {
    const text = readFileSync(join(src, file), 'utf8');
    if (/from\s+['"]\.\/next\.ts['"]|import\(\s*['"]\.\/next\.ts['"]\s*\)/.test(text)) {
      offenders.push(file);
    }
  }
  expect(offenders).toEqual([]);
});
