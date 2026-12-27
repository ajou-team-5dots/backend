import { readFile } from 'node:fs/promises';

import type { DailyRawData, DailySource } from './daily-source.js';
import { decodeSnapshot, type SnapshotFile } from './snapshot-file.js';

/**
 * DATA_SOURCE=file: the daily tables from a snapshot file (`pnpm snapshot:dump`), no DB.
 * The file never changes while the server runs, so it is read once and DailyStore does not
 * watch it (fixed).
 */
export class FileDailySource implements DailySource {
  readonly fixed = true;

  private readonly path: string;

  private file: Promise<Pick<SnapshotFile, 'refreshedAt' | 'data'>> | undefined;

  constructor(path: string) {
    this.path = path;
  }

  async readVersion(): Promise<string> {
    return (await this.load()).refreshedAt;
  }

  async readAll(): Promise<DailyRawData> {
    return (await this.load()).data;
  }

  private load(): Promise<Pick<SnapshotFile, 'refreshedAt' | 'data'>> {
    this.file ??= readFile(this.path).then(decodeSnapshot);
    return this.file;
  }
}
