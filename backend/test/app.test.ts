import { PGlite } from '@electric-sql/pglite';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import { runMigrations, type Db } from '../src/db.js';

const config: AppConfig = {
  nodeEnv: 'test',
  host: '127.0.0.1',
  port: 0,
  databaseUrl: 'postgres://unused',
  databaseSsl: false,
  corsOrigins: ['http://localhost:5173'],
  jwtSecret: 'test-jwt-secret-with-at-least-32-characters',
  accessTokenTtlSeconds: 900,
  refreshTokenTtlDays: 30,
  reviewEncryptionKey: Buffer.alloc(32, 7).toString('base64'),
};

let pg: PGlite;
let db: Db;
let app: FastifyInstance;

function adaptPglite(client: PGlite): Db {
  const wrap = (target: any): Db => ({
    query: async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
      const result = await target.query(sql, params);
      return { rows: result.rows as T[], rowCount: result.affectedRows ?? result.rows.length };
    },
    exec: async (sql: string) => {
      await target.exec(sql);
    },
    transaction: async <T>(fn: (tx: Db) => Promise<T>): Promise<T> => {
      if (target === client) {
        return client.transaction(async (tx) => fn(wrap(tx)));
      }
      return fn(wrap(target));
    },
    close: async () => undefined,
  });
  return wrap(client);
}

async function request(method: string, url: string, payload?: unknown, token?: string) {
  return app.inject({
    method: method as never,
    url,
    payload: payload as never,
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });
}

async function register(email: string, gender: 'male' | 'female' = 'male') {
  const response = await request('POST', '/api/v1/auth/register', {
    email,
    password: 'correct-horse-battery-staple',
    displayName: email.split('@')[0],
    gender,
    timezone: 'Africa/Cairo',
    journey: { startDate: '2026-12-24', durationDays: 90, plan: { focus: 'consistency' } },
  });
  expect(response.statusCode).toBe(201);
  return response.json();
}

beforeAll(async () => {
  pg = new PGlite();
  db = adaptPglite(pg);
  await runMigrations(db);
  app = await buildApp({ db, config });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pg.close();
});

describe('Dima backend', () => {
  it('serves health and rejects unauthenticated private access', async () => {
    const health = await request('GET', '/health');
    expect(health.statusCode).toBe(200);
    expect(health.json().status).toBe('ok');

    const me = await request('GET', '/api/v1/me');
    expect(me.statusCode).toBe(401);
    expect(me.json().error.code).toBe('UNAUTHORIZED');
  });

  it('registers, logs in, rotates refresh tokens, and rejects reuse', async () => {
    const registered = await register('ahmed@example.com');
    expect(registered.user.gender).toBe('male');
    expect(registered.accessToken).toBeTruthy();
    expect(registered.refreshToken).toBeTruthy();

    const login = await request('POST', '/api/v1/auth/login', {
      email: 'AHMED@example.com',
      password: 'correct-horse-battery-staple',
    });
    expect(login.statusCode).toBe(200);

    const refreshed = await request('POST', '/api/v1/auth/refresh', {
      refreshToken: login.json().refreshToken,
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().refreshToken).not.toBe(login.json().refreshToken);

    const reused = await request('POST', '/api/v1/auth/refresh', {
      refreshToken: login.json().refreshToken,
    });
    expect(reused.statusCode).toBe(401);
  });

  it('upserts daily entries and records idempotent green-space deeds', async () => {
    const auth = await register('daily@example.com', 'female');
    const token = auth.accessToken;

    const first = await request('PUT', '/api/v1/daily-entries/2026-12-24', {
      prayers: { fajr: true, dhuhr: true, asr: true, maghrib: false, isha: false },
      adhkar: { morning: true, evening: false },
      wirdCount: 100,
      priorities: ['قراءة الورد'],
      gratitude: 'الحمد لله',
    }, token);
    expect(first.statusCode).toBe(200);
    expect(first.json().dailyEntry.completionPercent).toBeGreaterThan(0);

    const second = await request('PUT', '/api/v1/daily-entries/2026-12-24', {
      prayers: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true },
      adhkar: { morning: true, evening: true },
      wirdCount: 100,
      priorities: ['قراءة الورد'],
    }, token);
    expect(second.statusCode).toBe(200);
    expect(second.json().dailyEntry.id).toBe(first.json().dailyEntry.id);
    expect(second.json().dailyEntry.completionPercent).toBe(100);

    const deedPayload = {
      deedKey: 'subhan-allah-al-azim',
      category: 'palm',
      quantity: 1,
      occurredOn: '2026-12-24',
      idempotencyKey: 'device-1-deed-1',
    };
    const deed = await request('POST', '/api/v1/green-space/deeds', deedPayload, token);
    expect(deed.statusCode).toBe(201);
    expect(deed.json().duplicate).toBe(false);

    const duplicate = await request('POST', '/api/v1/green-space/deeds', deedPayload, token);
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().duplicate).toBe(true);
    expect(duplicate.json().deed.id).toBe(deed.json().deed.id);

    const summary = await request('GET', '/api/v1/green-space/summary', undefined, token);
    expect(summary.statusCode).toBe(200);
    expect(summary.json().summary.totalQuantity).toBe(1);
    expect(summary.json().summary.categories[0].category).toBe('palm');
  });

  it('encrypts sensitive review payloads at rest and decrypts for the owner', async () => {
    const auth = await register('review@example.com');
    const secret = 'private-review-secret-text';
    const saved = await request('PUT', '/api/v1/reviews/2026-12-24', {
      summary: { prayed: true },
      payload: { note: secret, slips: ['example'] },
    }, auth.accessToken);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().review.payload.note).toBe(secret);

    const stored = await db.query<{ payload_encrypted: string }>(
      'SELECT payload_encrypted FROM reviews WHERE user_id = $1',
      [auth.user.id],
    );
    expect(stored.rows[0].payload_encrypted).not.toContain(secret);

    const fetched = await request('GET', '/api/v1/reviews/2026-12-24', undefined, auth.accessToken);
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json().review.payload.note).toBe(secret);
  });

  it('gates lessons by entitlement and redeems hashed access codes', async () => {
    const adminAuth = await register('admin@example.com');
    await db.query("UPDATE users SET role = 'admin' WHERE id = $1", [adminAuth.user.id]);
    const adminLogin = await request('POST', '/api/v1/auth/login', {
      email: 'admin@example.com',
      password: 'correct-horse-battery-staple',
    });
    const adminToken = adminLogin.json().accessToken;

    const course = await request('POST', '/api/v1/admin/courses', {
      slug: 'foundations',
      title: 'الأساسيات',
      status: 'published',
    }, adminToken);
    expect(course.statusCode).toBe(201);

    const lesson = await request('POST', '/api/v1/admin/courses/foundations/lessons', {
      slug: 'week-one',
      title: 'الأسبوع الأول',
      contentUrl: 'https://example.com/private/week-one',
      isFree: false,
      status: 'published',
    }, adminToken);
    expect(lesson.statusCode).toBe(201);

    const code = await request('POST', '/api/v1/admin/access-codes', {
      code: 'DIMA-TEST-1234',
      scopeType: 'course',
      scopeId: 'foundations',
      durationDays: 90,
      maxUses: 2,
    }, adminToken);
    expect(code.statusCode).toBe(201);
    expect(code.json().code).toBe('DIMA-TEST-1234');

    const storedCode = await db.query<{ code_hash: string }>('SELECT code_hash FROM access_codes LIMIT 1');
    expect(storedCode.rows[0].code_hash).not.toContain('DIMA');

    const learner = await register('learner@example.com', 'female');
    const denied = await request(
      'GET',
      '/api/v1/courses/foundations/lessons/week-one/access',
      undefined,
      learner.accessToken,
    );
    expect(denied.statusCode).toBe(403);

    const redeemed = await request('POST', '/api/v1/access-codes/redeem', {
      code: 'dima test 1234',
    }, learner.accessToken);
    expect(redeemed.statusCode).toBe(200);
    expect(redeemed.json().entitlement.scopeId).toBe('foundations');

    const allowed = await request(
      'GET',
      '/api/v1/courses/foundations/lessons/week-one/access',
      undefined,
      learner.accessToken,
    );
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().lesson.contentUrl).toBe('https://example.com/private/week-one');

    const redeemedAgain = await request('POST', '/api/v1/access-codes/redeem', {
      code: 'DIMA-TEST-1234',
    }, learner.accessToken);
    expect(redeemedAgain.statusCode).toBe(409);
  });

  it('requires a misk source and keeps benefit counts private to the author', async () => {
    const author = await register('author@example.com', 'female');
    const reader = await register('reader@example.com', 'female');

    const missingSource = await request('POST', '/api/v1/misk/posts', {
      body: 'فائدة من غير مصدر',
    }, author.accessToken);
    expect(missingSource.statusCode).toBe(400);

    const created = await request('POST', '/api/v1/misk/posts', {
      body: 'أحب الأعمال إلى الله أدومها وإن قل',
      source: 'صحيح البخاري',
      visibility: 'public',
    }, author.accessToken);
    expect(created.statusCode).toBe(201);
    expect(created.json().post.status).toBe('pending');
    const postId = created.json().post.id;

    const hiddenBeforeApproval = await request('GET', '/api/v1/misk/posts', undefined, reader.accessToken);
    expect(hiddenBeforeApproval.json().posts.some((post: any) => post.id === postId)).toBe(false);

    await db.query("UPDATE misk_posts SET status = 'approved' WHERE id = $1", [postId]);

    const benefit = await request(
      'POST',
      `/api/v1/misk/posts/${postId}/benefit`,
      {},
      reader.accessToken,
    );
    expect(benefit.statusCode).toBe(200);
    expect(benefit.json().benefited).toBe(true);
    expect(benefit.json()).not.toHaveProperty('privateBenefitCount');

    const readerList = await request('GET', '/api/v1/misk/posts', undefined, reader.accessToken);
    const readerPost = readerList.json().posts.find((post: any) => post.id === postId);
    expect(readerPost.privateBenefitCount).toBeNull();
    expect(readerPost.benefitedByMe).toBe(true);

    const authorList = await request('GET', '/api/v1/misk/posts?mine=true', undefined, author.accessToken);
    const authorPost = authorList.json().posts.find((post: any) => post.id === postId);
    expect(authorPost.privateBenefitCount).toBe(1);
  });

  it('applies offline sync events once', async () => {
    const auth = await register('sync@example.com');
    const payload = {
      events: [{
        clientEventId: 'offline-event-1',
        type: 'deed.record',
        payload: {
          deedKey: 'tasbih',
          category: 'tree',
          quantity: 4,
          occurredOn: '2026-12-24',
          idempotencyKey: 'offline-deed-1',
        },
      }],
    };
    const first = await request('POST', '/api/v1/sync/events', payload, auth.accessToken);
    expect(first.statusCode).toBe(200);
    expect(first.json().results[0].status).toBe('applied');

    const replay = await request('POST', '/api/v1/sync/events', payload, auth.accessToken);
    expect(replay.statusCode).toBe(200);
    expect(replay.json().results[0].status).toBe('duplicate');

    const summary = await request('GET', '/api/v1/green-space/summary', undefined, auth.accessToken);
    expect(summary.json().summary.totalQuantity).toBe(4);
  });
});
