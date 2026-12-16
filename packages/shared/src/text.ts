/**
 * Removes the given characters from the start and/or end of a string in linear time.
 *
 * Replaces patterns like `/^-+|-+$/g` or `/\/+$/`: a regex engine retries `x+$` from every position of a long run of
 * `x` that is not at the end, which is quadratic (ReDoS) on input such as `"/".repeat(100_000) + "a"`.
 */
export function trimChars(s: string, chars: string, side: 'both' | 'start' | 'end' = 'both'): string {
  let start = 0;
  let end = s.length;
  if (side !== 'end') while (start < end && chars.includes(s[start]!)) start++;
  if (side !== 'start') while (end > start && chars.includes(s[end - 1]!)) end--;
  return s.slice(start, end);
}

/** `https://x.example/api///` → `https://x.example/api`. */
export const withoutTrailingSlashes = (url: string) => trimChars(url, '/', 'end');
