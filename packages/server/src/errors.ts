import { SimError, type ToolError, type ToolErrorCode } from '@paddock/shared';
import { errorMessage } from './util.js';

/** A refusal or error that goes back to the caller as a ToolError. */
export class ToolFailure extends Error {
  readonly code: ToolErrorCode;
  readonly details: unknown;
  constructor(code: ToolErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ToolFailure';
    this.code = code;
    this.details = details;
  }

  toToolError(): ToolError {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}

/** Maps anything thrown to a ToolError. Simulator errors keep their code in details. */
export function toToolError(err: unknown): ToolError {
  if (err instanceof ToolFailure) return err.toToolError();
  if (err instanceof SimError) {
    if (err.code === 'internal') {
      return { code: 'internal', message: `Simulator error: ${err.message}` };
    }
    return {
      code: 'sim_error',
      message: `The simulator rejected the request (${err.code}): ${err.message}`,
      details: { sim_code: err.code },
    };
  }
  return { code: 'internal', message: `Internal error: ${errorMessage(err)}` };
}
