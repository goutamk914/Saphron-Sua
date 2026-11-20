export function notFound(_req, res) {
  res.status(404).json({ error: 'Not found' });
}

const isBadJson = (err) => err.type === 'entity.parse.failed';
const isMongooseValidation = (err) => err.name === 'ValidationError' || err.name === 'CastError';
const isUploadError = (err) => err.name === 'MulterError';

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (isBadJson(err)) return res.status(400).json({ error: 'Malformed JSON body.' });
  if (isMongooseValidation(err)) return res.status(400).json({ error: 'Invalid input.' });
  if (err.code === 11000) return res.status(409).json({ error: 'That record already exists.' });
  if (isUploadError(err)) return res.status(400).json({ error: err.message });
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(`[error] ${req.method} ${req.originalUrl}`, err);
  if (status >= 500) return res.status(status).json({ error: 'Server error' });
  const details = err.details && typeof err.details === 'object' ? err.details : {};
  return res.status(status).json({ ...details, error: err.message || 'Request failed' });
}
