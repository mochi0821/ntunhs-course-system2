import express from 'express';
import rateLimit from 'express-rate-limit';
import { db, computePeriodMask } from '../db.js';
import { optionalAuth, requireAdmin } from '../middleware/auth.js';

const router = express.Router();
const MAX_IMPORT_BATCH = 500;
const coursesLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false
});

function parseBoundedInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parseCredits(value, fallback = 2) {
  return parseBoundedInt(value, fallback, 0, 30);
}

function trimString(value, fallback = '', maxLen = 200) {
  const raw = value === undefined || value === null ? fallback : String(value);
  return raw.trim().slice(0, maxLen);
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, '\\$&');
}

function attachCourseDetails(courses, user) {
  const progStmt = db.prepare(`
    SELECT p.code, p.name, p.name_en
    FROM programs p
    JOIN course_programs cp ON cp.program_id = p.id
    WHERE cp.course_id = ?
  `);
  const teacherStmt = db.prepare('SELECT * FROM teachers WHERE name = ?');

  let userRow = null;
  let completed = [];
  if (user?.id) {
    userRow = db.prepare('SELECT grade, completed_courses FROM users WHERE id = ?').get(user.id);
    if (userRow) {
      try {
        completed = JSON.parse(userRow.completed_courses || '[]');
      } catch {
        completed = [];
      }
    }
  }

  return courses.map((c) => {
    const programs = progStmt.all(c.id);
    const teacher = teacherStmt.get(c.teacher_name) || null;

    let eligible = true;
    let reasonZh = null;
    let reasonEn = null;

    if (userRow) {
      if (userRow.grade < c.min_grade) {
        eligible = false;
        reasonZh = c.restriction_note_zh || `不符修課資格：本課程僅限 ${c.min_grade} 年級以上學生修習`;
        reasonEn = c.restriction_note_en || `Ineligible: Restricted to Year ${c.min_grade}+ students`;
      } else if (c.prerequisite_code && !completed.includes(c.prerequisite_code)) {
        eligible = false;
        reasonZh = c.restriction_note_zh || `不符修課資格：需先修畢先修科目 (${c.prerequisite_code})`;
        reasonEn = c.restriction_note_en || `Ineligible: Prerequisite (${c.prerequisite_code}) required`;
      }
    }

    return {
      ...c,
      programs,
      teacher,
      eligibility: {
        eligible,
        reason_zh: reasonZh,
        reason_en: reasonEn
      }
    };
  });
}

router.get('/meta', (_req, res) => {
  const semesters = db.prepare('SELECT DISTINCT semester FROM courses ORDER BY semester DESC').all().map((r) => r.semester);
  const departments = db.prepare('SELECT DISTINCT department FROM courses ORDER BY department').all().map((r) => r.department);
  const categories = db.prepare('SELECT DISTINCT category FROM courses ORDER BY category').all().map((r) => r.category);
  const programs = db.prepare('SELECT id, code, name, name_en, required_credits FROM programs ORDER BY id').all();
  res.json({ semesters, departments, categories, programs });
});

router.get('/', coursesLimiter, optionalAuth, (req, res) => {
  const semester = trimString(req.query.semester, '', 32);
  const department = trimString(req.query.department, '', 120);
  const category = trimString(req.query.category, '', 80);
  const grade = Number.parseInt(req.query.grade, 10);
  const tag = trimString(req.query.tag, '', 80);
  const program = trimString(req.query.program, '', 64);
  const weekday = Number.parseInt(req.query.weekday, 10);
  const periods = trimString(req.query.periods, '', 64);
  const matchMode = req.query.matchMode === 'flexible' ? 'flexible' : 'strict';
  const keyword = trimString(req.query.keyword, '', 100);
  const hideConflicts = req.query.hideConflicts === 'true';
  const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 50);

  const where = [];
  const params = [];

  if (semester && semester !== 'ALL') {
    where.push('c.semester = ?');
    params.push(semester);
  }
  if (department && department !== 'ALL') {
    where.push('c.department = ?');
    params.push(department);
  }
  if (category && category !== 'ALL') {
    where.push('c.category = ?');
    params.push(category);
  }
  if (Number.isInteger(grade) && grade >= 1 && grade <= 7) {
    where.push('c.grade = ?');
    params.push(grade);
  }
  if (tag && tag !== 'ALL') {
    where.push("c.tags LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(tag)}%`);
  }
  if (Number.isInteger(weekday) && weekday >= 1 && weekday <= 7) {
    where.push('c.weekday = ?');
    params.push(weekday);
  }
  if (periods) {
    const queryMask = computePeriodMask(periods);
    if (queryMask > 0) {
      if (matchMode === 'strict') {
        // Every period of the course must fall inside the selected period mask
        where.push('(c.period_mask & ?) = c.period_mask AND c.period_mask > 0');
        params.push(queryMask);
      } else {
        // Overlaps with at least one selected period
        where.push('(c.period_mask & ?) > 0');
        params.push(queryMask);
      }
    }
  }
  if (keyword) {
    const like = `%${escapeLike(keyword)}%`;
    where.push("(c.name_zh LIKE ? ESCAPE '\\' OR c.name_en LIKE ? ESCAPE '\\' OR c.code LIKE ? ESCAPE '\\' OR c.teacher_name LIKE ? ESCAPE '\\' OR c.teacher_en LIKE ? ESCAPE '\\')");
    params.push(like, like, like, like, like);
  }
  if (program && program !== 'ALL') {
    where.push(`EXISTS (
      SELECT 1 FROM course_programs cp
      JOIN programs p ON p.id = cp.program_id
      WHERE cp.course_id = c.id AND p.code = ?
    )`);
    params.push(program);
  }

  const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const allRows = db.prepare(`SELECT c.* FROM courses c ${whereClause} ORDER BY c.id ASC`).all(...params);

  let filteredRows = allRows;
  if (hideConflicts && req.user?.id) {
    const scheduled = db
      .prepare(`
        SELECT c.id, c.semester, c.weekday, c.period_mask
        FROM user_schedules us
        JOIN courses c ON c.id = us.course_id
        WHERE us.user_id = ?
      `)
      .all(req.user.id);

    filteredRows = allRows.filter((course) => {
      return !scheduled.some(
        (s) => s.id !== course.id && s.semester === course.semester && s.weekday === course.weekday && (s.period_mask & course.period_mask) > 0
      );
    });
  }

  const total = filteredRows.length;
  const offset = (page - 1) * limit;
  const paged = filteredRows.slice(offset, offset + limit);

  res.json({
    items: attachCourseDetails(paged, req.user),
    total,
    page,
    limit,
    totalPages: Math.max(Math.ceil(total / limit), 1)
  });
});

router.post('/', coursesLimiter, requireAdmin, (req, res) => {
  const b = req.body || {};
  const code = trimString(b.code, '', 64);
  const semester = trimString(b.semester, '1151', 16) || '1151';
  const department = trimString(b.department, '資訊管理系 (22140)', 120) || '資訊管理系 (22140)';
  const nameZh = trimString(b.name_zh, '', 200);
  const nameEn = trimString(b.name_en, nameZh, 200) || nameZh;
  const credits = parseCredits(b.credits);
  const category = trimString(b.category, '專業選修(系所)', 80) || '專業選修(系所)';
  const teacherName = trimString(b.teacher_name, '', 80);
  const teacherEn = trimString(b.teacher_en, teacherName, 120) || teacherName;
  const weekday = parseBoundedInt(b.weekday, 1, 1, 7);
  const periods = trimString(b.periods, '1,2', 64) || '1,2';
  const room = trimString(b.room, 'F601', 64) || 'F601';

  if (!code || !nameZh || !teacherName) {
    return res.status(400).json({ error: '課程代碼、中文課名與授課教師為必填欄位' });
  }

  const existing = db.prepare('SELECT id FROM courses WHERE code = ?').get(code);
  if (existing) {
    return res.status(409).json({ error: '課程代碼已存在' });
  }

  const info = db
    .prepare(`
      INSERT INTO courses (
        code, semester, department, grade, name_zh, name_en, credits, category,
        teacher_name, teacher_en, weekday, periods, period_mask, room,
        enrolled, capacity, min_grade, restriction_note_zh, exemption_note_zh, syllabus_summary_zh
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      code,
      semester,
      department,
      parseBoundedInt(b.grade, 1, 1, 7),
      nameZh,
      nameEn,
      credits,
      category,
      teacherName,
      teacherEn,
      weekday,
      periods,
      computePeriodMask(periods),
      room,
      parseBoundedInt(b.enrolled, 0, 0, 1000),
      parseBoundedInt(b.capacity, 50, 0, 1000),
      parseBoundedInt(b.min_grade, 1, 1, 7),
      b.restriction_note_zh ? trimString(b.restriction_note_zh, '', 500) : null,
      b.exemption_note_zh ? trimString(b.exemption_note_zh, '', 500) : null,
      b.syllabus_summary_zh ? trimString(b.syllabus_summary_zh, '', 2000) : null
    );

  const created = db.prepare('SELECT * FROM courses WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ item: created });
});

router.put('/:id', coursesLimiter, requireAdmin, (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '無效的課程 ID' });
  }
  const existing = db.prepare('SELECT * FROM courses WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: '找不到課程' });

  const b = req.body || {};
  const periods = b.periods !== undefined ? trimString(b.periods, existing.periods, 64) : existing.periods;
  db.prepare(`
    UPDATE courses SET
      name_zh = ?, name_en = ?, credits = ?, category = ?,
      teacher_name = ?, weekday = ?, periods = ?, period_mask = ?, room = ?,
      min_grade = ?, restriction_note_zh = ?
    WHERE id = ?
  `).run(
    b.name_zh !== undefined ? trimString(b.name_zh, existing.name_zh, 200) || existing.name_zh : existing.name_zh,
    b.name_en !== undefined ? trimString(b.name_en, existing.name_en, 200) || existing.name_en : existing.name_en,
    parseCredits(b.credits, existing.credits),
    b.category !== undefined ? trimString(b.category, existing.category, 80) || existing.category : existing.category,
    b.teacher_name !== undefined ? trimString(b.teacher_name, existing.teacher_name, 80) || existing.teacher_name : existing.teacher_name,
    parseBoundedInt(b.weekday, existing.weekday, 1, 7),
    periods,
    computePeriodMask(periods),
    b.room !== undefined ? trimString(b.room, existing.room, 64) || existing.room : existing.room,
    parseBoundedInt(b.min_grade, existing.min_grade, 1, 7),
    b.restriction_note_zh !== undefined
      ? (b.restriction_note_zh === null ? null : trimString(b.restriction_note_zh, '', 500))
      : existing.restriction_note_zh,
    id
  );

  const updated = db.prepare('SELECT * FROM courses WHERE id = ?').get(id);
  return res.json({ item: updated });
});

router.delete('/:id', coursesLimiter, requireAdmin, (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '無效的課程 ID' });
  }
  const info = db.prepare('DELETE FROM courses WHERE id = ?').run(id);
  if (info.changes === 0) return res.status(404).json({ error: '找不到課程' });
  return res.json({ deleted: true });
});

router.post('/import', coursesLimiter, requireAdmin, (req, res) => {
  const items = Array.isArray(req.body?.courses) ? req.body.courses : [];
  if (items.length === 0) {
    return res.status(400).json({ error: '請提供要匯入的課程陣列 (courses)' });
  }
  if (items.length > MAX_IMPORT_BATCH) {
    return res.status(400).json({ error: `單次最多匯入 ${MAX_IMPORT_BATCH} 筆課程` });
  }

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO courses (
      code, semester, department, grade, name_zh, name_en, credits, category,
      teacher_name, teacher_en, weekday, periods, period_mask, room, min_grade
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let inserted = 0;
  db.exec('BEGIN');
  try {
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const code = trimString(item.code, '', 64);
      const nameZh = trimString(item.name_zh, '', 200);
      const teacherName = trimString(item.teacher_name, '', 80);
      if (!code || !nameZh || !teacherName) continue;
      const periods = trimString(item.periods, '1,2', 64) || '1,2';
      const info = stmt.run(
        code,
        trimString(item.semester, '1151', 16) || '1151',
        trimString(item.department, '資訊管理系 (22140)', 120) || '資訊管理系 (22140)',
        parseBoundedInt(item.grade, 1, 1, 7),
        nameZh,
        trimString(item.name_en, nameZh, 200) || nameZh,
        parseCredits(item.credits),
        trimString(item.category, '專業選修(系所)', 80) || '專業選修(系所)',
        teacherName,
        trimString(item.teacher_en, teacherName, 120) || teacherName,
        parseBoundedInt(item.weekday, 1, 1, 7),
        periods,
        computePeriodMask(periods),
        trimString(item.room, 'F601', 64) || 'F601',
        parseBoundedInt(item.min_grade, 1, 1, 7)
      );
      inserted += info.changes;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return res.json({ inserted, totalSubmitted: items.length });
});

export default router;
