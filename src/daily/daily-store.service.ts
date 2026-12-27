import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { DataNotReadyException } from './data-not-ready.exception.js';
import { DAILY_SOURCE, type DailySource } from './daily-source.js';
import { buildSnapshot, DailyLoadError, type DailySnapshot } from './daily-snapshot.js';

/** How often `mart.data_version` is checked once the tables are loaded. */
export const WATCH_INTERVAL_MS = 60_000;
/** How soon to try again while nothing is loaded yet (startup, DB down). */
export const RETRY_INTERVAL_MS = 10_000;
/** Reads to try when data_version keeps changing during the read (a rebuild in progress). */
export const MAX_READ_ATTEMPTS = 3;
/** Longest wait before reading a data_version whose read failed again (see `failed`). */
export const MAX_BACKOFF_MS = 30 * 60_000;

/**
 * Wait before reading a failed data_version again: RETRY_INTERVAL_MS, doubled per failure of
 * that same version, up to MAX_BACKOFF_MS.
 */
export const backoffMs = (failures: number): number =>
  Math.min(RETRY_INTERVAL_MS * 2 ** Math.max(0, failures - 1), MAX_BACKOFF_MS);

/** A data_version whose full read failed, and when to try that same version again. */
interface FailedRead {
  version: string;
  /** Failed reads of this version in a row. */
  count: number;
  /** Date.now() before which the version is not read again. */
  retryAt: number;
}

/**
 * Logs what went wrong without DB text: our own errors name the table and column only, and
 * range-agg's name the table and a number. ClickHouseService already logged its error kind.
 */
const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return 'UnknownError';
  }
  if (error instanceof DailyLoadError || error.message.startsWith('range-agg:')) {
    return `${error.name}: ${error.message}`;
  }
  return error.name;
};

/**
 * Holds the daily tables in memory as one snapshot (RangeAggregator + meta + dataVersion).
 * Reads them at startup, then checks `mart.data_version` every minute and, when it changed,
 * reads everything again into a new snapshot and swaps it in. Requests keep getting the old
 * snapshot during the read and when a read fails.
 */
@Injectable()
export class DailyStore implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DailyStore.name);

  private snapshot: DailySnapshot | undefined;

  private inFlight: Promise<boolean> | undefined;

  private timer: NodeJS.Timeout | undefined;

  private stopped = false;

  /**
   * The data_version whose full read last failed (a broken table, an empty view) while an older
   * snapshot is still serving. The same version is not read again until `retryAt`, so a broken
   * rebuild does not make every check pull all tables from the shared DB. A new version is read
   * at once. Before the first snapshot there is no backoff (see check()).
   */
  private failed: FailedRead | undefined;

  constructor(@Inject(DAILY_SOURCE) private readonly source: DailySource) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.source.fixed) {
      // A snapshot file: read it before the server listens, so the first request (a serverless
      // cold start) gets data instead of 503. A broken file stops the start; nothing to watch.
      if (!(await this.refresh())) {
        throw new Error('스냅숏 파일을 읽지 못해 시작하지 않습니다. 위 로그를 확인하세요.');
      }
      return;
    }
    // Not awaited: the server starts listening at once and answers 503 until the read is done.
    this.schedule(0);
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  get isReady(): boolean {
    return this.snapshot !== undefined;
  }

  /**
   * The current snapshot. Take it once at the start of a request and use it for everything in
   * that request, so a swap halfway through cannot mix two versions.
   * @throws DataNotReadyException (503) before the first read is done
   */
  current(): DailySnapshot {
    if (!this.snapshot) {
      throw new DataNotReadyException();
    }
    return this.snapshot;
  }

  /**
   * Reads again if data_version changed (or nothing is loaded). Calls during a read share it.
   * Resolves true when a snapshot of the current version is in place, false when the read failed.
   */
  refresh(): Promise<boolean> {
    this.inFlight ??= this.check().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private schedule(delayMs: number): void {
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(() => {
      // refresh() never rejects (it logs and resolves false), so nothing is left unhandled.
      this.refresh()
        .finally(() => {
          this.schedule(this.snapshot ? WATCH_INTERVAL_MS : RETRY_INTERVAL_MS);
        })
        .catch(() => undefined);
    }, delayMs);
    // A pending check must not keep the process (or a test run) alive.
    this.timer.unref();
  }

  private async check(): Promise<boolean> {
    let version: string | undefined;
    try {
      version = await this.source.readVersion();
      if (this.snapshot?.refreshedAt === version) {
        return true;
      }
      if (this.failed?.version === version && Date.now() < this.failed.retryAt) {
        return false;
      }
      const started = performance.now();
      const next = await this.readConsistent(version, 1);
      this.snapshot = next;
      this.failed = undefined;
      const { days } = next.meta;
      this.logger.log(
        `집계표 읽기 완료: 버전 ${next.dataVersion}, 행 ${next.rowCount}, ` +
          `날짜 ${days[0] ?? ''}~${days[days.length - 1] ?? ''}(${days.length}일), ` +
          `${Math.round(performance.now() - started)}ms`,
      );
      return true;
    } catch (error) {
      let retry = '';
      // Only a failed full read backs off; a failed version check (DB down) is cheap to repeat.
      // Before the first snapshot the server answers 503, so it keeps reading every
      // RETRY_INTERVAL_MS: the deploy healthcheck (about 2 minutes) needs those retries.
      if (version !== undefined && this.snapshot) {
        const count = this.failed?.version === version ? this.failed.count + 1 : 1;
        const waitMs = backoffMs(count);
        this.failed = { version, count, retryAt: Date.now() + waitMs };
        retry = `, 같은 버전은 ${Math.round(waitMs / 1000)}초 뒤 다시 읽음`;
      }
      this.logger.error(
        `집계표 읽기 실패${this.snapshot ? '(이전 데이터로 계속 응답)' : ''}: ${describeError(error)}${retry}`,
      );
      return false;
    }
  }

  /**
   * Reads everything and checks data_version again afterwards. If it moved, the 04:00 rebuild
   * finished during the read and the rows may mix two versions, so read again.
   */
  private async readConsistent(version: string, attempt: number): Promise<DailySnapshot> {
    const raw = await this.source.readAll();
    const after = await this.source.readVersion();
    if (after === version) {
      return buildSnapshot(version, raw);
    }
    if (attempt >= MAX_READ_ATTEMPTS) {
      throw new DailyLoadError(`읽는 동안 data_version이 ${MAX_READ_ATTEMPTS}번 바뀜`);
    }
    return this.readConsistent(after, attempt + 1);
  }
}
