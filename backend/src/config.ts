export interface AppConfig {
  nodeEnv: string;
  host: string;
  port: number;
  databaseUrl: string;
  databaseSsl: boolean;
  corsOrigins: string[];
  jwtSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlDays: number;
  reviewEncryptionKey: string;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const jwtSecret = env.JWT_SECRET ?? '';
  const reviewEncryptionKey = env.REVIEW_ENCRYPTION_KEY ?? '';

  if (jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must contain at least 32 characters');
  }
  const keyBytes = Buffer.from(reviewEncryptionKey, 'base64');
  if (keyBytes.length !== 32) {
    throw new Error('REVIEW_ENCRYPTION_KEY must be a base64-encoded 32-byte key');
  }

  return {
    nodeEnv: env.NODE_ENV ?? 'development',
    host: env.HOST ?? '0.0.0.0',
    port: positiveInt(env.PORT, 3000),
    databaseUrl: env.DATABASE_URL ?? 'postgres://dima:dima@localhost:5432/dima',
    databaseSsl: env.DATABASE_SSL === 'true',
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    jwtSecret,
    accessTokenTtlSeconds: positiveInt(env.ACCESS_TOKEN_TTL_SECONDS, 900),
    refreshTokenTtlDays: positiveInt(env.REFRESH_TOKEN_TTL_DAYS, 30),
    reviewEncryptionKey,
  };
}
