export function notFound(_req, res) {
  res.status(404).json({ error: 'Not found' });
}

const MESSAGE_LOG_MAX = 200;
const isBadJson = (err) => err.type === 'entity.parse.failed';
const isTooLarge = (err) => err.type === 'entity.too.large' || err.code === 'LIMIT_FILE_SIZE';
const isMongooseValidation = (err) => err.name === 'ValidationError' || err.name === 'CastError';
const isUploadError = (err) => err.name === 'MulterError';

/**
 * One log line for a server error: method, path WITHOUT query string, request id and the
 * error's name/code/message. Never bodies, headers, emails or names (pure; exported for tests).
 */
export function errorLogLine(err, req) {
  const path = String(req.originalUrl || req.url || '').split('?')[0];
  const code = err?.code !== undefined ? ` code=${err.code}` : '';
  const message = String(err?.message || '').replace(/\s+/g, ' ').slice(0, MESSAGE_LOG_MAX);
  return `[error] ${req.method} ${path} id=${req.id || '-'} ${err?.name || 'Error'}${code}: ${message}`;
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (isBadJson(err)) return res.status(400).json({ error: 'Malformed JSON body.' });
  if (isTooLarge(err)) return res.status(413).json({ error: 'The request or file is too large.' });
  if (isMongooseValidation(err)) return res.status(400).json({ error: 'Invalid input.' });
  if (err.code === 11000) return res.status(409).json({ error: 'That record already exists.' });
  if (isUploadError(err)) return res.status(400).json({ error: err.message });
  const status = err.status || err.statusCode || 500;
  if (status >= 500) {
    console.error(errorLogLine(err, req));
    return res.status(status).json({ error: 'Server error' });
  }
  const details = err.details && typeof err.details === 'object' ? err.details : {};
  return res.status(status).json({ ...details, error: err.message || 'Request failed' });
}
