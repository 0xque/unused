import ts from 'typescript';
import { literal, properties } from './config-ast.js';
import { repoPath } from './paths.js';

const harmless = new Map([
  ['server', new Set(['host', 'port', 'strictPort', 'open'])],
  ['preview', new Set(['host', 'port', 'strictPort', 'open'])],
  ['test', new Set(['globals', 'environment', 'setupFiles', 'include', 'exclude', 'coverage'])],
  ['optimizeDeps', new Set(['include', 'exclude'])]
]);

function literalOptions(node: ts.Expression, names: Set<string>) {
  const fields = ts.isObjectLiteralExpression(node) && properties(node);
  return !!fields && [...fields].every(([key, value]) => names.has(key) && literal(value));
}

function supportedBuild(node: ts.Expression) {
  const build = ts.isObjectLiteralExpression(node) && properties(node);
  if (!build) return false;
  for (const [key, value] of build) {
    if (key !== 'rollupOptions' || !ts.isObjectLiteralExpression(value)) return false;
    const rollup = properties(value);
    if (!rollup || ![...rollup].every(([name, field]) => {
      if (name === 'external') return literal(field);
      return name === 'output' && literalOptions(field, new Set(['experimentalMinChunkSize']));
    })) return false;
  }
  return true;
}

interface ViteMapping {
  publicRoots: { directory: string; urlPrefix: string }[];
  usesTypeScriptPaths: boolean;
}

export function readViteMapping(file: string, text: string): ViteMapping | undefined {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const diagnostic = source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
  if (diagnostic.parseDiagnostics?.length) return;

  let wrapper: string | undefined;
  let exported: ts.Expression | undefined;
  const plugins = new Map<string, string>();
  let usesTypeScriptPaths = false;
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly) continue;
      const module = statement.moduleSpecifier.text;
      if (module === 'vite' && !clause?.name && clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        const [entry] = clause.namedBindings.elements;
        if (wrapper || clause.namedBindings.elements.length !== 1 || !entry || entry.isTypeOnly ||
            (entry.propertyName ?? entry.name).text !== 'defineConfig') return;
        wrapper = entry.name.text;
      } else if ((module === '@vitejs/plugin-react' || module === 'vite-tsconfig-paths') &&
          clause?.name && !clause.namedBindings) {
        if (plugins.has(clause.name.text)) return;
        plugins.set(clause.name.text, module);
      } else {
        return;
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals && !exported) {
      exported = statement.expression;
    } else {
      return;
    }
  }
  if (exported && ts.isCallExpression(exported) && ts.isIdentifier(exported.expression) &&
      exported.expression.text === wrapper && exported.arguments.length === 1) {
    exported = exported.arguments[0];
  }
  if (!exported || !ts.isObjectLiteralExpression(exported)) return;
  const fields = properties(exported);
  if (!fields) return;
  let directory: string | undefined = 'public';
  for (const [key, value] of fields) {
    const options = harmless.get(key);
    if (options && literalOptions(value, options)) continue;
    if (key === 'plugins' && ts.isArrayLiteralExpression(value)) {
      for (const child of value.elements) {
        if (!ts.isCallExpression(child) || !ts.isIdentifier(child.expression) ||
            !plugins.has(child.expression.text) || child.arguments.length !== 0) return;
        usesTypeScriptPaths ||= plugins.get(child.expression.text) === 'vite-tsconfig-paths';
      }
      continue;
    }
    if (key === 'build' && supportedBuild(value)) continue;
    if (key === 'base' && ts.isStringLiteral(value) && ['', './', '/'].includes(value.text)) continue;
    if (key === 'publicDir') {
      if (value.kind === ts.SyntaxKind.FalseKeyword) {
        directory = undefined;
      } else if (ts.isStringLiteral(value) && value.text) {
        try {
          directory = repoPath(value.text);
        } catch {
          return;
        }
      } else {
        return;
      }
    } else {
      return;
    }
  }

  return {
    publicRoots: directory === undefined ? [] : [{ directory, urlPrefix: '/' }],
    usesTypeScriptPaths
  };
}
