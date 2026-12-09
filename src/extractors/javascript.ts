import ts from 'typescript';
import { properties } from '../core/config-ast.js';
import type { Extraction, ReferenceMode } from './types.js';
import { extractCss } from './css.js';
import { srcset } from './types.js';

const urlProps = new Set(['src', 'srcSet', 'srcset', 'poster', 'href', 'data', 'backgroundImage']);
const wildcard = '\u0000';
const maxValueLength = 4096;
const bounded = (value: string) => value.length <= maxValueLength ? value : wildcard;

function literal(expression: ts.Expression, bindings: ReadonlyMap<string, ts.Expression>, depth = 0): string {
  if (depth >= 8) return wildcard;
  if (ts.isStringLiteralLike(expression)) return bounded(expression.text);
  if (ts.isIdentifier(expression)) {
    const initializer = bindings.get(expression.text);
    if (initializer) return literal(initializer, bindings, depth + 1);
  }
  if (ts.isParenthesizedExpression(expression)) return literal(expression.expression, bindings, depth + 1);
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return bounded(literal(expression.left, bindings, depth + 1) + literal(expression.right, bindings, depth + 1));
  }
  if (ts.isTemplateExpression(expression)) {
    let value = expression.head.text;
    for (const span of expression.templateSpans) {
      value += literal(span.expression, bindings, depth + 1) + span.literal.text;
      if (value.length > maxValueLength) return wildcard;
    }
    return bounded(value);
  }
  return wildcard;
}

function importMeta(expression: ts.Node) {
  return ts.isMetaProperty(expression) && expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    expression.name.text === 'meta';
}

function supportedGlobOptions(node: ts.Expression) {
  const options = ts.isObjectLiteralExpression(node) && properties(node);
  return !!options && [...options].every(([key, value]) => key === 'eager'
    ? value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword
    : (key === 'import' || key === 'query') && ts.isStringLiteral(value));
}

function isInlineJsxStyle(object: ts.Node) {
  if (!ts.isObjectLiteralExpression(object)) return false;
  let node: ts.Node = object;
  while (ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent) ||
         ts.isSatisfiesExpression(node.parent)) node = node.parent;
  const initializer = node.parent;
  return ts.isJsxExpression(initializer) && ts.isJsxAttribute(initializer.parent) &&
    ts.isIdentifier(initializer.parent.name) && initializer.parent.name.text === 'style';
}

export function extractJavaScript(file: string, text: string, customProps: string[] = []): Extraction {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const diagnostics = (source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
  if (diagnostics.length) return {
    references: [],
    issues: diagnostics.map(item => ({ code: 'js.parse', offset: item.start ?? 0 }))
  };

  const props = new Set([...urlProps, ...customProps]);
  const references: Extraction['references'] = [];
  const issues: Extraction['issues'] = [];
  const consumed = new Set<ts.Node>();
  const globalNames = new Set(['URL', 'require']);
  const bindingCounts = new Map<string, number>();
  const importedAssets = new Set<string>();
  function findBindings(node: ts.Node) {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) ||
           ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) ||
           ts.isClassExpression(parent) || ts.isImportClause(parent) || ts.isImportSpecifier(parent) ||
           ts.isNamespaceImport(parent) || ts.isImportEqualsDeclaration(parent)) && parent.name === node) {
        bindingCounts.set(node.text, (bindingCounts.get(node.text) ?? 0) + 1);
      }
    }
    ts.forEachChild(node, findBindings);
  }
  findBindings(source);
  const constants = new Map<string, ts.Expression>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer && bindingCounts.get(declaration.name.text) === 1) {
        constants.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  const shadowed = (name: string) => globalNames.has(name) && bindingCounts.has(name);

  function emit(expression: ts.Expression, syntax: string, mode: ReferenceMode, list = false,
    value = literal(expression, constants)) {
    consumed.add(expression);
    const dynamic = value.includes(wildcard);
    for (const item of list && !dynamic ? srcset(value) : [value]) {
      references.push({
        syntax, mode, value: item.length > 4096 ? wildcard : item,
        dynamic: dynamic || item.length > 4096,
        start: expression.getStart(source), end: expression.end
      });
    }
  }

  function emitProp(name: string, expression: ts.Expression, syntax: string, inlineBackground = false) {
    if (name === 'backgroundImage' || inlineBackground) {
      const value = literal(expression, constants);
      if (!value.includes(wildcard)) {
        consumed.add(expression);
        const property = inlineBackground ? 'background' : 'background-image';
        const css = extractCss(`x{${property}:${value}}`);
        references.push(...css.references.map(ref => ({
          ...ref, syntax, start: expression.getStart(source), end: expression.end
        })));
        issues.push(...css.issues.map(issue => ({ ...issue, offset: expression.getStart(source) })));
        return;
      }
      if (inlineBackground) {
        // A runtime CSS fragment could supply the URL or the entire declaration value.
        emit(expression, syntax, 'web-url', false, wildcard);
        return;
      }
    }
    emit(expression, syntax, 'web-url', /^srcset$/iu.test(name));
  }

  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (!(ts.isExportDeclaration(node) && node.isTypeOnly) && !(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)) {
        emit(node.moduleSpecifier, ts.isImportDeclaration(node) ? 'js.import' : 'js.export', 'module');
        if (ts.isImportDeclaration(node) && node.importClause?.name && ts.isStringLiteral(node.moduleSpecifier) &&
            /\.(?:png|jpe?g|webp|avif|gif|svg|ico|bmp|woff2?|ttf|otf|eot|mp3|wav|ogg|flac|m4a|mp4|webm|mov|m4v)(?:[?#]|$)/iu.test(node.moduleSpecifier.text)) {
          importedAssets.add(node.importClause.name.text);
        }
      } else {
        consumed.add(node.moduleSpecifier);
      }
    } else if (ts.isCallExpression(node) && node.arguments[0]) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword) emit(node.arguments[0], 'js.dynamic-import', 'module');
      if (ts.isIdentifier(callee) && callee.text === 'require') {
        emit(node.arguments[0], 'js.require', shadowed('require') ? 'unknown' : 'module');
      }
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'glob' && importMeta(callee.expression)) {
        const argument = node.arguments[0];
        const options = node.arguments[1];
        if (node.arguments.length > 2 || (options && !supportedGlobOptions(options))) {
          issues.push({ code: 'js.glob-options', offset: node.getStart(source) });
        } else if (ts.isArrayLiteralExpression(argument)) {
          argument.elements.forEach(item => emit(item, 'js.glob', 'glob'));
        } else {
          emit(argument, 'js.glob', 'glob');
        }
      }
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL') {
      const [path, base] = node.arguments ?? [];
      if (path && base && ts.isPropertyAccessExpression(base) && base.name.text === 'url' && importMeta(base.expression)) {
        emit(path, 'js.new-url', shadowed('URL') ? 'unknown' : 'file-relative');
      }
    } else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && props.has(node.name.text) && node.initializer) {
      const expression = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (expression && !(ts.isIdentifier(expression) && importedAssets.has(expression.text) &&
          bindingCounts.get(expression.text) === 1)) {
        emitProp(node.name.text, expression, 'jsx.attribute');
      }
    }
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
      const name = node.name.text;
      const inlineBackground = name === 'background' && isInlineJsxStyle(node.parent);
      if (inlineBackground || props.has(name)) {
        const value = literal(node.initializer, constants);
        if (inlineBackground || value !== wildcard || name === 'backgroundImage' || customProps.includes(name)) {
          emitProp(name, node.initializer, 'js.property', inlineBackground);
        }
      }
    }
    if (!consumed.has(node) && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))) {
      const value = literal(node, constants);
      if (/[./\\]/u.test(value)) emit(node, 'js.literal', 'unknown');
    }
    if (!consumed.has(node)) ts.forEachChild(node, visit);
  }

  visit(source);
  return { references, issues };
}
