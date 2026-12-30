import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import {
  createRefreshToken,
  decryptJson,
  encryptJson,
  hashAccessCode,
  hashPassword,
  newId,
  sha256,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
  type AccessTokenClaims,
} from './security.js';

type Row = Record<string, any>;
type AuthedRequest = FastifyRequest & { user?: AccessTokenClaims };

class HttpError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const uuidSchema = z.string().uuid();
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120);
const jsonObject = z.record(z.string(), z.unknown());
const booleanMap = z.record(z.string(), z.boolean());

const registerSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(10).max(200),
  displayName: z.string().trim().min(1).max(120),
  gender: z.enum(['male', 'female']),
  timezone: z.string().trim().min(1).max(80).default('Africa/Cairo'),
  onboarding: jsonObject.default({}),
  journey: z.object({
    title: z.string().trim().min(1).max(160).default('رحلة ديمة'),
    intention: z.string().trim().max(1000).optional(),
    startDate: dateSchema,
    durationDays: z.number().int().min(1).max(365).default(90),
    plan: jsonObject.default({}),
  }).optional(),
});

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(200),
});

const refreshSchema = z.object({ refreshToken: z.string().min(20).max(500) });

const profilePatchSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  gender: z.enum(['male', 'female']).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  onboarding: jsonObject.optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one field is required');

const journeySchema = z.object({
  title: z.string().trim().min(1).max(160).default('رحلة ديمة'),
  intention: z.string().trim().max(1000).nullable().optional(),
  startDate: dateSchema,
  durationDays: z.number().int().min(1).max(365).default(90),
  status: z.enum(['active', 'paused', 'completed', 'archived']).default('active'),
  plan: jsonObject.default({}),
});

const journeyPatchSchema = journeySchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  'At least one field is required',
);

const dailySchema = z.object({
  journeyId: uuidSchema.nullable().optional(),
  entryDate: dateSchema,
  minimumDay: z.boolean().default(false),
  prayers: booleanMap.default({}),
  nawafil: booleanMap.default({}),
  adhkar: booleanMap.default({}),
  wirdCount: z.number().int().min(0).max(100000).default(0),
  priorities: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
  gratitude: z.string().trim().max(5000).nullable().optional(),
  notes: z.string().trim().max(10000).nullable().optional(),
  completionPercent: z.number().min(0).max(100).optional(),
});

const habitSchema = z.object({
  journeyId: uuidSchema.nullable().optional(),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).nullable().optional(),
  targetPerDay: z.number().int().min(1).max(10000).default(1),
  unit: z.string().trim().min(1).max(40).default('مرة'),
  sortOrder: z.number().int().min(-10000).max(10000).default(0),
  active: z.boolean().default(true),
});
const habitPatchSchema = habitSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  'At least one field is required',
);
const habitLogSchema = z.object({
  logDate: dateSchema,
  count: z.number().int().min(0).max(100000),
});

const slipSchema = z.object({
  journeyId: uuidSchema.nullable().optional(),
  occurredAt: z.string().datetime().optional(),
  category: z.string().trim().max(160).nullable().optional(),
  note: z.string().trim().max(10000).nullable().optional(),
  recoveryPlan: z.string().trim().max(5000).nullable().optional(),
  status: z.enum(['recovering', 'recovered', 'archived']).default('recovering'),
});
const slipPatchSchema = z.object({
  category: z.string().trim().max(160).nullable().optional(),
  note: z.string().trim().max(10000).nullable().optional(),
  recoveryPlan: z.string().trim().max(5000).nullable().optional(),
  status: z.enum(['recovering', 'recovered', 'archived']).optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one field is required');

const reviewSchema = z.object({
  reviewDate: dateSchema,
  summary: jsonObject.default({}),
  payload: z.unknown().refine((value) => value !== undefined, 'payload is required'),
});

const deedSchema = z.object({
  deedKey: z.string().trim().min(1).max(120),
  category: z.enum(['palm', 'tree', 'house', 'mosque', 'well', 'treasure', 'other']),
  quantity: z.number().int().min(1).max(10000).default(1),
  occurredOn: dateSchema,
  idempotencyKey: z.string().trim().min(1).max(200),
  metadata: jsonObject.default({}),
});

const syncSchema = z.object({
  events: z.array(z.object({
    clientEventId: z.string().trim().min(1).max(200),
    type: z.enum(['daily_entry.upsert', 'deed.record', 'habit_log.upsert']),
    payload: z.unknown(),
  })).min(1).max(100),
});

const courseSchema = z.object({
  slug: slugSchema,
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().max(10000).nullable().optional(),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
});
const lessonSchema = z.object({
  slug: slugSchema,
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().max(10000).nullable().optional(),
  contentUrl: z.string().url().max(2000).nullable().optional(),
  sortOrder: z.number().int().min(-10000).max(10000).default(0),
  isFree: z.boolean().default(false),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
});
const librarySchema = z.object({
  slug: slugSchema,
  title: z.string().trim().min(1).max(240),
  author: z.string().trim().max(240).nullable().optional(),
  itemType: z.enum(['book', 'article', 'audio', 'video', 'other']).default('book'),
  description: z.string().trim().max(10000).nullable().optional(),
  contentUrl: z.string().url().max(2000).nullable().optional(),
  isFree: z.boolean().default(false),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
});
const accessCodeSchema = z.object({
  code: z.string().trim().min(6).max(200).optional(),
  scopeType: z.enum(['course', 'bundle', 'plan', 'library']),
  scopeId: z.string().trim().min(1).max(240),
  durationDays: z.number().int().min(1).max(3650).nullable().optional(),
  maxUses: z.number().int().min(1).max(100000).default(1),
  expiresAt: z.string().datetime().nullable().optional(),
});
const redeemSchema = z.object({ code: z.string().trim().min(6).max(200) });

const miskSchema = z.object({
  body: z.string().trim().min(1).max(5000),
  source: z.string().trim().min(3, 'المصدر إجباري').max(1000),
  visibility: z.enum(['public', 'same_gender', 'private']).default('public'),
});
const miskPatchSchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'archived']),
});

const DATE_ONLY_FIELDS = new Set(['start_date', 'entry_date', 'log_date', 'review_date', 'occurred_on']);
const PRIVATE_FIELDS = new Set([
  'password_hash', 'token_hash', 'code_hash', 'payload_encrypted', 'note_encrypted',
]);

function camelize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelize);
  if (value instanceof Date) return value.toISOString();
  if (!value || typeof value !== 'object') return value;
  const output: Row = {};
  for (const [key, raw] of Object.entries(value as Row)) {
    if (PRIVATE_FIELDS.has(key)) continue;
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    if (raw instanceof Date && DATE_ONLY_FIELDS.has(key)) {
      output[camelKey] = raw.toISOString().slice(0, 10);
    } else if (key === 'completion_percent' && raw !== null) {
      output[camelKey] = Number(raw);
    } else {
      output[camelKey] = camelize(raw);
    }
  }
  return output;
}

function publicRow<T = Row>(row: Row | undefined): T {
  return camelize(row ?? {}) as T;
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  return schema.parse(value);
}

function pagination(request: FastifyRequest): { limit: number; offset: number } {
  const query = request.query as Row;
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(query.limit ?? '50'), 10) || 50));
  const offset = Math.max(0, Number.parseInt(String(query.offset ?? '0'), 10) || 0);
  return { limit, offset };
}

function completionPercent(input: z.infer<typeof dailySchema>): number {
  if (input.completionPercent !== undefined) return input.completionPercent;
  const prayerValues = Object.values(input.prayers);
  const adhkarValues = Object.values(input.adhkar);
  const prayerScore = prayerValues.length
    ? prayerValues.filter(Boolean).length / Math.max(5, prayerValues.length)
    : 0;
  const adhkarScore = adhkarValues.length
    ? adhkarValues.filter(Boolean).length / adhkarValues.length
    : 0;
  const wirdScore = input.wirdCount > 0 ? 1 : 0;
  return Math.round((prayerScore * 0.6 + adhkarScore * 0.25 + wirdScore * 0.15) * 10000) / 100;
}

export interface BuildAppOptions {
  db: Db;
  config: AppConfig;
  logger?: boolean;
}

export async function buildApp({ db, config, logger = false }: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger, bodyLimit: 1024 * 1024 });

  await app.register(cors, {
    origin(origin, callback) {
      if (!origin || config.corsOrigins.includes(origin)) callback(null, true);
      else callback(new HttpError(403, 'CORS_ORIGIN_DENIED', 'Origin is not allowed'), false);
    },
    credentials: false,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    errorResponseBuilder: () => ({
      error: { code: 'RATE_LIMITED', message: 'Too many requests' },
    }),
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
        },
      });
    }
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
    }
    const pgError = error as Row;
    if (pgError.code === '23505') {
      return reply.status(409).send({
        error: { code: 'CONFLICT', message: 'A record with the same unique value already exists' },
      });
    }
    if (pgError.code === '23503') {
      return reply.status(400).send({
        error: { code: 'INVALID_REFERENCE', message: 'A referenced record does not exist' },
      });
    }
    if (typeof pgError.statusCode === 'number' && pgError.statusCode < 500) {
      return reply.status(pgError.statusCode).send({
        error: { code: pgError.code ?? 'REQUEST_ERROR', message: pgError.message ?? 'Request failed' },
      });
    }
    app.log.error(error);
    return reply.status(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
  });

  app.setNotFoundHandler((_request, reply) => reply.status(404).send({
    error: { code: 'NOT_FOUND', message: 'Route not found' },
  }));

  async function audit(
    actorId: string | null,
    action: string,
    entityType: string,
    entityId: string | null,
    metadata: Row = {},
    client: Db = db,
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
      [newId(), actorId, action, entityType, entityId, JSON.stringify(metadata)],
    );
  }

  async function authenticate(request: FastifyRequest): Promise<AccessTokenClaims> {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Bearer access token is required');
    }
    try {
      const claims = await verifyAccessToken(header.slice(7), config.jwtSecret);
      const user = await db.query(
        "SELECT id, role, status FROM users WHERE id = $1",
        [claims.sub],
      );
      if (!user.rows[0] || user.rows[0].status !== 'active') {
        throw new HttpError(401, 'UNAUTHORIZED', 'Account is not active');
      }
      claims.role = user.rows[0].role;
      (request as AuthedRequest).user = claims;
      return claims;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or expired access token');
    }
  }

  async function optionalAuthenticate(request: FastifyRequest): Promise<AccessTokenClaims | null> {
    if (!request.headers.authorization) return null;
    return authenticate(request);
  }

  function requireUser(request: FastifyRequest): AccessTokenClaims {
    const user = (request as AuthedRequest).user;
    if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'Authentication is required');
    return user;
  }

  async function requireAdmin(request: FastifyRequest): Promise<AccessTokenClaims> {
    const user = await authenticate(request);
    if (user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Admin access is required');
    return user;
  }

  async function issueTokens(client: Db, user: Row): Promise<Row> {
    const refreshToken = createRefreshToken();
    const refreshId = newId();
    const expiresAt = new Date(Date.now() + config.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
    await client.query(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
       VALUES ($1,$2,$3,$4)`,
      [refreshId, user.id, sha256(refreshToken), expiresAt],
    );
    const accessToken = await signAccessToken(
      { sub: user.id, role: user.role, email: user.email },
      config.jwtSecret,
      config.accessTokenTtlSeconds,
    );
    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: config.accessTokenTtlSeconds,
      refreshExpiresAt: expiresAt.toISOString(),
    };
  }

  async function getMe(userId: string): Promise<Row> {
    const result = await db.query(
      `SELECT u.id, u.email, u.role, u.status, u.created_at, u.updated_at,
              p.display_name, p.gender, p.timezone, p.onboarding
       FROM users u JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [userId],
    );
    if (!result.rows[0]) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found');
    return publicRow(result.rows[0]);
  }

  async function assertJourneyOwnership(client: Db, userId: string, journeyId?: string | null): Promise<void> {
    if (!journeyId) return;
    const result = await client.query(
      'SELECT id FROM journeys WHERE id = $1 AND user_id = $2',
      [journeyId, userId],
    );
    if (!result.rows[0]) throw new HttpError(404, 'JOURNEY_NOT_FOUND', 'Journey not found');
  }

  app.get('/health', async () => {
    await db.query('SELECT 1 AS ok');
    return { status: 'ok', service: 'dima-backend', time: new Date().toISOString() };
  });

  app.register(async (api) => {
    api.post('/auth/register', {
      config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    }, async (request, reply) => {
      const input = parse(registerSchema, request.body);
      const email = input.email.trim().toLowerCase();
      const passwordHash = await hashPassword(input.password);
      const userId = newId();
      const result = await db.transaction(async (tx) => {
        const existing = await tx.query('SELECT id FROM users WHERE lower(email) = $1', [email]);
        if (existing.rows[0]) throw new HttpError(409, 'EMAIL_EXISTS', 'Email is already registered');
        const user = (await tx.query(
          `INSERT INTO users (id, email, password_hash)
           VALUES ($1,$2,$3) RETURNING id, email, role, status, created_at, updated_at`,
          [userId, email, passwordHash],
        )).rows[0];
        await tx.query(
          `INSERT INTO profiles (user_id, display_name, gender, timezone, onboarding)
           VALUES ($1,$2,$3,$4,$5::jsonb)`,
          [userId, input.displayName, input.gender, input.timezone, JSON.stringify(input.onboarding)],
        );
        if (input.journey) {
          await tx.query(
            `INSERT INTO journeys (id, user_id, title, intention, start_date, duration_days, plan)
             VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
            [
              newId(), userId, input.journey.title, input.journey.intention ?? null,
              input.journey.startDate, input.journey.durationDays, JSON.stringify(input.journey.plan),
            ],
          );
        }
        const tokens = await issueTokens(tx, user);
        await audit(userId, 'auth.register', 'user', userId, {}, tx);
        return { user, tokens };
      });
      return reply.status(201).send({ user: await getMe(result.user.id), ...result.tokens });
    });

    api.post('/auth/login', {
      config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    }, async (request) => {
      const input = parse(loginSchema, request.body);
      const email = input.email.trim().toLowerCase();
      const result = await db.query('SELECT * FROM users WHERE lower(email) = $1', [email]);
      const user = result.rows[0];
      const valid = user ? await verifyPassword(input.password, user.password_hash) : false;
      if (!user || !valid || user.status !== 'active') {
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }
      const tokens = await issueTokens(db, user);
      await audit(user.id, 'auth.login', 'user', user.id);
      return { user: await getMe(user.id), ...tokens };
    });

    api.post('/auth/refresh', {
      config: { rateLimit: { max: 30, timeWindow: '15 minutes' } },
    }, async (request) => {
      const input = parse(refreshSchema, request.body);
      return db.transaction(async (tx) => {
        const result = await tx.query(
          `SELECT rt.*, u.email, u.role, u.status
           FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
           WHERE rt.token_hash = $1 FOR UPDATE OF rt`,
          [sha256(input.refreshToken)],
        );
        const token = result.rows[0];
        if (!token || token.revoked_at || new Date(token.expires_at).getTime() <= Date.now() || token.status !== 'active') {
          throw new HttpError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
        }
        const tokens = await issueTokens(tx, {
          id: token.user_id,
          email: token.email,
          role: token.role,
        });
        const replacement = await tx.query(
          'SELECT id FROM refresh_tokens WHERE token_hash = $1',
          [sha256(tokens.refreshToken)],
        );
        await tx.query(
          'UPDATE refresh_tokens SET revoked_at = now(), replaced_by_id = $2 WHERE id = $1',
          [token.id, replacement.rows[0].id],
        );
        return tokens;
      });
    });

    api.post('/auth/logout', async (request, reply) => {
      const input = parse(refreshSchema, request.body);
      await db.query(
        'UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
        [sha256(input.refreshToken)],
      );
      return reply.status(204).send();
    });

    api.get('/me', async (request) => {
      const user = await authenticate(request);
      return { user: await getMe(user.sub) };
    });

    api.patch('/me/profile', async (request) => {
      const user = await authenticate(request);
      const input = parse(profilePatchSchema, request.body);
      const fields: string[] = [];
      const values: unknown[] = [user.sub];
      const mapping: Record<string, string> = {
        displayName: 'display_name', gender: 'gender', timezone: 'timezone', onboarding: 'onboarding',
      };
      for (const [key, column] of Object.entries(mapping)) {
        if (key in input) {
          values.push(key === 'onboarding' ? JSON.stringify(input.onboarding) : (input as Row)[key]);
          fields.push(`${column} = $${values.length}${key === 'onboarding' ? '::jsonb' : ''}`);
        }
      }
      await db.query(
        `UPDATE profiles SET ${fields.join(', ')}, updated_at = now() WHERE user_id = $1`,
        values,
      );
      return { user: await getMe(user.sub) };
    });

    api.get('/me/export', async (request) => {
      const user = await authenticate(request);
      const [profile, journeys, dailyEntries, habits, habitLogs, slips, reviews, deeds, entitlements, miskPosts] =
        await Promise.all([
          getMe(user.sub),
          db.query('SELECT * FROM journeys WHERE user_id = $1 ORDER BY created_at', [user.sub]),
          db.query('SELECT * FROM daily_entries WHERE user_id = $1 ORDER BY entry_date', [user.sub]),
          db.query('SELECT * FROM habits WHERE user_id = $1 ORDER BY sort_order, created_at', [user.sub]),
          db.query('SELECT * FROM habit_logs WHERE user_id = $1 ORDER BY log_date', [user.sub]),
          db.query('SELECT * FROM slips WHERE user_id = $1 ORDER BY occurred_at', [user.sub]),
          db.query('SELECT * FROM reviews WHERE user_id = $1 ORDER BY review_date', [user.sub]),
          db.query('SELECT * FROM deed_events WHERE user_id = $1 ORDER BY occurred_on, created_at', [user.sub]),
          db.query('SELECT * FROM entitlements WHERE user_id = $1 ORDER BY created_at', [user.sub]),
          db.query('SELECT * FROM misk_posts WHERE author_id = $1 ORDER BY created_at', [user.sub]),
        ]);
      return {
        exportedAt: new Date().toISOString(),
        user: profile,
        journeys: camelize(journeys.rows),
        dailyEntries: camelize(dailyEntries.rows),
        habits: camelize(habits.rows),
        habitLogs: camelize(habitLogs.rows),
        slips: slips.rows.map((row) => ({
          ...publicRow(row),
          note: row.note_encrypted
            ? decryptJson(row.note_encrypted, config.reviewEncryptionKey)
            : null,
        })),
        reviews: reviews.rows.map((row) => ({
          ...publicRow(row),
          payload: decryptJson(row.payload_encrypted, config.reviewEncryptionKey),
        })),
        deedEvents: camelize(deeds.rows),
        entitlements: camelize(entitlements.rows),
        miskPosts: camelize(miskPosts.rows),
      };
    });

    api.delete('/me', async (request, reply) => {
      const user = await authenticate(request);
      const input = parse(z.object({ password: z.string().min(1).max(200) }), request.body);
      const result = await db.query('SELECT password_hash FROM users WHERE id = $1', [user.sub]);
      if (!result.rows[0] || !(await verifyPassword(input.password, result.rows[0].password_hash))) {
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Password confirmation failed');
      }
      await db.query('DELETE FROM users WHERE id = $1', [user.sub]);
      return reply.status(204).send();
    });

    // Journeys
    api.get('/journeys/current', async (request) => {
      const user = await authenticate(request);
      const result = await db.query(
        `SELECT * FROM journeys WHERE user_id = $1 AND status = 'active'
         ORDER BY created_at DESC LIMIT 1`,
        [user.sub],
      );
      return { journey: result.rows[0] ? publicRow(result.rows[0]) : null };
    });

    api.get('/journeys', async (request) => {
      const user = await authenticate(request);
      const { limit, offset } = pagination(request);
      const result = await db.query(
        'SELECT * FROM journeys WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3',
        [user.sub, limit, offset],
      );
      return { journeys: camelize(result.rows) };
    });

    api.post('/journeys', async (request, reply) => {
      const user = await authenticate(request);
      const input = parse(journeySchema, request.body);
      const journey = await db.transaction(async (tx) => {
        if (input.status === 'active') {
          await tx.query(
            "UPDATE journeys SET status = 'paused', updated_at = now() WHERE user_id = $1 AND status = 'active'",
            [user.sub],
          );
        }
        return (await tx.query(
          `INSERT INTO journeys (id, user_id, title, intention, start_date, duration_days, status, plan)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING *`,
          [newId(), user.sub, input.title, input.intention ?? null, input.startDate,
            input.durationDays, input.status, JSON.stringify(input.plan)],
        )).rows[0];
      });
      return reply.status(201).send({ journey: publicRow(journey) });
    });

    api.patch('/journeys/:id', async (request) => {
      const user = await authenticate(request);
      const { id } = parse(z.object({ id: uuidSchema }), request.params);
      const input = parse(journeyPatchSchema, request.body);
      const journey = await db.transaction(async (tx) => {
        if (input.status === 'active') {
          await tx.query(
            "UPDATE journeys SET status = 'paused', updated_at = now() WHERE user_id = $1 AND status = 'active' AND id <> $2",
            [user.sub, id],
          );
        }
        const mapping: Record<string, string> = {
          title: 'title', intention: 'intention', startDate: 'start_date',
          durationDays: 'duration_days', status: 'status', plan: 'plan',
        };
        const fields: string[] = [];
        const values: unknown[] = [id, user.sub];
        for (const [key, column] of Object.entries(mapping)) {
          if (key in input) {
            values.push(key === 'plan' ? JSON.stringify(input.plan) : (input as Row)[key]);
            fields.push(`${column} = $${values.length}${key === 'plan' ? '::jsonb' : ''}`);
          }
        }
        const result = await tx.query(
          `UPDATE journeys SET ${fields.join(', ')}, updated_at = now()
           WHERE id = $1 AND user_id = $2 RETURNING *`,
          values,
        );
        if (!result.rows[0]) throw new HttpError(404, 'JOURNEY_NOT_FOUND', 'Journey not found');
        return result.rows[0];
      });
      return { journey: publicRow(journey) };
    });

    api.delete('/journeys/:id', async (request, reply) => {
      const user = await authenticate(request);
      const { id } = parse(z.object({ id: uuidSchema }), request.params);
      const result = await db.query(
        'DELETE FROM journeys WHERE id = $1 AND user_id = $2',
        [id, user.sub],
      );
      if (!result.rowCount) throw new HttpError(404, 'JOURNEY_NOT_FOUND', 'Journey not found');
      return reply.status(204).send();
    });

    async function upsertDaily(client: Db, userId: string, input: z.infer<typeof dailySchema>): Promise<Row> {
      await assertJourneyOwnership(client, userId, input.journeyId);
      const result = await client.query(
        `INSERT INTO daily_entries (
           id, user_id, journey_id, entry_date, minimum_day, prayers, nawafil, adhkar,
           wird_count, priorities, gratitude, notes, completion_percent
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10::jsonb,$11,$12,$13)
         ON CONFLICT (user_id, entry_date) DO UPDATE SET
           journey_id = EXCLUDED.journey_id,
           minimum_day = EXCLUDED.minimum_day,
           prayers = EXCLUDED.prayers,
           nawafil = EXCLUDED.nawafil,
           adhkar = EXCLUDED.adhkar,
           wird_count = EXCLUDED.wird_count,
           priorities = EXCLUDED.priorities,
           gratitude = EXCLUDED.gratitude,
           notes = EXCLUDED.notes,
           completion_percent = EXCLUDED.completion_percent,
           updated_at = now()
         RETURNING *`,
        [
          newId(), userId, input.journeyId ?? null, input.entryDate, input.minimumDay,
          JSON.stringify(input.prayers), JSON.stringify(input.nawafil), JSON.stringify(input.adhkar),
          input.wirdCount, JSON.stringify(input.priorities), input.gratitude ?? null,
          input.notes ?? null, completionPercent(input),
        ],
      );
      return result.rows[0];
    }

    api.put('/daily-entries/:date', async (request) => {
      const user = await authenticate(request);
      const { date } = parse(z.object({ date: dateSchema }), request.params);
      const input = parse(dailySchema.omit({ entryDate: true }), request.body);
      const entry = await upsertDaily(db, user.sub, { ...input, entryDate: date });
      return { dailyEntry: publicRow(entry) };
    });

    api.get('/daily-entries/:date', async (request) => {
      const user = await authenticate(request);
      const { date } = parse(z.object({ date: dateSchema }), request.params);
      const result = await db.query(
        'SELECT * FROM daily_entries WHERE user_id = $1 AND entry_date = $2',
        [user.sub, date],
      );
      if (!result.rows[0]) throw new HttpError(404, 'DAILY_ENTRY_NOT_FOUND', 'Daily entry not found');
      return { dailyEntry: publicRow(result.rows[0]) };
    });

    api.get('/daily-entries', async (request) => {
      const user = await authenticate(request);
      const query = parse(z.object({
        from: dateSchema.optional(), to: dateSchema.optional(),
      }).passthrough(), request.query);
      const { limit, offset } = pagination(request);
      const values: unknown[] = [user.sub];
      const filters = ['user_id = $1'];
      if (query.from) { values.push(query.from); filters.push(`entry_date >= $${values.length}`); }
      if (query.to) { values.push(query.to); filters.push(`entry_date <= $${values.length}`); }
      values.push(limit, offset);
      const result = await db.query(
        `SELECT * FROM daily_entries WHERE ${filters.join(' AND ')}
         ORDER BY entry_date DESC LIMIT $${values.length - 1} OFFSET $${values.length}`,
        values,
      );
      return { dailyEntries: camelize(result.rows) };
    });

    // Habits
    api.get('/habits', async (request) => {
      const user = await authenticate(request);
      const result = await db.query(
        'SELECT * FROM habits WHERE user_id = $1 ORDER BY sort_order, created_at',
        [user.sub],
      );
      return { habits: camelize(result.rows) };
    });

    api.post('/habits', async (request, reply) => {
      const user = await authenticate(request);
      const input = parse(habitSchema, request.body);
      await assertJourneyOwnership(db, user.sub, input.journeyId);
      const result = await db.query(
        `INSERT INTO habits (id, user_id, journey_id, name, description, target_per_day, unit, sort_order, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [newId(), user.sub, input.journeyId ?? null, input.name, input.description ?? null,
          input.targetPerDay, input.unit, input.sortOrder, input.active],
      );
      return reply.status(201).send({ habit: publicRow(result.rows[0]) });
    });

    api.patch('/habits/:id', async (request) => {
      const user = await authenticate(request);
      const { id } = parse(z.object({ id: uuidSchema }), request.params);
      const input = parse(habitPatchSchema, request.body);
      await assertJourneyOwnership(db, user.sub, input.journeyId);
      const mapping: Record<string, string> = {
        journeyId: 'journey_id', name: 'name', description: 'description',
        targetPerDay: 'target_per_day', unit: 'unit', sortOrder: 'sort_order', active: 'active',
      };
      const fields: string[] = [];
      const values: unknown[] = [id, user.sub];
      for (const [key, column] of Object.entries(mapping)) {
        if (key in input) {
          values.push((input as Row)[key] ?? null);
          fields.push(`${column} = $${values.length}`);
        }
      }
      const result = await db.query(
        `UPDATE habits SET ${fields.join(', ')}, updated_at = now()
         WHERE id = $1 AND user_id = $2 RETURNING *`,
        values,
      );
      if (!result.rows[0]) throw new HttpError(404, 'HABIT_NOT_FOUND', 'Habit not found');
      return { habit: publicRow(result.rows[0]) };
    });

    api.delete('/habits/:id', async (request, reply) => {
      const user = await authenticate(request);
      const { id } = parse(z.object({ id: uuidSchema }), request.params);
      const result = await db.query('DELETE FROM habits WHERE id = $1 AND user_id = $2', [id, user.sub]);
      if (!result.rowCount) throw new HttpError(404, 'HABIT_NOT_FOUND', 'Habit not found');
      return reply.status(204).send();
    });

    async function upsertHabitLog(
      client: Db,
      userId: string,
      habitId: string,
      input: z.infer<typeof habitLogSchema>,
    ): Promise<Row> {
      const habit = await client.query(
        'SELECT id FROM habits WHERE id = $1 AND user_id = $2',
        [habitId, userId],
      );
      if (!habit.rows[0]) throw new HttpError(404, 'HABIT_NOT_FOUND', 'Habit not found');
      const result = await client.query(
        `INSERT INTO habit_logs (id, habit_id, user_id, log_date, count)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (habit_id, log_date) DO UPDATE SET count = EXCLUDED.count, updated_at = now()
         RETURNING *`,
        [newId(), habitId, userId, input.logDate, input.count],
      );
      return result.rows[0];
    }

    api.put('/habits/:id/logs/:date', async (request) => {
      const user = await authenticate(request);
      const params = parse(z.object({ id: uuidSchema, date: dateSchema }), request.params);
      const input = parse(habitLogSchema.omit({ logDate: true }), request.body);
      const log = await upsertHabitLog(db, user.sub, params.id, { ...input, logDate: params.date });
      return { habitLog: publicRow(log) };
    });

    api.get('/habit-logs', async (request) => {
      const user = await authenticate(request);
      const { limit, offset } = pagination(request);
      const result = await db.query(
        `SELECT hl.*, h.name AS habit_name
         FROM habit_logs hl JOIN habits h ON h.id = hl.habit_id
         WHERE hl.user_id = $1 ORDER BY hl.log_date DESC, h.sort_order
         LIMIT $2 OFFSET $3`,
        [user.sub, limit, offset],
      );
      return { habitLogs: camelize(result.rows) };
    });

    // Slips / recovery
    api.post('/slips', async (request, reply) => {
      const user = await authenticate(request);
      const input = parse(slipSchema, request.body);
      await assertJourneyOwnership(db, user.sub, input.journeyId);
      const result = await db.query(
        `INSERT INTO slips (id, user_id, journey_id, occurred_at, category, note_encrypted, recovery_plan, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          newId(), user.sub, input.journeyId ?? null,
          input.occurredAt ? new Date(input.occurredAt) : new Date(),
          input.category ?? null,
          input.note ? encryptJson(input.note, config.reviewEncryptionKey) : null,
          input.recoveryPlan ?? null, input.status,
        ],
      );
      const row = result.rows[0];
      return reply.status(201).send({
        slip: {
          ...publicRow(row),
          note: row.note_encrypted ? decryptJson(row.note_encrypted, config.reviewEncryptionKey) : null,
        },
      });
    });

    api.get('/slips', async (request) => {
      const user = await authenticate(request);
      const { limit, offset } = pagination(request);
      const result = await db.query(
        'SELECT * FROM slips WHERE user_id = $1 ORDER BY occurred_at DESC LIMIT $2 OFFSET $3',
        [user.sub, limit, offset],
      );
      return {
        slips: result.rows.map((row) => ({
          ...publicRow(row),
          note: row.note_encrypted ? decryptJson(row.note_encrypted, config.reviewEncryptionKey) : null,
        })),
      };
    });

    api.patch('/slips/:id', async (request) => {
      const user = await authenticate(request);
      const { id } = parse(z.object({ id: uuidSchema }), request.params);
      const input = parse(slipPatchSchema, request.body);
      const fields: string[] = [];
      const values: unknown[] = [id, user.sub];
      if ('category' in input) { values.push(input.category ?? null); fields.push(`category = $${values.length}`); }
      if ('note' in input) {
        values.push(input.note ? encryptJson(input.note, config.reviewEncryptionKey) : null);
        fields.push(`note_encrypted = $${values.length}`);
      }
      if ('recoveryPlan' in input) {
        values.push(input.recoveryPlan ?? null);
        fields.push(`recovery_plan = $${values.length}`);
      }
      if ('status' in input) { values.push(input.status); fields.push(`status = $${values.length}`); }
      const result = await db.query(
        `UPDATE slips SET ${fields.join(', ')}, updated_at = now()
         WHERE id = $1 AND user_id = $2 RETURNING *`,
        values,
      );
      if (!result.rows[0]) throw new HttpError(404, 'SLIP_NOT_FOUND', 'Slip not found');
      const row = result.rows[0];
      return {
        slip: {
          ...publicRow(row),
          note: row.note_encrypted ? decryptJson(row.note_encrypted, config.reviewEncryptionKey) : null,
        },
      };
    });

    // Encrypted end-of-day reviews
    api.put('/reviews/:date', async (request) => {
      const user = await authenticate(request);
      const { date } = parse(z.object({ date: dateSchema }), request.params);
      const input = parse(reviewSchema.omit({ reviewDate: true }), request.body);
      const encrypted = encryptJson(input.payload, config.reviewEncryptionKey);
      const result = await db.query(
        `INSERT INTO reviews (id, user_id, review_date, summary, payload_encrypted)
         VALUES ($1,$2,$3,$4::jsonb,$5)
         ON CONFLICT (user_id, review_date) DO UPDATE SET
           summary = EXCLUDED.summary,
           payload_encrypted = EXCLUDED.payload_encrypted,
           updated_at = now()
         RETURNING *`,
        [newId(), user.sub, date, JSON.stringify(input.summary), encrypted],
      );
      const row = result.rows[0];
      return {
        review: {
          ...publicRow(row),
          payload: decryptJson(row.payload_encrypted, config.reviewEncryptionKey),
        },
      };
    });

    api.get('/reviews/:date', async (request) => {
      const user = await authenticate(request);
      const { date } = parse(z.object({ date: dateSchema }), request.params);
      const result = await db.query(
        'SELECT * FROM reviews WHERE user_id = $1 AND review_date = $2',
        [user.sub, date],
      );
      if (!result.rows[0]) throw new HttpError(404, 'REVIEW_NOT_FOUND', 'Review not found');
      const row = result.rows[0];
      return {
        review: {
          ...publicRow(row),
          payload: decryptJson(row.payload_encrypted, config.reviewEncryptionKey),
        },
      };
    });

    api.get('/reviews', async (request) => {
      const user = await authenticate(request);
      const { limit, offset } = pagination(request);
      const result = await db.query(
        `SELECT id, user_id, review_date, summary, created_at, updated_at
         FROM reviews WHERE user_id = $1 ORDER BY review_date DESC LIMIT $2 OFFSET $3`,
        [user.sub, limit, offset],
      );
      return { reviews: camelize(result.rows) };
    });

    async function recordDeed(client: Db, userId: string, input: z.infer<typeof deedSchema>): Promise<Row> {
      const inserted = await client.query(
        `INSERT INTO deed_events (
           id, user_id, deed_key, category, quantity, occurred_on, idempotency_key, metadata
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
         ON CONFLICT (user_id, idempotency_key) DO NOTHING
         RETURNING *`,
        [newId(), userId, input.deedKey, input.category, input.quantity, input.occurredOn,
          input.idempotencyKey, JSON.stringify(input.metadata)],
      );
      if (inserted.rows[0]) return { ...inserted.rows[0], duplicate: false };
      const existing = await client.query(
        'SELECT * FROM deed_events WHERE user_id = $1 AND idempotency_key = $2',
        [userId, input.idempotencyKey],
      );
      return { ...existing.rows[0], duplicate: true };
    }

    api.post('/green-space/deeds', async (request, reply) => {
      const user = await authenticate(request);
      const input = parse(deedSchema, request.body);
      const deed = await recordDeed(db, user.sub, input);
      return reply.status(deed.duplicate ? 200 : 201).send({
        deed: publicRow(deed),
        duplicate: Boolean(deed.duplicate),
      });
    });

    api.get('/green-space/summary', async (request) => {
      const user = await authenticate(request);
      const [categories, deeds, total] = await Promise.all([
        db.query(
          `SELECT category, COALESCE(SUM(quantity),0)::int AS quantity, COUNT(*)::int AS events
           FROM deed_events WHERE user_id = $1 GROUP BY category ORDER BY category`,
          [user.sub],
        ),
        db.query(
          `SELECT deed_key, category, COALESCE(SUM(quantity),0)::int AS quantity, COUNT(*)::int AS events
           FROM deed_events WHERE user_id = $1 GROUP BY deed_key, category
           ORDER BY quantity DESC, deed_key`,
          [user.sub],
        ),
        db.query(
          `SELECT COALESCE(SUM(quantity),0)::int AS quantity, COUNT(*)::int AS events
           FROM deed_events WHERE user_id = $1`,
          [user.sub],
        ),
      ]);
      return {
        summary: {
          totalQuantity: total.rows[0].quantity,
          totalEvents: total.rows[0].events,
          categories: camelize(categories.rows),
          deeds: camelize(deeds.rows),
        },
      };
    });

    api.get('/green-space/deeds', async (request) => {
      const user = await authenticate(request);
      const { limit, offset } = pagination(request);
      const result = await db.query(
        `SELECT * FROM deed_events WHERE user_id = $1
         ORDER BY occurred_on DESC, created_at DESC LIMIT $2 OFFSET $3`,
        [user.sub, limit, offset],
      );
      return { deeds: camelize(result.rows) };
    });

    // Offline sync. Each client event is applied once; replays return the stored result.
    api.post('/sync/events', async (request) => {
      const user = await authenticate(request);
      const input = parse(syncSchema, request.body);
      const results: Row[] = [];

      for (const event of input.events) {
        const existing = await db.query(
          'SELECT result FROM sync_events WHERE user_id = $1 AND client_event_id = $2',
          [user.sub, event.clientEventId],
        );
        if (existing.rows[0]) {
          results.push({
            clientEventId: event.clientEventId,
            status: 'duplicate',
            result: existing.rows[0].result,
          });
          continue;
        }

        try {
          const result = await db.transaction(async (tx) => {
            let applied: Row;
            if (event.type === 'daily_entry.upsert') {
              const payload = parse(dailySchema, event.payload);
              applied = { dailyEntry: publicRow(await upsertDaily(tx, user.sub, payload)) };
            } else if (event.type === 'deed.record') {
              const payload = parse(deedSchema, event.payload);
              const deed = await recordDeed(tx, user.sub, payload);
              applied = { deed: publicRow(deed), duplicate: Boolean(deed.duplicate) };
            } else {
              const payload = parse(z.object({
                habitId: uuidSchema,
                logDate: dateSchema,
                count: z.number().int().min(0).max(100000),
              }), event.payload);
              applied = {
                habitLog: publicRow(await upsertHabitLog(tx, user.sub, payload.habitId, payload)),
              };
            }
            await tx.query(
              `INSERT INTO sync_events (id, user_id, client_event_id, event_type, payload, result)
               VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,
              [newId(), user.sub, event.clientEventId, event.type,
                JSON.stringify(event.payload), JSON.stringify(applied)],
            );
            return applied;
          });
          results.push({ clientEventId: event.clientEventId, status: 'applied', result });
        } catch (error) {
          if (error instanceof ZodError) {
            results.push({
              clientEventId: event.clientEventId,
              status: 'rejected',
              error: { code: 'VALIDATION_ERROR', message: 'Event payload validation failed' },
            });
          } else if (error instanceof HttpError) {
            results.push({
              clientEventId: event.clientEventId,
              status: 'rejected',
              error: { code: error.code, message: error.message },
            });
          } else {
            throw error;
          }
        }
      }
      return { results };
    });

    async function hasEntitlement(
      userId: string,
      scopeType: string,
      scopeIds: string[],
    ): Promise<boolean> {
      const result = await db.query(
        `SELECT id FROM entitlements
         WHERE user_id = $1 AND status = 'active'
           AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
           AND (
             (scope_type = $2 AND scope_id = ANY($3::text[]))
             OR scope_type IN ('bundle', 'plan')
           )
         LIMIT 1`,
        [userId, scopeType, scopeIds],
      );
      return Boolean(result.rows[0]);
    }

    // Discover: courses and library
    api.get('/courses', async () => {
      const result = await db.query(
        `SELECT c.*,
                COUNT(l.id) FILTER (WHERE l.status = 'published')::int AS lesson_count
         FROM courses c LEFT JOIN lessons l ON l.course_id = c.id
         WHERE c.status = 'published'
         GROUP BY c.id ORDER BY c.created_at DESC`,
      );
      return { courses: camelize(result.rows) };
    });

    api.get('/courses/:slug', async (request) => {
      const { slug } = parse(z.object({ slug: slugSchema }), request.params);
      const courseResult = await db.query(
        "SELECT * FROM courses WHERE slug = $1 AND status = 'published'",
        [slug],
      );
      if (!courseResult.rows[0]) throw new HttpError(404, 'COURSE_NOT_FOUND', 'Course not found');
      const lessons = await db.query(
        `SELECT id, course_id, slug, title, description, sort_order, is_free, status, created_at, updated_at
         FROM lessons WHERE course_id = $1 AND status = 'published'
         ORDER BY sort_order, created_at`,
        [courseResult.rows[0].id],
      );
      return {
        course: publicRow(courseResult.rows[0]),
        lessons: camelize(lessons.rows),
      };
    });

    api.get('/courses/:slug/lessons/:lessonSlug/access', async (request) => {
      const params = parse(z.object({ slug: slugSchema, lessonSlug: slugSchema }), request.params);
      const result = await db.query(
        `SELECT l.*, c.slug AS course_slug
         FROM lessons l JOIN courses c ON c.id = l.course_id
         WHERE c.slug = $1 AND l.slug = $2 AND c.status = 'published' AND l.status = 'published'`,
        [params.slug, params.lessonSlug],
      );
      const lesson = result.rows[0];
      if (!lesson) throw new HttpError(404, 'LESSON_NOT_FOUND', 'Lesson not found');

      if (!lesson.is_free) {
        const user = await authenticate(request);
        const allowed = user.role === 'admin' || await hasEntitlement(
          user.sub,
          'course',
          [lesson.course_id, lesson.course_slug],
        );
        if (!allowed) {
          throw new HttpError(403, 'ENTITLEMENT_REQUIRED', 'An active course entitlement is required');
        }
      }
      return {
        lesson: {
          id: lesson.id,
          courseId: lesson.course_id,
          courseSlug: lesson.course_slug,
          slug: lesson.slug,
          title: lesson.title,
          description: lesson.description,
          contentUrl: lesson.content_url,
          isFree: lesson.is_free,
        },
      };
    });

    api.get('/library', async () => {
      const result = await db.query(
        `SELECT id, slug, title, author, item_type, description, is_free, status, created_at, updated_at
         FROM library_items WHERE status = 'published' ORDER BY created_at DESC`,
      );
      return { libraryItems: camelize(result.rows) };
    });

    api.get('/library/:slug/access', async (request) => {
      const { slug } = parse(z.object({ slug: slugSchema }), request.params);
      const result = await db.query(
        "SELECT * FROM library_items WHERE slug = $1 AND status = 'published'",
        [slug],
      );
      const item = result.rows[0];
      if (!item) throw new HttpError(404, 'LIBRARY_ITEM_NOT_FOUND', 'Library item not found');
      if (!item.is_free) {
        const user = await authenticate(request);
        const allowed = user.role === 'admin' || await hasEntitlement(
          user.sub,
          'library',
          [item.id, item.slug],
        );
        if (!allowed) {
          throw new HttpError(403, 'ENTITLEMENT_REQUIRED', 'An active library entitlement is required');
        }
      }
      return { libraryItem: publicRow(item) };
    });

    api.get('/entitlements', async (request) => {
      const user = await authenticate(request);
      const result = await db.query(
        `SELECT *,
                (status = 'active' AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())) AS is_active
         FROM entitlements WHERE user_id = $1 ORDER BY created_at DESC`,
        [user.sub],
      );
      return { entitlements: camelize(result.rows) };
    });

    api.post('/access-codes/redeem', {
      config: { rateLimit: { max: 20, timeWindow: '15 minutes' } },
    }, async (request) => {
      const user = await authenticate(request);
      const input = parse(redeemSchema, request.body);
      const entitlement = await db.transaction(async (tx) => {
        const codeResult = await tx.query(
          'SELECT * FROM access_codes WHERE code_hash = $1 FOR UPDATE',
          [hashAccessCode(input.code)],
        );
        const code = codeResult.rows[0];
        if (!code || code.status !== 'active') {
          throw new HttpError(400, 'INVALID_ACCESS_CODE', 'Access code is invalid');
        }
        if (code.expires_at && new Date(code.expires_at).getTime() <= Date.now()) {
          throw new HttpError(400, 'ACCESS_CODE_EXPIRED', 'Access code has expired');
        }
        if (code.used_count >= code.max_uses) {
          throw new HttpError(400, 'ACCESS_CODE_EXHAUSTED', 'Access code has no remaining uses');
        }
        const existing = await tx.query(
          'SELECT id FROM code_redemptions WHERE access_code_id = $1 AND user_id = $2',
          [code.id, user.sub],
        );
        if (existing.rows[0]) {
          throw new HttpError(409, 'ACCESS_CODE_ALREADY_REDEEMED', 'You already redeemed this code');
        }
        const endsAt = code.duration_days
          ? new Date(Date.now() + code.duration_days * 24 * 60 * 60 * 1000)
          : null;
        const entitlementRow = (await tx.query(
          `INSERT INTO entitlements (id, user_id, scope_type, scope_id, ends_at, source)
           VALUES ($1,$2,$3,$4,$5,'code') RETURNING *`,
          [newId(), user.sub, code.scope_type, code.scope_id, endsAt],
        )).rows[0];
        await tx.query(
          `INSERT INTO code_redemptions (id, access_code_id, user_id, entitlement_id)
           VALUES ($1,$2,$3,$4)`,
          [newId(), code.id, user.sub, entitlementRow.id],
        );
        const usedCount = code.used_count + 1;
        await tx.query(
          `UPDATE access_codes
           SET used_count = $2,
               status = CASE WHEN $2 >= max_uses THEN 'exhausted' ELSE status END,
               updated_at = now()
           WHERE id = $1`,
          [code.id, usedCount],
        );
        await audit(user.sub, 'access_code.redeem', 'entitlement', entitlementRow.id, {
          scopeType: code.scope_type, scopeId: code.scope_id,
        }, tx);
        return entitlementRow;
      });
      return { entitlement: publicRow(entitlement) };
    });

    // Admin content management
    api.post('/admin/courses', async (request, reply) => {
      const admin = await requireAdmin(request);
      const input = parse(courseSchema, request.body);
      const result = await db.query(
        `INSERT INTO courses (id, slug, title, description, status)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [newId(), input.slug, input.title, input.description ?? null, input.status],
      );
      await audit(admin.sub, 'admin.course.create', 'course', result.rows[0].id);
      return reply.status(201).send({ course: publicRow(result.rows[0]) });
    });

    api.post('/admin/courses/:slug/lessons', async (request, reply) => {
      const admin = await requireAdmin(request);
      const { slug } = parse(z.object({ slug: slugSchema }), request.params);
      const input = parse(lessonSchema, request.body);
      const course = await db.query('SELECT id FROM courses WHERE slug = $1', [slug]);
      if (!course.rows[0]) throw new HttpError(404, 'COURSE_NOT_FOUND', 'Course not found');
      const result = await db.query(
        `INSERT INTO lessons (
           id, course_id, slug, title, description, content_url, sort_order, is_free, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [newId(), course.rows[0].id, input.slug, input.title, input.description ?? null,
          input.contentUrl ?? null, input.sortOrder, input.isFree, input.status],
      );
      await audit(admin.sub, 'admin.lesson.create', 'lesson', result.rows[0].id);
      return reply.status(201).send({ lesson: publicRow(result.rows[0]) });
    });

    api.post('/admin/library', async (request, reply) => {
      const admin = await requireAdmin(request);
      const input = parse(librarySchema, request.body);
      const result = await db.query(
        `INSERT INTO library_items (
           id, slug, title, author, item_type, description, content_url, is_free, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [newId(), input.slug, input.title, input.author ?? null, input.itemType,
          input.description ?? null, input.contentUrl ?? null, input.isFree, input.status],
      );
      await audit(admin.sub, 'admin.library.create', 'library_item', result.rows[0].id);
      return reply.status(201).send({ libraryItem: publicRow(result.rows[0]) });
    });

    api.post('/admin/access-codes', async (request, reply) => {
      const admin = await requireAdmin(request);
      const input = parse(accessCodeSchema, request.body);
      if (input.scopeType === 'course') {
        const course = await db.query(
          'SELECT id FROM courses WHERE slug = $1 OR id::text = $1',
          [input.scopeId],
        );
        if (!course.rows[0]) throw new HttpError(404, 'COURSE_NOT_FOUND', 'Course scope not found');
      }
      if (input.scopeType === 'library') {
        const item = await db.query(
          'SELECT id FROM library_items WHERE slug = $1 OR id::text = $1',
          [input.scopeId],
        );
        if (!item.rows[0]) throw new HttpError(404, 'LIBRARY_ITEM_NOT_FOUND', 'Library scope not found');
      }
      const plaintextCode = input.code ?? `DIMA-${newId().replaceAll('-', '').slice(0, 16).toUpperCase()}`;
      const result = await db.query(
        `INSERT INTO access_codes (
           id, code_hash, scope_type, scope_id, duration_days, max_uses, expires_at, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id, scope_type, scope_id, duration_days, max_uses, used_count,
                   expires_at, status, created_at, updated_at`,
        [newId(), hashAccessCode(plaintextCode), input.scopeType, input.scopeId,
          input.durationDays ?? null, input.maxUses,
          input.expiresAt ? new Date(input.expiresAt) : null, admin.sub],
      );
      await audit(admin.sub, 'admin.access_code.create', 'access_code', result.rows[0].id, {
        scopeType: input.scopeType, scopeId: input.scopeId,
      });
      return reply.status(201).send({
        accessCode: publicRow(result.rows[0]),
        code: plaintextCode,
        warning: 'Store this code now; only its hash is kept in the database.',
      });
    });

    // Al-Misk: mandatory source, moderation, no public likes/counts.
    api.get('/misk/posts', async (request) => {
      const user = await optionalAuthenticate(request);
      const query = request.query as Row;
      const mine = query.mine === 'true';
      const moderationStatus = typeof query.status === 'string' ? query.status : null;
      if (mine && !user) throw new HttpError(401, 'UNAUTHORIZED', 'Authentication is required');
      if (moderationStatus && user?.role !== 'admin') {
        throw new HttpError(403, 'FORBIDDEN', 'Admin access is required');
      }
      if (moderationStatus && !['pending', 'approved', 'rejected', 'archived'].includes(moderationStatus)) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid misk status');
      }
      const { limit, offset } = pagination(request);

      let gender: string | null = null;
      if (user) {
        const profile = await db.query('SELECT gender FROM profiles WHERE user_id = $1', [user.sub]);
        gender = profile.rows[0]?.gender ?? null;
      }

      const values: unknown[] = moderationStatus
        ? [user?.sub ?? null, moderationStatus, limit, offset]
        : mine
          ? [user?.sub ?? null, limit, offset]
          : [user?.sub ?? null, gender, limit, offset];
      const limitPlaceholder = mine && !moderationStatus ? '$2' : '$3';
      const offsetPlaceholder = mine && !moderationStatus ? '$3' : '$4';
      const visibility = moderationStatus
        ? 'p.status = $2'
        : mine
          ? 'p.author_id = $1'
        : `(
             p.status = 'approved'
             AND (
               p.visibility = 'public'
               OR ($1::uuid IS NOT NULL AND p.author_id = $1)
               OR (
                 p.visibility = 'same_gender'
                 AND $2::text IS NOT NULL
                 AND author_profile.gender = $2
               )
             )
           )`;
      const result = await db.query(
        `SELECT p.*, author_profile.display_name AS author_name,
                EXISTS (
                  SELECT 1 FROM misk_benefits b
                  WHERE b.post_id = p.id AND b.user_id = $1
                ) AS benefited_by_me,
                CASE WHEN $1::uuid IS NOT NULL AND p.author_id = $1
                  THEN (SELECT COUNT(*)::int FROM misk_benefits b WHERE b.post_id = p.id)
                  ELSE NULL
                END AS private_benefit_count
         FROM misk_posts p
         JOIN profiles author_profile ON author_profile.user_id = p.author_id
         WHERE ${visibility}
         ORDER BY p.created_at DESC
         LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        values,
      );
      return { posts: camelize(result.rows) };
    });

    api.post('/misk/posts', async (request, reply) => {
      const user = await authenticate(request);
      const input = parse(miskSchema, request.body);
      const status = user.role === 'admin' ? 'approved' : 'pending';
      const result = await db.query(
        `INSERT INTO misk_posts (id, author_id, body, source, visibility, status)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [newId(), user.sub, input.body, input.source, input.visibility, status],
      );
      return reply.status(201).send({
        post: { ...publicRow(result.rows[0]), privateBenefitCount: 0, benefitedByMe: false },
      });
    });

    api.patch('/misk/posts/:id', async (request) => {
      const user = await authenticate(request);
      const { id } = parse(z.object({ id: uuidSchema }), request.params);
      const input = parse(miskPatchSchema, request.body);
      if (user.role !== 'admin' && input.status !== 'archived') {
        throw new HttpError(403, 'FORBIDDEN', 'Only an admin can moderate posts');
      }
      const result = user.role === 'admin'
        ? await db.query(
          'UPDATE misk_posts SET status = $2, updated_at = now() WHERE id = $1 RETURNING *',
          [id, input.status],
        )
        : await db.query(
          `UPDATE misk_posts SET status = 'archived', updated_at = now()
           WHERE id = $1 AND author_id = $2 RETURNING *`,
          [id, user.sub],
        );
      if (!result.rows[0]) throw new HttpError(404, 'MISK_POST_NOT_FOUND', 'Misk post not found');
      await audit(user.sub, 'misk.post.status', 'misk_post', id, { status: input.status });
      return { post: publicRow(result.rows[0]) };
    });

    api.post('/misk/posts/:id/benefit', async (request) => {
      const user = await authenticate(request);
      const { id } = parse(z.object({ id: uuidSchema }), request.params);
      const post = await db.query(
        `SELECT p.*, author_profile.gender AS author_gender
         FROM misk_posts p JOIN profiles author_profile ON author_profile.user_id = p.author_id
         WHERE p.id = $1`,
        [id],
      );
      if (!post.rows[0]) throw new HttpError(404, 'MISK_POST_NOT_FOUND', 'Misk post not found');
      const row = post.rows[0];
      if (row.author_id !== user.sub) {
        if (row.status !== 'approved' || row.visibility === 'private') {
          throw new HttpError(404, 'MISK_POST_NOT_FOUND', 'Misk post not found');
        }
        if (row.visibility === 'same_gender') {
          const profile = await db.query('SELECT gender FROM profiles WHERE user_id = $1', [user.sub]);
          if (profile.rows[0]?.gender !== row.author_gender) {
            throw new HttpError(404, 'MISK_POST_NOT_FOUND', 'Misk post not found');
          }
        }
      }

      const existing = await db.query(
        'SELECT post_id FROM misk_benefits WHERE post_id = $1 AND user_id = $2',
        [id, user.sub],
      );
      let benefited: boolean;
      if (existing.rows[0]) {
        await db.query(
          'DELETE FROM misk_benefits WHERE post_id = $1 AND user_id = $2',
          [id, user.sub],
        );
        benefited = false;
      } else {
        await db.query(
          'INSERT INTO misk_benefits (post_id, user_id) VALUES ($1,$2)',
          [id, user.sub],
        );
        benefited = true;
      }
      const response: Row = { benefited, message: benefited ? 'جزاك الله خيرًا' : null };
      if (row.author_id === user.sub) {
        const count = await db.query(
          'SELECT COUNT(*)::int AS count FROM misk_benefits WHERE post_id = $1',
          [id],
        );
        response.privateBenefitCount = count.rows[0].count;
      }
      return response;
    });
  }, { prefix: '/api/v1' });

  return app;
}

