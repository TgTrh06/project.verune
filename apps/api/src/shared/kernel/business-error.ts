export type BusinessErrorCode =
  | 'VALIDATION_FAILED'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'STATE_CONFLICT'
  | 'UNPROCESSABLE_ENTITY'
  | 'RATE_LIMITED'
  | 'GATEWAY_TIMEOUT';

export interface ErrorDetail {
  field: string;
  message: string;
}

/** Contains no input text, SQL or transport/framework types. */
export class BusinessError extends Error {
  readonly safeMessage?: string;
  readonly details: ErrorDetail[];

  constructor(
    readonly code: BusinessErrorCode,
    options?: { message?: string; details?: ErrorDetail[] },
  ) {
    super(options?.message ?? code);
    this.name = 'BusinessError';
    this.safeMessage = options?.message;
    this.details = options?.details ?? [];
  }
}
