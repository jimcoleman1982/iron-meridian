/**
 * Writes src/shared/command-schema.json, the JSON Schema of `NLResult` and
 * the command types it holds (card 1201), for the later Netlify Function
 * (card 1501) to validate a model's answer against. The schema is read
 * from the TypeScript in src/shared/command-schema.ts, between its
 * `schema:begin` and `schema:end` markers, with the TypeScript parser, so
 * the types stay the one source. Supported: string, number and boolean
 * keywords, string, number and boolean literals, arrays, object literals
 * and interfaces (optional members), unions, and references to other types
 * in the block. Anything else stops the run with the line it met.
 *
 * Runs in prebuild. tests/shared/command-schema.test.ts fails when the
 * committed file differs from a fresh run.
 *
 * Run: npm run schema
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const SCHEMA_SOURCE = fileURLToPath(new URL('../src/shared/command-schema.ts', import.meta.url));
export const SCHEMA_OUT = fileURLToPath(new URL('../src/shared/command-schema.json', import.meta.url));

const BEGIN = '// ---- schema:begin';
const END = '// ---- schema:end';

/** JSON Schema as plain data. */
export type JsonSchema = { [key: string]: unknown };

function fail(sf: ts.SourceFile, node: ts.Node, what: string): never {
  const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  throw new Error(`gen-command-schema: unsupported ${what} at command-schema.ts line ${line + 1}: ${node.getText(sf)}`);
}

/** The JSDoc text on a declaration or member, if any. */
function docOf(node: ts.Node): string | undefined {
  const parts: string[] = [];
  for (const d of ts.getJSDocCommentsAndTags(node)) {
    if (ts.isJSDoc(d)) {
      const text = ts.getTextOfJSDocComment(d.comment);
      if (text) parts.push(text.trim());
    }
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}

function withDoc(schema: JsonSchema, node: ts.Node): JsonSchema {
  const doc = docOf(node);
  return doc ? { description: doc, ...schema } : schema;
}

function objectSchema(sf: ts.SourceFile, members: readonly ts.TypeElement[], names: ReadonlySet<string>): JsonSchema {
  const properties: { [key: string]: JsonSchema } = {};
  const required: string[] = [];
  for (const m of members) {
    if (!ts.isPropertySignature(m) || !m.type || !(ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) fail(sf, m, 'member');
    const key = m.name.text;
    properties[key] = withDoc(typeSchema(sf, m.type, names), m);
    if (!m.questionToken) required.push(key);
  }
  const out: JsonSchema = { type: 'object', properties };
  if (required.length > 0) out.required = required;
  out.additionalProperties = false;
  return out;
}

/** Literal members of a union that are all strings collapse into one enum, which reads better. */
function stringEnum(types: readonly ts.TypeNode[]): string[] | null {
  const values: string[] = [];
  for (const t of types) {
    if (!ts.isLiteralTypeNode(t) || !ts.isStringLiteral(t.literal)) return null;
    values.push(t.literal.text);
  }
  return values;
}

function typeSchema(sf: ts.SourceFile, node: ts.TypeNode, names: ReadonlySet<string>): JsonSchema {
  if (ts.isParenthesizedTypeNode(node)) return typeSchema(sf, node.type, names);
  switch (node.kind) {
    case ts.SyntaxKind.StringKeyword:
      return { type: 'string' };
    case ts.SyntaxKind.NumberKeyword:
      return { type: 'number' };
    case ts.SyntaxKind.BooleanKeyword:
      return { type: 'boolean' };
  }
  if (ts.isLiteralTypeNode(node)) {
    const lit = node.literal;
    if (ts.isStringLiteral(lit)) return { const: lit.text };
    if (ts.isNumericLiteral(lit)) return { const: Number(lit.text) };
    if (lit.kind === ts.SyntaxKind.TrueKeyword) return { const: true };
    if (lit.kind === ts.SyntaxKind.FalseKeyword) return { const: false };
    fail(sf, node, 'literal');
  }
  if (ts.isArrayTypeNode(node)) return { type: 'array', items: typeSchema(sf, node.elementType, names) };
  if (ts.isTypeLiteralNode(node)) return objectSchema(sf, node.members, names);
  if (ts.isUnionTypeNode(node)) {
    const values = stringEnum(node.types);
    if (values) return { type: 'string', enum: values };
    return { anyOf: node.types.map((t) => withDoc(typeSchema(sf, t, names), t)) };
  }
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && !node.typeArguments) {
    const name = node.typeName.text;
    if (!names.has(name)) fail(sf, node, `reference to a type outside the schema block (${name})`);
    return { $ref: `#/$defs/${name}` };
  }
  return fail(sf, node, 'type');
}

/** The JSON Schema for the schema block of a command-schema.ts source text. */
export function buildCommandSchema(source: string = readFileSync(SCHEMA_SOURCE, 'utf8')): JsonSchema {
  const begin = source.indexOf(BEGIN);
  const end = source.indexOf(END);
  if (begin < 0 || end < begin) throw new Error('gen-command-schema: the schema:begin and schema:end markers are missing');
  const block = source.slice(source.indexOf('\n', begin) + 1, end);
  const sf = ts.createSourceFile('command-schema.ts', block, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const decls: (ts.TypeAliasDeclaration | ts.InterfaceDeclaration)[] = [];
  for (const st of sf.statements) {
    if (ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st)) decls.push(st);
    else fail(sf, st, 'statement');
  }
  const names = new Set(decls.map((d) => d.name.text));
  const defs: { [key: string]: JsonSchema } = {};
  for (const d of decls) {
    if (d.typeParameters) fail(sf, d, 'generic type');
    const body = ts.isTypeAliasDeclaration(d) ? typeSchema(sf, d.type, names) : objectSchema(sf, d.members, names);
    defs[d.name.text] = withDoc(body, d);
  }
  if (!defs.NLResult) throw new Error('gen-command-schema: NLResult is missing from the schema block');
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://iron-meridian-play.netlify.app/schema/nl-result.json',
    title: 'NLResult',
    description:
      'What a command interpreter returns for one typed or spoken order. Generated from src/shared/command-schema.ts by tools/gen-command-schema.ts; do not edit by hand.',
    $ref: '#/$defs/NLResult',
    $defs: defs,
  };
}

/** The file text: two-space JSON with a final newline. */
export function formatCommandSchema(schema: JsonSchema): string {
  return `${JSON.stringify(schema, null, 2)}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = formatCommandSchema(buildCommandSchema());
  writeFileSync(SCHEMA_OUT, text);
  console.log(`wrote ${SCHEMA_OUT} (${text.length} bytes)`);
}
