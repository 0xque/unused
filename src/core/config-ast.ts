import ts from 'typescript';

export function properties(object: ts.ObjectLiteralExpression) {
  const entries = new Map<string, ts.Expression>();
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property) ||
        !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ||
        entries.has(property.name.text)) return undefined;
    entries.set(property.name.text, property.initializer);
  }
  return entries;
}

export function literal(node: ts.Expression, depth = 0): boolean {
  if (depth >= 16) return false;
  if (ts.isStringLiteral(node) || ts.isNumericLiteral(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(child => literal(child, depth + 1));
  if (!ts.isObjectLiteralExpression(node)) return false;
  const entries = properties(node);
  return entries !== undefined && [...entries.values()].every(child => literal(child, depth + 1));
}
