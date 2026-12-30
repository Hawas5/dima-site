/**
 * Minimal Dima frontend API client.
 *
 * Browser example:
 *   const api = new DimaApiClient(import.meta.env.VITE_API_URL, localStorageTokenStore);
 *
 * For a production web app, review refresh-token storage for your deployment.
 * An HttpOnly Secure cookie is preferable when the API and site share a trusted domain.
 */

export interface TokenStore {
  getAccessToken(): string | null;
  getRefreshToken(): string | null;
  setTokens(accessToken: string, refreshToken: string): void;
  clear(): void;
}

export const localStorageTokenStore: TokenStore = {
  getAccessToken: () => localStorage.getItem('dima.accessToken'),
  getRefreshToken: () => localStorage.getItem('dima.refreshToken'),
  setTokens(accessToken, refreshToken) {
    localStorage.setItem('dima.accessToken', accessToken);
    localStorage.setItem('dima.refreshToken', refreshToken);
  },
  clear() {
    localStorage.removeItem('dima.accessToken');
    localStorage.removeItem('dima.refreshToken');
  },
};

export class DimaApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

interface AuthResponse {
  user: Record<string, unknown>;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export class DimaApiClient {
  private refreshPromise: Promise<void> | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly tokens: TokenStore,
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async register(input: {
    email: string;
    password: string;
    displayName: string;
    gender: 'male' | 'female';
    timezone?: string;
    onboarding?: Record<string, unknown>;
    journey?: {
      title?: string;
      intention?: string;
      startDate: string;
      durationDays?: number;
      plan?: Record<string, unknown>;
    };
  }): Promise<AuthResponse> {
    const result = await this.raw<AuthResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    this.tokens.setTokens(result.accessToken, result.refreshToken);
    return result;
  }

  async login(email: string, password: string): Promise<AuthResponse> {
    const result = await this.raw<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    this.tokens.setTokens(result.accessToken, result.refreshToken);
    return result;
  }

  async logout(): Promise<void> {
    const refreshToken = this.tokens.getRefreshToken();
    try {
      if (refreshToken) {
        await this.raw('/auth/logout', {
          method: 'POST',
          body: JSON.stringify({ refreshToken }),
        });
      }
    } finally {
      this.tokens.clear();
    }
  }

  me() {
    return this.request('/me');
  }

  currentJourney() {
    return this.request('/journeys/current');
  }

  saveDailyEntry(date: string, entry: Record<string, unknown>) {
    return this.request(`/daily-entries/${date}`, {
      method: 'PUT',
      body: JSON.stringify(entry),
    });
  }

  recordDeed(deed: {
    deedKey: string;
    category: 'palm' | 'tree' | 'house' | 'mosque' | 'well' | 'treasure' | 'other';
    quantity?: number;
    occurredOn: string;
    idempotencyKey: string;
    metadata?: Record<string, unknown>;
  }) {
    return this.request('/green-space/deeds', {
      method: 'POST',
      body: JSON.stringify(deed),
    });
  }

  greenSpaceSummary() {
    return this.request('/green-space/summary');
  }

  saveReview(date: string, summary: Record<string, unknown>, payload: unknown) {
    return this.request(`/reviews/${date}`, {
      method: 'PUT',
      body: JSON.stringify({ summary, payload }),
    });
  }

  syncEvents(events: Array<{
    clientEventId: string;
    type: 'daily_entry.upsert' | 'deed.record' | 'habit_log.upsert';
    payload: unknown;
  }>) {
    return this.request('/sync/events', {
      method: 'POST',
      body: JSON.stringify({ events }),
    });
  }

  courses() {
    return this.raw('/courses');
  }

  redeemAccessCode(code: string) {
    return this.request('/access-codes/redeem', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  }

  miskPosts(mine = false) {
    return this.request(`/misk/posts${mine ? '?mine=true' : ''}`);
  }

  createMiskPost(input: {
    body: string;
    source: string;
    visibility?: 'public' | 'same_gender' | 'private';
  }) {
    return this.request('/misk/posts', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  toggleMiskBenefit(postId: string) {
    return this.request(`/misk/posts/${postId}/benefit`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async request<T = any>(path: string, init: RequestInit = {}): Promise<T> {
    try {
      return await this.raw<T>(path, init, true);
    } catch (error) {
      if (!(error instanceof DimaApiError) || error.status !== 401) throw error;
      await this.refresh();
      return this.raw<T>(path, init, true);
    }
  }

  private async refresh(): Promise<void> {
    if (!this.refreshPromise) {
      this.refreshPromise = (async () => {
        const refreshToken = this.tokens.getRefreshToken();
        if (!refreshToken) throw new DimaApiError(401, 'UNAUTHORIZED', 'Login is required');
        try {
          const result = await this.raw<{ accessToken: string; refreshToken: string }>('/auth/refresh', {
            method: 'POST',
            body: JSON.stringify({ refreshToken }),
          });
          this.tokens.setTokens(result.accessToken, result.refreshToken);
        } catch (error) {
          this.tokens.clear();
          throw error;
        }
      })().finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  private async raw<T = any>(
    path: string,
    init: RequestInit = {},
    authenticated = false,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('content-type', 'application/json');
    if (authenticated) {
      const accessToken = this.tokens.getAccessToken();
      if (accessToken) headers.set('authorization', `Bearer ${accessToken}`);
    }

    const response = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    if (response.status === 204) return undefined as T;

    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new DimaApiError(
        response.status,
        data?.error?.code ?? 'REQUEST_ERROR',
        data?.error?.message ?? 'Request failed',
        data?.error?.details,
      );
    }
    return data as T;
  }
}
