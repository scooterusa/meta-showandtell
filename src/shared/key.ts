/**
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */

/** 24 alphanumeric characters, case sensitive. */
export const KEY_RE = /^[A-Za-z0-9]{24}$/;

export function isValidKey(value: string): boolean {
  return KEY_RE.test(value);
}

/**
 * Reads the access key from the page URL. Accepted forms:
 *   ?key=KEY      (canonical)
 *   ?=KEY         (as in .../meta-showandtell/?=KEY)
 *   ?KEY          (bare)
 * Returns null when no well-formed key is present.
 */
export function readKeyFromUrl(search: string = window.location.search): string | null {
  const params = new URLSearchParams(search);
  const candidates: string[] = [];
  const named = params.get('key');
  if (named !== null) candidates.push(named);
  const blank = params.get('');
  if (blank !== null) candidates.push(blank);
  for (const name of params.keys()) candidates.push(name);
  return candidates.find(isValidKey) ?? null;
}
