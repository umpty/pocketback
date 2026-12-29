export type Reason =
  | 'not-a-backup'
  | 'incomplete'
  | 'unknown-version'
  | 'not-encrypted'
  | 'wrong-password'
  | 'damaged'
  | 'unsafe'
  | 'too-large';

/** A backup that cannot be opened. The message says what is wrong and what to do about it. */
export class BackupError extends Error {
  readonly reason: Reason;

  constructor(reason: Reason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BackupError';
    this.reason = reason;
  }
}
