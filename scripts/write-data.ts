import { existsSync, statSync, writeFileSync } from 'node:fs';

/** Write unless the new data is under half the size of what is there (a stale or broken mirror). */
export function writeData(file: string, json: string) {
  const old = existsSync(file) ? statSync(file).size : 0;
  if (old > 10_000 && Buffer.byteLength(json) < old / 2) throw new Error(`kept old ${file}: new data is under half its size`);
  writeFileSync(file, json);
}
