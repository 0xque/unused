import ts from 'typescript';

import { literal, properties } from './config-ast.js';

function recognizedFields(node: ts.Expression, allowed: ReadonlySet<string>) {
  if (!ts.isObjectLiteralExpression(node)) return false;
  const fields = properties(node);
  return fields !== undefined && [...fields].every(([name, value]) => allowed.has(name) && literal(value));
}

const experimental = new Set(['ppr', 'clientSegmentCache', 'inlineCss', 'useCache']);
const images = new Set(['formats', 'remotePatterns', 'domains', 'deviceSizes', 'imageSizes', 'qualities']);

export function hasDefaultNextAssetMapping(file: string, text: string): boolean {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const diagnostic = source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
  if (diagnostic.parseDiagnostics?.length) return false;
  let declaration: ts.VariableDeclaration | undefined;
  let exported: ts.Expression | undefined;
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly) continue;
    if (ts.isVariableStatement(statement) && !declaration &&
        statement.declarationList.flags & ts.NodeFlags.Const &&
        statement.declarationList.declarations.length === 1) {
      declaration = statement.declarationList.declarations[0];
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals && !exported) {
      exported = statement.expression;
    } else {
      return false;
    }
  }
  if (declaration) {
    if (!exported || !ts.isIdentifier(exported) || !ts.isIdentifier(declaration.name) ||
        exported.text !== declaration.name.text) return false;
    exported = declaration.initializer;
  }
  if (!exported || !ts.isObjectLiteralExpression(exported)) return false;
  const fields = properties(exported);
  return fields !== undefined && [...fields].every(([name, value]) => {
    if (name === 'images') return recognizedFields(value, images);
    if (name === 'experimental') return recognizedFields(value, experimental);
    return false;
  });
}
