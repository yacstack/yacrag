#!/usr/bin/env node
/* global fetch -- Node 18+ */
/**
 * Retrieval and answer evaluation against a running instance: known questions with the document that must be found.
 *
 *   YACRAG_URL=https://kb.example.de YACRAG_KEY=<key> node scripts/eval.mjs eval/questions.json [--mode search|chat] [--min-hit5 0.8]
 *
 * mode search (default): POST /api/search, rank of the expected document among the hits (service key with search:read
 *   or personal key). Measures the search alone; typos are expected to fail here.
 * mode chat: POST /api/chat, rank of the expected document among the sources of the answer (personal key: the chats
 *   are created in that person's account). Measures the whole answer, search tool and retries included.
 *
 * Prints one line per question and hit@1, hit@5 and MRR; exits 1 if hit@5 is below --min-hit5.
 */
import { readFile } from 'node:fs/promises';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const file = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const mode = opt('mode', 'search');
const minHit5 = Number(opt('min-hit5', '0'));
const base = (process.env.YACRAG_URL ?? '').replace(/\/+$/, '');
const key = process.env.YACRAG_KEY ?? '';
if (!file || !base || !key || !['search', 'chat'].includes(mode)) {
  console.error(
    'Usage: YACRAG_URL=… YACRAG_KEY=… node scripts/eval.mjs <questions.json> [--mode search|chat] [--min-hit5 0.8]',
  );
  process.exit(2);
}

/** @type {{ question: string; workspaceId: string; expect: { documentId?: string; title?: string } }[]} */
const cases = JSON.parse(await readFile(file, 'utf8'));
const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };

const matches = (expect) => (hit) =>
  (expect.documentId && hit.documentId === expect.documentId) ||
  (expect.title &&
    String(hit.title ?? '')
      .toLowerCase()
      .includes(expect.title.toLowerCase()));

/** Documents in ranked order, each once. */
async function rankedDocs(c) {
  if (mode === 'search') {
    const res = await fetch(`${base}/api/search`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: c.question, limit: 10, filters: { workspaceIds: [c.workspaceId] } }),
    });
    if (!res.ok) throw new Error(`search: HTTP ${res.status}`);
    return (await res.json()).hits;
  }
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ message: c.question, workspaceId: c.workspaceId }),
  });
  if (!res.ok) throw new Error(`chat: HTTP ${res.status}`);
  // AI SDK UI message stream: `data:` lines with JSON chunks; the sources are the last `data-citations` part.
  const chunks = (await res.text())
    .split('\n')
    .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
    .map((l) => JSON.parse(l.slice(6)));
  const error = chunks.find((c) => c.type === 'error');
  if (error) throw new Error(`chat: ${error.errorText}`);
  return chunks.filter((c) => c.type === 'data-citations').at(-1)?.data ?? [];
}

let hit1 = 0;
let hit5 = 0;
let rr = 0;
for (const c of cases) {
  let rank;
  try {
    const seen = new Set();
    const docs = (await rankedDocs(c)).filter((h) => !seen.has(h.documentId) && seen.add(h.documentId));
    rank = docs.findIndex(matches(c.expect)) + 1;
  } catch (e) {
    console.log(`ERR   ${c.question}  (${e.message})`);
    continue;
  }
  if (rank === 1) hit1++;
  if (rank && rank <= 5) hit5++;
  if (rank) rr += 1 / rank;
  console.log(`${rank ? `#${rank}`.padEnd(5) : 'miss '} ${c.question}`);
}
const n = cases.length || 1;
const r = (x) => (x / n).toFixed(2);
console.log(`\n${mode}: ${cases.length} questions · hit@1 ${r(hit1)} · hit@5 ${r(hit5)} · MRR ${r(rr)}`);
if (hit5 / n < minHit5) process.exit(1);
