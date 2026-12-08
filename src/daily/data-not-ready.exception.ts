import { ServiceUnavailableException } from '@nestjs/common';

/** Seconds a caller should wait before asking again while the tables are still being read. */
export const DATA_NOT_READY_RETRY_AFTER_S = 10;

/** 503 with Retry-After (DataNotReadyFilter) until the first read of the daily tables is done. */
export class DataNotReadyException extends ServiceUnavailableException {
  constructor() {
    super('데이터를 읽는 중입니다. 잠시 뒤 다시 요청하세요.');
  }
}
