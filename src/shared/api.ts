/**
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
import {API_BASE} from './config';

export type Role = 'host' | 'viewer';

export interface AuthResult {
  token: string;
  /** Unix seconds. */
  expiresAt: number;
  iceServers: RTCIceServer[];
}

export class ApiError extends Error {
  constructor(
    public code: 'invalid_key' | 'too_many_attempts' | 'not_configured' | 'network' | 'server',
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

/** Exchanges the access key for a short-lived session token. The Worker holds the real key. */
export async function authenticate(key: string, role: Role): Promise<AuthResult> {
  if (!API_BASE) {
    throw new ApiError('not_configured', 'This build has no server address (VITE_API_BASE).');
  }
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/auth`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({key, role}),
    });
  } catch {
    throw new ApiError('network', 'Could not reach the server. Check your connection.');
  }
  if (res.ok) return (await res.json()) as AuthResult;
  let body: {error?: string; retryAfter?: number} = {};
  try {
    body = await res.json();
  } catch {
    /* ignore */
  }
  if (res.status === 401) throw new ApiError('invalid_key', 'That access key was not accepted.');
  if (res.status === 429) {
    throw new ApiError('too_many_attempts', 'Too many wrong keys. Try again later.', body.retryAfter);
  }
  if (body.error === 'server_misconfigured') {
    throw new ApiError('server', 'The server has no valid access key configured.');
  }
  throw new ApiError('server', `Server error (${res.status}).`);
}

export function wsUrl(role: Role): string {
  return `${API_BASE.replace(/^http/, 'ws')}/api/ws?role=${role}`;
}
