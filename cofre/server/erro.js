export class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export function fail(status, message, extra) {
  throw new HttpError(status, message, extra);
}
