import { dbState } from '../config/db.js';

const OPEN_PATHS = ['/health'];

/** While MongoDB is (re)connecting, fail API calls fast with 503 instead of hanging. */
export function requireDb(req, res, next) {
  if (OPEN_PATHS.includes(req.path) || dbState() === 'connected') return next();
  res.set('Retry-After', '5');
  return res.status(503).json({ error: 'The service is starting up or reconnecting to the database. Please retry shortly.' });
}
