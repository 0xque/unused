import { z } from 'zod';
import { baselineSchema } from '../analysis/baseline.js';

const integer = z.number().int().nonnegative();
const digest = z.string().regex(/^[0-9a-f]{64}$/u);
const usage = z.enum(['referenced', 'protected', 'uncertain', 'candidate']);
const span = z.strictObject({
  file: z.string(), start: integer, end: integer, line: z.number().int().positive(), column: z.number().int().positive()
});
const assetResult = z.strictObject({
  asset: z.strictObject({
    id: z.string(), workspaceId: z.string(), bytes: integer,
    kind: z.enum(['image', 'font', 'audio', 'video'])
  }),
  status: usage,
  evidence: z.array(z.strictObject({
    kind: z.enum(['resolved', 'pattern', 'weak', 'convention', 'policy', 'coverage']),
    code: z.string(), assetIds: z.array(z.string()), source: span.optional(), explanation: z.string()
  }))
});
const scope = z.strictObject({
  root: z.string(), workspaces: z.array(z.string()), mode: z.enum(['working-tree', 'filesystem']), excluded: z.array(z.string()),
  adapters: z.record(z.string(), z.enum(['generic', 'vite', 'next']))
});
const envelope = z.strictObject({
  schemaVersion: z.literal(1),
  complete: z.boolean(),
  diagnostics: z.array(z.strictObject({
    code: z.string(), file: z.string().optional(), offset: integer.optional(), severity: z.literal('warning').optional()
  }))
});
const duplicateFields = {
  duplicateGroups: z.array(z.strictObject({
    digest, members: z.array(z.string()).min(2), bytesEach: integer, redundantContentBytes: integer, hardlinkedMembers: z.array(z.string()).optional()
  })),
  duplicateRedundantContentBytes: integer
};
const scan = envelope.extend({
  ...duplicateFields,
  scope, scopeFingerprint: digest, positionEncoding: z.literal('utf-16'), toolVersion: z.string(),
  counts: z.strictObject({ assets: integer, referenced: integer, protected: integer, uncertain: integer, candidate: integer }),
  candidateBytes: integer, sourceFiles: integer,
  assets: z.array(assetResult)
});
export const reportSchema = z.union([
  scan,
  scan.extend({ newCandidates: z.array(z.string()), newDuplicates: z.array(z.string()) }),
  envelope.extend({ ...duplicateFields, scope, kind: z.literal('duplicates') }),
  envelope.extend({ ...assetResult.shape, scope, sourceFiles: integer, kind: z.literal('why') }),
  baselineSchema
]);
