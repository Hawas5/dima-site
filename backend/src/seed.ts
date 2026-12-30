import { loadConfig } from './config.js';
import { createPostgresDb, runMigrations } from './db.js';
import { hashAccessCode, hashPassword, newId } from './security.js';

const config = loadConfig();
const db = createPostgresDb(config);

try {
  await runMigrations(db);

  let adminId: string | null = null;
  const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  if (adminEmail && adminPassword) {
    if (adminPassword.length < 10) throw new Error('SEED_ADMIN_PASSWORD must be at least 10 characters');
    const gender = process.env.SEED_ADMIN_GENDER === 'female' ? 'female' : 'male';
    const existing = await db.query('SELECT id FROM users WHERE lower(email) = $1', [adminEmail]);
    if (existing.rows[0]) {
      adminId = existing.rows[0].id;
      await db.query("UPDATE users SET role = 'admin', status = 'active', updated_at = now() WHERE id = $1", [adminId]);
    } else {
      adminId = newId();
      await db.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO users (id, email, password_hash, role)
           VALUES ($1,$2,$3,'admin')`,
          [adminId, adminEmail, await hashPassword(adminPassword)],
        );
        await tx.query(
          `INSERT INTO profiles (user_id, display_name, gender, timezone)
           VALUES ($1,$2,$3,'Africa/Cairo')`,
          [adminId, process.env.SEED_ADMIN_NAME ?? 'Dima Admin', gender],
        );
      });
    }
    console.log(`Admin ready: ${adminEmail}`);
  }

  const courseSlug = 'dima-foundations';
  let course = (await db.query('SELECT id FROM courses WHERE slug = $1', [courseSlug])).rows[0];
  if (!course) {
    const courseId = newId();
    await db.query(
      `INSERT INTO courses (id, slug, title, description, status)
       VALUES ($1,$2,$3,$4,'published')`,
      [courseId, courseSlug, 'أساسيات رحلة ديمة', 'كورس تجريبي لاختبار الربط والصلاحيات؛ استبدله بالمحتوى الحقيقي قبل الإطلاق.'],
    );
    course = { id: courseId };
  }

  const lessons = [
    {
      slug: 'welcome', title: 'أهلًا بك في ديمة', isFree: true, sortOrder: 1,
      contentUrl: 'https://example.com/dima/welcome',
    },
    {
      slug: 'first-week', title: 'الأسبوع الأول', isFree: false, sortOrder: 2,
      contentUrl: 'https://example.com/dima/first-week',
    },
  ];
  for (const lesson of lessons) {
    await db.query(
      `INSERT INTO lessons (id, course_id, slug, title, content_url, sort_order, is_free, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'published')
       ON CONFLICT (course_id, slug) DO NOTHING`,
      [newId(), course.id, lesson.slug, lesson.title, lesson.contentUrl, lesson.sortOrder, lesson.isFree],
    );
  }

  await db.query(
    `INSERT INTO library_items (id, slug, title, author, item_type, description, content_url, is_free, status)
     VALUES ($1,'dima-starter-guide','دليل البداية','فريق ديمة','article',
             'محتوى تجريبي لاختبار المكتبة؛ استبدله قبل الإطلاق.',
             'https://example.com/dima/starter-guide', true, 'published')
     ON CONFLICT (slug) DO NOTHING`,
    [newId()],
  );

  const seedCode = process.env.SEED_ACCESS_CODE?.trim();
  if (seedCode) {
    await db.query(
      `INSERT INTO access_codes (
         id, code_hash, scope_type, scope_id, duration_days, max_uses, created_by
       ) VALUES ($1,$2,'course',$3,90,100,$4)
       ON CONFLICT (code_hash) DO NOTHING`,
      [newId(), hashAccessCode(seedCode), courseSlug, adminId],
    );
    console.log('Seed access code stored as a hash for course dima-foundations');
  }

  console.log('Seed complete: demo course, lessons, and library item are ready');
} finally {
  await db.close();
}
