import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { db } from '../db.js';

const ephemeralSecret = crypto.randomBytes(32).toString('hex');
const JWT_ALGORITHM = 'HS256';

export function getJwtSecret() {
  return process.env.JWT_SECRET || ephemeralSecret;
}

export function signAuthToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      role: user.role,
      grade: user.grade,
      department: user.department,
      tv: Number(user.token_version || 0)
    },
    getJwtSecret(),
    { algorithm: JWT_ALGORITHM, expiresIn: '12h' }
  );
}

function loadActiveUser(payload) {
  const userId = Number.parseInt(payload?.id, 10);
  if (!Number.isInteger(userId) || userId <= 0) return null;
  const row = db
    .prepare('SELECT id, username, role, grade, department, token_version FROM users WHERE id = ?')
    .get(userId);
  if (!row) return null;
  if (Number(row.token_version || 0) !== Number(payload?.tv ?? 0)) return null;
  return row;
}

/**
 * Attaches req.user if a valid Bearer token is present, otherwise leaves req.user = null.
 * Re-validates the account and current role against the database to prevent stale privilege use.
 */
export function optionalAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    req.user = null;
    return next();
  }
  const token = header.slice(7).trim();
  if (!token || token.length > 2048) {
    req.user = null;
    return next();
  }
  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: [JWT_ALGORITHM] });
    req.user = loadActiveUser(payload);
  } catch {
    req.user = null;
  }
  return next();
}

/**
 * Requires a valid authenticated user.
 */
export function requireAuth(req, res, next) {
  optionalAuth(req, res, () => {
    if (!req.user) {
      return res.status(401).json({ error: '請先登入系統 (Authentication required)' });
    }
    return next();
  });
}

/**
 * Requires an active admin user (verified against current database role).
 */
export function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ error: '需要管理者權限 (Admin access required)' });
    }
    return next();
  });
}
