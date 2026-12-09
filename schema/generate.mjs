import { writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { configSchema } from '../dist/core/config.js';
import { reportSchema } from '../dist/reporters/schema.js';

for (const [name, schema] of [['unused', configSchema], ['report', reportSchema]]) {
  const json = JSON.stringify(z.toJSONSchema(schema, { io: 'input' }), null, 2);
  await writeFile(new URL(`./${name}.schema.json`, import.meta.url), json + '\n');
}
