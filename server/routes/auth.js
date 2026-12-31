import express from 'express';
import { db, hashPassword, verifyPassword } from '../db.js';
import { requireAuth, signAuthToken } from '../middleware/auth.js';

const router = express.Router();
const DUMMY_PASSWORD_HASH = hashPassword('ntunhs-timing-equalization-dummy');
const USERNAME_PATTERN = /^[A-Za-z0-9._@-]{3,64}$/;
const MAX_PASSWORD_LENGTH = 128;
const MAX_COMPLETED_COURSES = 300;

function parseCompletedCourses(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function getCompletedCourseDetails(codes) {
  if (!Array.isArray(codes) || codes.length === 0) return [];
  const stmt = db.prepare(
    'SELECT code, name_zh, name_en, credits, category, department, tags FROM courses WHERE code = ? LIMIT 1'
  );
  const details = [];
  const seen = new Set();
  for (const rawCode of codes) {
    const code = String(rawCode).trim();
    if (!code || seen.has(code)) continue;
    const row = stmt.get(code);
    if (row) {
      seen.add(code);
      details.push(row);
    }
  }
  return details;
}

function sanitizeUser(row) {
  const completedCourses = parseCompletedCourses(row.completed_courses);
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    name: row.name,
    department: row.department,
    grade: row.grade,
    completed_courses: completedCourses,
    completed_course_details: getCompletedCourseDetails(completedCourses)
  };
}

router.post('/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (!username || !password || username.length > 64 || password.length > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({ error: '請輸入有效的帳號與密碼' });
  }

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  // Equalize scrypt verification timing when the account does not exist
  const valid = user
    ? verifyPassword(password, user.password_hash)
    : (verifyPassword(password, DUMMY_PASSWORD_HASH), false);

  if (!valid) {
    return res.status(401).json({ error: '帳號或密碼錯誤' });
  }

  const token = signAuthToken(user);
  return res.json({ token, user: sanitizeUser(user) });
});

router.post('/register', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const name = String(req.body?.name || '').trim();
  const department = String(req.body?.department || '資訊管理系 (22140)').trim();
  const grade = Number.parseInt(req.body?.grade, 10) || 1;

  if (!USERNAME_PATTERN.test(username) || password.length < 8 || password.length > MAX_PASSWORD_LENGTH || !name || name.length > 80 || department.length > 100) {
    return res.status(400).json({ error: '帳號需為 3–64 碼英數或 ._-@、密碼 8–128 碼且需填寫姓名' });
  }

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) {
    return res.status(409).json({ error: '此帳號已被註冊' });
  }

  const info = db
    .prepare(
      'INSERT INTO users (username, password_hash, role, name, department, grade) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(username, hashPassword(password), 'student', name, department, Math.min(Math.max(grade, 1), 7));

  const created = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  const token = signAuthToken(created);

  return res.status(201).json({ token, user: sanitizeUser(created) });
});

router.get('/me', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: '找不到使用者' });
  return res.json({ user: sanitizeUser(user) });
});

router.post('/completed-courses/toggle', requireAuth, (req, res) => {
  const courseCode = String(req.body?.courseCode || '').trim();
  if (!courseCode || courseCode.length > 64) {
    return res.status(400).json({ error: '請提供有效的課程代碼 (courseCode)' });
  }

  const user = db.prepare('SELECT completed_courses FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: '找不到使用者' });

  const list = parseCompletedCourses(user.completed_courses);
  const idx = list.indexOf(courseCode);
  let completed = false;
  if (idx >= 0) {
    list.splice(idx, 1);
    completed = false;
  } else {
    if (list.length >= MAX_COMPLETED_COURSES) {
      return res.status(400).json({ error: `已修課程備註數量已達上限 (${MAX_COMPLETED_COURSES})` });
    }
    list.push(courseCode);
    completed = true;
  }

  db.prepare('UPDATE users SET completed_courses = ? WHERE id = ?').run(JSON.stringify(list), req.user.id);
  return res.json({
    completed,
    completed_courses: list,
    completed_course_details: getCompletedCourseDetails(list)
  });
});

export default router;
