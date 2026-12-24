// An error with an HTTP-like status, as a server's errors have (400: refused,
// 404: no such record), so callers handle both stores the same way.
export class KedoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "KedoError";
  }
}
