import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { checkedStat, inside } from '../core/paths.js';
import type { InventoryAsset, InventoryIssue } from '../core/inventory.js';

export interface DuplicateGroup {
  digest: string;
  members: string[];
  bytesEach: number;
  redundantContentBytes: number;
  hardlinkedMembers?: string[];
}

interface HashedAsset extends InventoryAsset { snapshot: Stats }

function sameFile(a: Stats, b: Stats) {
  return a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

const chunkSize = 64 * 1024;

async function checkedRead<T>(
  root: string, asset: InventoryAsset & { snapshot?: Stats },
  read: (handle: Awaited<ReturnType<typeof open>>, stat: Stats) => Promise<T>
): Promise<T> {
  const listed = await checkedStat(root, asset.id);
  if (!listed.isFile() || listed.size !== asset.bytes) throw new Error('Asset changed');
  const handle = await open(inside(root, asset.id), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await handle.stat();
    if (!before.isFile() || !sameFile(before, listed) ||
        (asset.snapshot && !sameFile(before, asset.snapshot))) {
      throw new Error('Asset changed');
    }
    const value = await read(handle, before);
    const after = await handle.stat();
    if (!sameFile(before, after)) {
      throw new Error('Asset changed');
    }
    return value;
  } finally {
    await handle.close();
  }
}

async function readChunk(handle: Awaited<ReturnType<typeof open>>, buffer: Buffer, offset: number, size: number) {
  let received = 0;
  while (received < size) {
    const { bytesRead } = await handle.read(buffer, received, size - received, offset + received);
    if (!bytesRead) throw new Error('Unexpected end of asset');
    received += bytesRead;
  }
  return buffer.subarray(0, size);
}

function bucket<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const entries = map.get(key) ?? [];
  entries.push(value);
  map.set(key, entries);
}

export async function findDuplicates(root: string, assets: InventoryAsset[], concurrency: number, signal?: AbortSignal) {
  const diagnostics: InventoryIssue[] = [];
  const groups: DuplicateGroup[] = [];
  const sizes = new Map<number, InventoryAsset[]>();
  for (const asset of assets) bucket(sizes, asset.bytes, asset);
  const candidates = [...sizes.values()].filter(entries => entries.length > 1).flat();
  const digests = new Map<string, HashedAsset[]>();
  for (let offset = 0; offset < candidates.length; offset += concurrency) {
    const hashed = await Promise.all(candidates.slice(offset, offset + concurrency).map(async asset => {
      try {
        const { digest, snapshot } = await checkedRead(root, asset, async (handle, snapshot) => {
          const hash = createHash('sha256');
          const buffer = Buffer.alloc(chunkSize);
          for (let position = 0; position < asset.bytes; position += chunkSize) {
            signal?.throwIfAborted();
            hash.update(await readChunk(handle, buffer, position, Math.min(chunkSize, asset.bytes - position)));
          }
          return { digest: hash.digest('hex'), snapshot };
        });
        return { digest, asset, snapshot };
      } catch {
        signal?.throwIfAborted();
        return { asset };
      }
    }));
    for (const { asset, digest, snapshot } of hashed) {
      if (digest && snapshot) bucket(digests, `${asset.bytes}:${digest}`, { ...asset, snapshot });
      else diagnostics.push({ code: 'duplicate.read', file: asset.id });
    }
  }
  for (const [key, items] of digests) {
    const partitions: HashedAsset[][] = [];
    for (const asset of items) {
      signal?.throwIfAborted();
      let equal: HashedAsset[] | undefined;
      try {
        for (const partition of partitions) {
          const representative = partition[0]!;
          const matches = await checkedRead(root, asset, first =>
            checkedRead(root, representative, async second => {
              const left = Buffer.alloc(chunkSize);
              const right = Buffer.alloc(chunkSize);
              for (let offset = 0; offset < asset.bytes; offset += chunkSize) {
                signal?.throwIfAborted();
                const length = Math.min(chunkSize, asset.bytes - offset);
                if (!(await readChunk(first, left, offset, length)).equals(await readChunk(second, right, offset, length))) {
                  return false;
                }
              }
              return true;
            }));
          if (matches) {
            equal = partition;
            break;
          }
        }
      } catch {
        signal?.throwIfAborted();
        diagnostics.push({ code: 'duplicate.compare', file: asset.id });
        partitions.length = 0;
        break;
      }
      if (equal) equal.push(asset);
      else partitions.push([asset]);
    }
    for (const partition of partitions) {
      if (partition.length < 2) continue;
      const members = partition.map(asset => asset.id).sort();
      const bytesEach = partition[0]!.bytes;
      const links = new Map<string, string[]>();
      for (const { id, snapshot } of partition) {
        if (snapshot.nlink > 1 && snapshot.ino !== 0) bucket(links, `${snapshot.dev}:${snapshot.ino}`, id);
      }
      const hardlinkedMembers = [...links.values()].filter(paths => paths.length > 1).flat().sort();
      groups.push({
        digest: key.split(':')[1]!, members, bytesEach, redundantContentBytes: (members.length - 1) * bytesEach,
        ...(hardlinkedMembers.length ? { hardlinkedMembers } : {})
      });
    }
  }
  groups.sort((a, b) => a.members[0]! < b.members[0]! ? -1 : 1);
  return { groups, diagnostics };
}
