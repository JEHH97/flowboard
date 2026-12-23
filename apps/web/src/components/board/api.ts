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

/** API call with a single transparent refresh-token retry on 401. */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await rawRequest<T>(path, init);
  } catch (error) {
    const isAuthCall = path.startsWith("/auth/");
    if (error instanceof ApiError && error.status === 401 && !isAuthCall) {
      await rawRequest("/auth/refresh", {
        method: "POST",
        body: JSON.stringify({}),
      });
      return rawRequest<T>(path, init);
    }
    throw error;
  }
}
