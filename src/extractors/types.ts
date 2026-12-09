export type ReferenceMode = 'module' | 'web-url' | 'file-relative' | 'glob' | 'unknown';

export interface Reference {
  mode: ReferenceMode;
  syntax: string;
  value: string;
  dynamic: boolean;
  start: number;
  end: number;
}

export interface Extraction {
  references: Reference[];
  issues: { code: string; offset: number }[];
}

export function srcset(input: string): string[] {
  const urls: string[] = [];
  const whitespace = /[\t\n\f\r ]/u;
  let index = 0;
  while (index < input.length) {
    while (index < input.length && (input[index] === ',' || whitespace.test(input[index]!))) index++;
    const start = index;
    while (index < input.length && !whitespace.test(input[index]!)) index++;
    if (start === index) break;
    const token = input.slice(start, index);
    const url = token.replace(/,+$/u, '');
    if (url) urls.push(url);
    if (url !== token) continue;
    let depth = 0;
    while (index < input.length) {
      const char = input[index++];
      if (char === '(') depth++;
      if (char === ')' && depth > 0) depth--;
      if (char === ',' && depth === 0) break;
    }
  }
  return urls;
}
