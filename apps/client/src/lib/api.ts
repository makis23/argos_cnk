// apps/client/src/lib/api.ts
import type { ApiFieldError, ApiResponse } from '@argos/types';
import env from '@/config/env';

/** A failed API call: the server's message, the HTTP status, and any per-field errors. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fieldErrors: ApiFieldError[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type Query = Record<string, string | number | boolean | null | undefined>;

interface RequestOptions {
  /** Added to the URL; null and undefined values are left out. */
  query?: Query;
  signal?: AbortSignal;
}

const url = (path: string, query?: Query): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const qs = params.toString();
  return `${env.API_URL}/api${path}${qs ? `?${qs}` : ''}`;
};

/** The server's message: a string, or `{ message }` on older endpoints. */
const messageOf = (error: unknown): string | undefined =>
  typeof error === 'string' ? error : (error as { message?: string } | null)?.message;

async function request<T>(method: string, path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
  const res = await fetch(url(path, options.query), {
    method,
    credentials: 'include',
    signal: options.signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // A 204 has no body by definition.
  if (res.status === 204) return undefined as T;
  const payload = (await res.json().catch(() => null)) as ApiResponse<T> | null;
  if (!res.ok || payload?.success !== true) {
    throw new ApiError(messageOf(payload?.error) ?? `Request failed (${res.status})`, res.status, payload?.errors ?? []);
  }
  return payload.data as T;
}

/**
 * Calls to the Argos API. `path` is relative to `/api` (e.g. `/time/entries`). Sends the session
 * cookie and JSON, unwraps the `{ success, data, error }` envelope, and throws ApiError on failure.
 */
export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, undefined, options),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, body, options),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PUT', path, body, options),
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PATCH', path, body, options),
  delete: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('DELETE', path, body, options),

  /**
   * Downloads a file (CSV export…) to the user's machine. The name comes from the server's
   * Content-Disposition when it sends one, otherwise `fallbackName`.
   */
  async download(path: string, fallbackName: string, options?: RequestOptions): Promise<void> {
    const res = await fetch(url(path, options?.query), { credentials: 'include', signal: options?.signal });
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as ApiResponse<unknown> | null;
      throw new ApiError(messageOf(payload?.error) ?? `Download failed (${res.status})`, res.status);
    }
    const name = res.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ?? fallbackName;
    const objectUrl = URL.createObjectURL(await res.blob());
    try {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      // The click has started the download; holding the blob would pin the file in memory.
      URL.revokeObjectURL(objectUrl);
    }
  },
};
