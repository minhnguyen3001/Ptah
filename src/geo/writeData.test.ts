import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { writeData } from '../../scripts/write-data';

test('a refresh keeps the old file when the new data collapses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ptah-'));
  const file = join(dir, 'tile.json');
  const full = 'x'.repeat(20_000);
  writeData(file, full);
  expect(() => writeData(file, '[]')).toThrow(/kept old/);
  expect(readFileSync(file, 'utf8')).toBe(full);
  writeData(file, 'y'.repeat(15_000));
  expect(readFileSync(file, 'utf8')).toHaveLength(15_000);
  rmSync(dir, { recursive: true });
});
