export type KarsIdErrorCode = 'denied' | 'expired' | 'bad_token' | 'unreachable';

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
