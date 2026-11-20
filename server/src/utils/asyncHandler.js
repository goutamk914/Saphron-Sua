// Wrap async route handlers so thrown errors reach the Express error middleware.
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Small helper to throw HTTP errors with a status code. `details` (4xx only) are
// merged into the JSON body, e.g. { pending: true }.
export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export const httpError = (status, message, details) => new HttpError(status, message, details);
