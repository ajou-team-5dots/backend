import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ClickHouseService } from '../clickhouse/clickhouse.service.js';
import { DataNotReadyException } from '../daily/data-not-ready.exception.js';
import { DailyStore } from '../daily/daily-store.service.js';
import { HealthController } from './health.controller.js';

const setup = async ({ reachable = true, ready = true } = {}) => {
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [
      {
        provide: ClickHouseService,
        useValue: { isReachable: vi.fn().mockResolvedValue(reachable) },
      },
      {
        provide: DailyStore,
        useValue: {
          current: vi.fn(() => {
            if (!ready) {
              throw new DataNotReadyException();
            }
            return {};
          }),
        },
      },
    ],
  }).compile();
  return moduleRef.get(HealthController);
};

describe('HealthController', () => {
  it('집계표를 읽었으면 상태 ok를 돌려준다', async () => {
    expect((await setup()).check()).toEqual({ status: 'ok' });
  });

  it('집계표를 아직 못 읽었으면 503', async () => {
    const controller = await setup({ ready: false });
    expect(() => controller.check()).toThrow(DataNotReadyException);
  });

  it('DB에 닿으면 ok, 아니면 503', async () => {
    await expect((await setup()).checkDb()).resolves.toEqual({ status: 'ok' });
    await expect((await setup({ reachable: false })).checkDb()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
