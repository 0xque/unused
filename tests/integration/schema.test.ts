import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { scan, scanDuplicates } from '../../src/core/engine.js';
import { configSchema } from '../../src/core/config.js';
import { reportSchema } from '../../src/reporters/schema.js';

test('checked-in schemas match the validators and the demo reports validate', async () => {
  const root = fileURLToPath(new URL('../fixtures/vite-demo', import.meta.url));
  expect(reportSchema.safeParse(await scan({ root })).success).toBe(true);
  expect(reportSchema.safeParse(await scanDuplicates({ root })).success).toBe(true);
  for (const [name, schema] of [['unused', configSchema], ['report', reportSchema]] as const) {
    const path = new URL(`../../schema/${name}.schema.json`, import.meta.url);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(z.toJSONSchema(schema, { io: 'input' }));
  }
});
