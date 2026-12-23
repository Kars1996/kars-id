export type KarsIdErrorCode = 'denied' | 'expired';

export class KarsIdError extends Error {
  override name = 'KarsIdError';

  constructor(
    readonly code: KarsIdErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
  }
}
