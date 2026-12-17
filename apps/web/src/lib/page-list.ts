/** Page numbers around the current one, with `null` for a gap: 1 … 4 5 6 … 20. */
export function pageList(page: number, count: number): (number | null)[] {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i);
  const out: (number | null)[] = [0];
  const from = Math.max(1, Math.min(page - 1, count - 5));
  const to = Math.min(count - 2, Math.max(page + 1, 4));
  if (from > 1) out.push(null);
  for (let i = from; i <= to; i++) out.push(i);
  if (to < count - 2) out.push(null);
  out.push(count - 1);
  return out;
}
