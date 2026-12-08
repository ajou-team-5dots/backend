import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { DATA_NOT_READY_RETRY_AFTER_S, DataNotReadyException } from './data-not-ready.exception.js';

/** Adds Retry-After to the 503; the body stays Nest's default { statusCode, message, error }. */
@Catch(DataNotReadyException)
export class DataNotReadyFilter implements ExceptionFilter {
  catch(exception: DataNotReadyException, host: ArgumentsHost): void {
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(exception.getStatus())
      .set({ 'Retry-After': String(DATA_NOT_READY_RETRY_AFTER_S), 'Cache-Control': 'no-store' })
      .json(exception.getResponse());
  }
}
