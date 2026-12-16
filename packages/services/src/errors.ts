/** A failure with an HTTP status and a stable code; API and MCP turn it into their own error shape. */
export class ServiceError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 412 | 413 | 422 | 428 | 429 | 503,
    readonly code: string,
    message: string,
    /** Seconds until a retry may succeed (429); the API sends it as `Retry-After`. */
    readonly extra: { retryAfter?: number } = {},
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

export const notFound = (what = 'Nicht gefunden') => new ServiceError(404, 'not_found', what);
export const forbidden = (code = 'forbidden', message = 'Keine Berechtigung') => new ServiceError(403, code, message);
export const badRequest = (message: string) => new ServiceError(400, 'bad_request', message);
