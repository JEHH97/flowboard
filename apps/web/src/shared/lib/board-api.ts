const API = "/api";

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function rawRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    credentials: "include",
    // A hung request must not leave spinners running forever.
    signal: init?.signal ?? AbortSignal.timeout(20000),
    headers: { "content-type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
    };
    throw new ApiError(
      body.error ?? "Request failed",
      response.status,
      body.code,
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

/**
 * Refresh tokens rotate on use and reuse always loses, so concurrent 401s
 * must share one in-flight refresh instead of racing each other.
 */
let refreshInFlight: Promise<unknown> | null = null;

function refreshSession(): Promise<unknown> {
  refreshInFlight ??= rawRequest("/auth/refresh", {
    method: "POST",
    body: JSON.stringify({}),
  }).finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/**
 * Session-expired notification: when a 401 cannot be healed by the
 * refresh token (expired, revoked, logged out elsewhere), the app
 * shell is told once so it can return to the sign-in screen instead
 * of leaving a dead board on screen failing every action. Network
 * failures never trigger it — offline is not signed out.
 */
let sessionExpiredHandler: (() => void) | null = null;
let lastExpiryNoticeAt = 0;

export function onSessionExpired(handler: (() => void) | null): void {
  sessionExpiredHandler = handler;
}

function notifySessionExpired(): void {
  const now = Date.now();
  if (now - lastExpiryNoticeAt < 5000) return;
  lastExpiryNoticeAt = now;
  sessionExpiredHandler?.();
}

/** API call with a single transparent refresh-token retry on 401. */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await rawRequest<T>(path, init);
  } catch (error) {
    const isAuthCall = path.startsWith("/auth/");
    if (error instanceof ApiError && error.status === 401 && !isAuthCall) {
      try {
        await refreshSession();
      } catch (refreshError) {
        if (refreshError instanceof ApiError && refreshError.status === 401)
          notifySessionExpired();
        throw error;
      }
      try {
        return await rawRequest<T>(path, init);
      } catch (retryError) {
        if (retryError instanceof ApiError && retryError.status === 401)
          notifySessionExpired();
        throw retryError;
      }
    }
    throw error;
  }
}
