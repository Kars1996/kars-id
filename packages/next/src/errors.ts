export type LockedErrorCode = 'signed_out' | 'wrong_team' | 'locked';

export class LockedError extends Error {
  override name = 'LockedError';

  constructor(
    readonly code: LockedErrorCode,
    message: string
  ) {
    super(message);
  }
}
