import { Logger } from '@nestjs/common';
import { dailyRaw, FakeDailySource } from '../../test/fixtures/daily-raw.js';
import { DataNotReadyException } from './data-not-ready.exception.js';
import type { DailyRawData } from './daily-source.js';
import {
  backoffMs,
  DailyStore,
  MAX_BACKOFF_MS,
  MAX_READ_ATTEMPTS,
  RETRY_INTERVAL_MS,
  WATCH_INTERVAL_MS,
} from './daily-store.service.js';

const V1 = '2026-11-03 19:00:00.000';
const V2 = '2026-11-04 19:00:00.000';

const setup = (source = new FakeDailySource(V1)) => {
  const readVersion = vi.spyOn(source, 'readVersion');
  const readAll = vi.spyOn(source, 'readAll');
  return { store: new DailyStore(source), source, readVersion, readAll };
};

describe('DailyStore', () => {
  let logError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('읽기 전에는 current()가 503(DataNotReadyException)을 던진다', () => {
    const { store } = setup();
    expect(store.isReady).toBe(false);
    expect(() => store.current()).toThrow(DataNotReadyException);
  });

  it('refresh()로 읽고 나면 스냅숏을 준다', async () => {
    const { store } = setup();
    await expect(store.refresh()).resolves.toBe(true);
    expect(store.isReady).toBe(true);
    expect(store.current().dataVersion).toMatch(/^[0-9a-f]{12}$/);
  });

  it('data_version이 그대로면 다시 읽지 않는다', async () => {
    const { store, readAll } = setup();
    await store.refresh();
    const first = store.current();
    await store.refresh();
    expect(readAll).toHaveBeenCalledOnce();
    expect(store.current()).toBe(first);
  });

  it('data_version이 바뀌면 다시 읽어 새 스냅숏으로 바꾼다', async () => {
    const { store, source, readAll } = setup();
    await store.refresh();
    const first = store.current();
    source.version = V2;
    await store.refresh();
    expect(readAll).toHaveBeenCalledTimes(2);
    expect(store.current()).not.toBe(first);
    expect(store.current().refreshedAt).toBe(V2);
  });

  it('읽는 동안 data_version이 바뀌면 다시 읽고 새 버전으로 맞춘다', async () => {
    const { store, source, readAll } = setup();
    readAll.mockImplementationOnce(() => {
      source.version = V2; // the rebuild finished mid-read
      return Promise.resolve(dailyRaw());
    });
    await expect(store.refresh()).resolves.toBe(true);
    expect(readAll).toHaveBeenCalledTimes(2);
    expect(store.current().refreshedAt).toBe(V2);
  });

  it(`data_version이 계속 바뀌면 ${MAX_READ_ATTEMPTS}번 읽고 실패한다`, async () => {
    const { store, source, readAll } = setup();
    let n = 0;
    readAll.mockImplementation(() => {
      n += 1;
      source.version = `v${n}`;
      return Promise.resolve(dailyRaw());
    });
    await expect(store.refresh()).resolves.toBe(false);
    expect(readAll).toHaveBeenCalledTimes(MAX_READ_ATTEMPTS);
    expect(store.isReady).toBe(false);
  });

  it('다시 읽다 실패하면 이전 스냅숏으로 계속 응답하고, 로그에 값을 남기지 않는다', async () => {
    const { store, source } = setup();
    await store.refresh();
    const first = store.current();
    const broken: DailyRawData = dailyRaw();
    const [row] = broken.tables.mon;
    if (row) {
      row.enc = 'g1secretwalletaddress';
    }
    source.version = V2;
    source.data = broken;
    await expect(store.refresh()).resolves.toBe(false);
    expect(store.current()).toBe(first);
    const logged = logError.mock.calls.flat().join(' ');
    expect(logged).toContain('mart.daily_mon.enc');
    expect(logged).not.toContain('g1secret');
  });

  it('DB 오류는 오류 종류만 남긴다', async () => {
    const { store, readVersion } = setup();
    readVersion.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:8123'));
    await expect(store.refresh()).resolves.toBe(false);
    const logged = logError.mock.calls.flat().join(' ');
    expect(logged).not.toContain('10.0.0.5');
  });

  it('동시에 부른 refresh()는 읽기 한 번을 함께 쓴다', async () => {
    const { store, readAll } = setup();
    await Promise.all([store.refresh(), store.refresh(), store.refresh()]);
    expect(readAll).toHaveBeenCalledOnce();
  });

  it('첫 읽기 뒤에는 실패한 버전을 간격을 두 배씩 늘려 다시 읽고, 새 버전은 바로 읽는다', async () => {
    vi.useFakeTimers();
    const { store, source, readAll } = setup();
    await store.refresh();
    const broken = dailyRaw();
    const [row] = broken.tables.mon;
    if (row) {
      row.enc = null;
    }
    source.version = V2;
    source.data = broken;

    await expect(store.refresh()).resolves.toBe(false);
    expect(readAll).toHaveBeenCalledTimes(2);
    await store.refresh(); // same broken version, too soon: no full read
    expect(readAll).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(backoffMs(1));
    await store.refresh();
    expect(readAll).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(backoffMs(1)); // the second failure waits twice as long
    await store.refresh();
    expect(readAll).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(backoffMs(2) - backoffMs(1));
    await store.refresh();
    expect(readAll).toHaveBeenCalledTimes(4);

    source.version = '2026-11-05 19:00:00.000';
    source.data = dailyRaw();
    await expect(store.refresh()).resolves.toBe(true);
    expect(readAll).toHaveBeenCalledTimes(5);
  });

  it('첫 읽기 전에는 같은 버전이 계속 실패해도 매번 다시 읽는다(백오프 없음)', async () => {
    vi.useFakeTimers();
    const broken = dailyRaw();
    const [row] = broken.tables.mon;
    if (row) {
      row.enc = null;
    }
    const { store, source, readAll } = setup(new FakeDailySource(V1, broken));
    await expect(store.refresh()).resolves.toBe(false);
    await expect(store.refresh()).resolves.toBe(false);
    await expect(store.refresh()).resolves.toBe(false);
    expect(readAll).toHaveBeenCalledTimes(3);

    // Once the data is fixed (same version), the next read succeeds at once.
    source.data = dailyRaw();
    await expect(store.refresh()).resolves.toBe(true);
    expect(readAll).toHaveBeenCalledTimes(4);
  });

  it('첫 읽기 전에는 RETRY_INTERVAL_MS마다 다시 읽는다', async () => {
    vi.useFakeTimers();
    const { store, readAll } = setup();
    readAll.mockRejectedValue(new Error('down'));
    store.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS * 5);
    expect(readAll).toHaveBeenCalledTimes(6);
    store.onApplicationShutdown();
  });

  it('고정 출처(스냅숏 파일)는 시작 전에 다 읽고 다시 확인하지 않는다', async () => {
    vi.useFakeTimers();
    const source = Object.assign(new FakeDailySource(V1), { fixed: true });
    const { store, readVersion } = setup(source);
    await store.onApplicationBootstrap();
    expect(store.isReady).toBe(true);
    const calls = readVersion.mock.calls.length;
    await vi.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 3);
    expect(readVersion).toHaveBeenCalledTimes(calls);
    store.onApplicationShutdown();
  });

  it('고정 출처를 못 읽으면 시작하지 않는다', async () => {
    const source = Object.assign(new FakeDailySource(V1), { fixed: true });
    const { store, readAll } = setup(source);
    readAll.mockRejectedValue(new Error('broken'));
    await expect(store.onApplicationBootstrap()).rejects.toThrow('스냅숏 파일');
    expect(logError).toHaveBeenCalled();
  });

  it('재시도 간격은 RETRY_INTERVAL_MS부터 두 배씩, MAX_BACKOFF_MS에서 멈춘다', () => {
    expect(backoffMs(1)).toBe(RETRY_INTERVAL_MS);
    expect(backoffMs(2)).toBe(RETRY_INTERVAL_MS * 2);
    expect(backoffMs(50)).toBe(MAX_BACKOFF_MS);
  });

  describe('주기 확인', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('시작하면 바로 읽고, 그 뒤로 1분마다 data_version을 확인한다', async () => {
      const { store, readVersion } = setup();
      store.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.isReady).toBe(true);
      const calls = readVersion.mock.calls.length;
      await vi.advanceTimersByTimeAsync(WATCH_INTERVAL_MS - 1);
      expect(readVersion).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(readVersion).toHaveBeenCalledTimes(calls + 1);
      store.onApplicationShutdown();
    });

    it('아직 못 읽었으면 더 짧은 간격으로 다시 시도한다', async () => {
      const { store, readVersion } = setup();
      readVersion.mockRejectedValueOnce(new Error('down'));
      store.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.isReady).toBe(false);
      await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS);
      expect(store.isReady).toBe(true);
      store.onApplicationShutdown();
    });

    it('종료하면 더 확인하지 않는다', async () => {
      const { store, readVersion } = setup();
      store.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(0);
      store.onApplicationShutdown();
      const calls = readVersion.mock.calls.length;
      await vi.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 3);
      expect(readVersion).toHaveBeenCalledTimes(calls);
    });
  });
});
