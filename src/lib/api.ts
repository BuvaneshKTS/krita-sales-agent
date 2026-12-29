import { getAccessToken } from './googleAuth';

export class ApiError extends Error {
  status: number;
  googleAuthRequired?: boolean;
  constructor(message: string, status: number, googleAuthRequired?: boolean) {
    super(message);
    this.status = status;
    this.googleAuthRequired = googleAuthRequired;
  }
}

export async function apiRequest<T>(
  path: string,
  token: string,
  options: RequestInit = {}
): Promise<T> {
  const googleToken = getAccessToken();
  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(googleToken ? { 'X-Google-Access-Token': googleToken } : {}),
      ...(options.headers || {}),
    },
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    googleAuthRequired?: boolean;
  } & T;
  if (!res.ok) {
    throw new ApiError(
      payload.error || `Request failed (${res.status}).`,
      res.status,
      payload.googleAuthRequired
    );
  }
  return payload as T;
}
