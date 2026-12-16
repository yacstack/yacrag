#!/usr/bin/env node
// Blocks secrets, personal data and confidential terms before they reach the public repository.
//
// Usage:
//   node scripts/hooks/scan-sensitive.mjs              staged changes (pre-commit)
//   node scripts/hooks/scan-sensitive.mjs --message F  commit message file (commit-msg)
//   node scripts/hooks/scan-sensitive.mjs --range A..B changes between two commits (CI)
//   node scripts/hooks/scan-sensitive.mjs --all        every tracked file
//   node scripts/hooks/scan-sensitive.mjs --sources    what is loaded (names only, no values)
//
// Confidential terms (customer names, internal hosts …) never live in this repository.
// They are read from a ```blocked-terms block in CLAUDE.local.md (git-ignored) and from
// the environment variable YACRAG_BLOCKED_TERMS (comma or newline separated, used in CI).
// Credential values from the local, git-ignored .env files are blocked as well.
//
// A line that contains "sensitive-scan: allow" skips the secret and personal-data rules.
// Blocked terms and forbidden files can not be allowed this way.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ALLOW_MARKER = 'sensitive-scan: allow';

function git(...args) {
  return execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
}

const root = git('rev-parse', '--show-toplevel').trim();

// ---------------------------------------------------------------- configuration

function readLocalBlock(name) {
  for (const file of ['CLAUDE.local.md', 'claude.local.md']) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    const match = text.match(new RegExp('```' + name + '\\s*\\n([\\s\\S]*?)```'));
    if (match) return match[1];
  }
  return '';
}

function parseList(text) {
  return text
    .split(/[\n,]/)
    .map((entry) => entry.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

const blockedTerms = [
  ...new Set([...parseList(readLocalBlock('blocked-terms')), ...parseList(process.env.YACRAG_BLOCKED_TERMS ?? '')]),
];

const allowedEmails = [
  ...parseList(readLocalBlock('allowed-emails')),
  ...parseList(process.env.YACRAG_ALLOWED_EMAILS ?? ''),
].map((entry) => entry.toLowerCase());

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const blockedTermRegExps = blockedTerms.map((term) => ({
  term,
  regexp: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, 'iu'),
}));

// Real credentials from the local, git-ignored env files (.env, apps/api/.env.local …).
// Their values are matched literally and never printed; a finding names the variable.
// Values that also stand in .env.example are public defaults and are skipped.
const SECRET_KEY_NAME = /(KEY|SECRET|TOKEN|PASSW|PASS$|PWD|PRIVATE|CREDENTIAL|AUTH|DSN|_URL$)/i;

function parseEnv(text) {
  const entries = [];
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    entries.push([match[1], value]);
  }
  return entries;
}

function loadLocalSecrets() {
  const envFiles = git(
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '-z',
    '--',
    ':(glob)**/.env',
    ':(glob)**/.env.*',
    ':(exclude,glob)**/node_modules/**',
  )
    .split('\0')
    .filter((file) => file && !file.endsWith('.example'));
  const examplePath = join(root, '.env.example');
  const publicValues = new Set(
    existsSync(examplePath) ? parseEnv(readFileSync(examplePath, 'utf8')).map(([, v]) => v) : [],
  );
  const secrets = new Map();
  for (const file of envFiles) {
    for (const [key, value] of parseEnv(readFileSync(join(root, file), 'utf8'))) {
      const candidates = [];
      if (SECRET_KEY_NAME.test(key) && !/^https?:\/\/[^@]*$/.test(value)) candidates.push(value);
      // password inside a connection string: scheme://user:password@host
      const password = value.match(/:\/\/[^\s:@/]+:([^\s@/]+)@/)?.[1];
      if (password) candidates.push(password);
      for (const candidate of candidates) {
        if (candidate.length < 8 || publicValues.has(candidate) || /^(true|false|\d+)$/i.test(candidate)) continue;
        if (!secrets.has(candidate)) secrets.set(candidate, `${key} from ${file}`);
      }
    }
  }
  return [...secrets];
}

const localSecrets = loadLocalSecrets();

// ---------------------------------------------------------------- rules

const FORBIDDEN_FILES = [
  { name: 'environment file', test: (p) => /(^|\/)\.env(\.[^/]+)?$/.test(p) && !/\.env\.example$/.test(p) },
  { name: 'private key or keystore', test: (p) => /\.(pem|key|p12|pfx|jks|keystore)$/i.test(p) },
  { name: 'SSH key', test: (p) => /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/.test(p) },
  { name: 'Claude local settings', test: (p) => /(^|\/)\.claude\/settings\.local\.json$/.test(p) },
  { name: 'local Claude notes', test: (p) => /(^|\/)claude\.local\.md$/i.test(p) },
  { name: 'credentials file', test: (p) => /(^|\/)(credentials\.json|\.netrc|\.pgpass)$/.test(p) },
];

const SECRET_PATTERNS = [
  { name: 'private key', regexp: /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----/ },
  { name: 'AWS access key', regexp: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', regexp: /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
  { name: 'Anthropic API key', regexp: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'OpenAI API key', regexp: /\bsk-(proj-|svcacct-)?[A-Za-z0-9_-]{32,}/ },
  { name: 'Slack token', regexp: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'Google API key', regexp: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Stripe live key', regexp: /\b[rs]k_live_[0-9A-Za-z]{20,}/ },
  { name: 'JSON Web Token', regexp: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
];

const PLACEHOLDER =
  /(\$\{|\$\(|<[^>]*>|process\.env|import\.meta|your|example|changeme|change-me|placeholder|dummy|sample|redacted|xxxx|\*\*\*\*|test|fake|secret|password|localhost)/i;

function entropy(value) {
  const counts = {};
  for (const char of value) counts[char] = (counts[char] ?? 0) + 1;
  return Object.values(counts).reduce((sum, n) => {
    const p = n / value.length;
    return sum - p * Math.log2(p);
  }, 0);
}

// key = "value" style assignments of secrets with a real-looking value
const ASSIGNMENT =
  /\b([A-Za-z0-9_]*(api[_-]?key|secret|passw(or)?d|token|private[_-]?key|access[_-]?key)[A-Za-z0-9_]*)["']?\s*[:=]\s*["'`]([^"'`\s]{12,})["'`]/gi;

// scheme://user:password@host
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/'"`]+:([^\s@/'"`]+)@([^\s/:'"`]+)/gi;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;

const ALLOWED_EMAIL_DOMAINS =
  /(^|\.)(example\.(com|org|net)|example|test|invalid|local|localhost|users\.noreply\.github\.com)$/i;

const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g;

function isValidIban(raw) {
  const iban = raw.replace(/ /g, '');
  if (iban.length < 15 || iban.length > 34) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  const digits = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let remainder = 0;
  for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1;
}

const CARD = /\b(?:\d[ -]?){13,19}\b/g;

function isValidCard(raw) {
  const digits = raw.replace(/[ -]/g, '');
  if (digits.length < 13 || digits.length > 19 || /^(\d)\1+$/.test(digits)) return false;
  if (!/^[3-6]/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

const mask = (value) => (value.length <= 6 ? '***' : `${value.slice(0, 4)}…(${value.length} chars)`);

// ---------------------------------------------------------------- scanning

const findings = [];
const report = (file, line, rule, detail) => findings.push({ file, line, rule, detail });

function scanFileName(file) {
  for (const rule of FORBIDDEN_FILES) {
    if (rule.test(file)) report(file, 0, 'forbidden file', rule.name);
  }
  for (const { term, regexp } of blockedTermRegExps) {
    if (regexp.test(file)) report(file, 0, 'confidential term in path', term);
  }
}

function scanLine(file, lineNumber, text) {
  for (const { term, regexp } of blockedTermRegExps) {
    if (regexp.test(text)) report(file, lineNumber, 'confidential term', term);
  }
  for (const [value, source] of localSecrets) {
    if (text.includes(value)) report(file, lineNumber, 'local credential', `value of ${source}`);
  }
  if (text.includes(ALLOW_MARKER)) return;
  // Lockfiles hold integrity hashes and registry URLs only.
  if (/(^|\/)pnpm-lock\.yaml$/.test(file)) return;

  for (const { name, regexp } of SECRET_PATTERNS) {
    const match = text.match(regexp);
    if (match) report(file, lineNumber, 'secret', `${name}: ${mask(match[0])}`);
  }
  for (const match of text.matchAll(ASSIGNMENT)) {
    const value = match[4];
    // Real keys mix letters and digits; labels and constant names do not.
    if (PLACEHOLDER.test(value) || !/\d/.test(value) || !/[A-Za-z]/.test(value) || entropy(value) < 3.5) continue;
    report(file, lineNumber, 'secret', `${match[1]} = ${mask(value)}`);
  }
  for (const match of text.matchAll(URL_CREDENTIALS)) {
    const [, password] = match;
    if (PLACEHOLDER.test(password) || password.length < 12 || entropy(password) < 3) continue;
    report(file, lineNumber, 'secret', `credentials in URL: ${mask(password)}`);
  }
  for (const match of text.matchAll(EMAIL)) {
    const email = match[0].toLowerCase();
    const domain = email.split('@')[1];
    // user:password@host is reported by the URL rule
    if (text[match.index - 1] === ':') continue;
    if (ALLOWED_EMAIL_DOMAINS.test(domain)) continue;
    if (/^(no-?reply[^@]*|git)@/.test(email)) continue;
    // One-letter domains (a@x.de) are test fixtures.
    if (/^[a-z0-9]\.[a-z]{2,}$/.test(domain)) continue;
    if (allowedEmails.includes(email) || allowedEmails.includes(`@${domain}`)) continue;
    report(file, lineNumber, 'personal data', `email address ${email}`);
  }
  for (const match of text.matchAll(IBAN)) {
    if (isValidIban(match[0])) report(file, lineNumber, 'personal data', `IBAN ${mask(match[0])}`);
  }
  for (const match of text.matchAll(CARD)) {
    if (isValidCard(match[0])) report(file, lineNumber, 'personal data', `card number ${mask(match[0])}`);
  }
}

function scanDiff(diff) {
  let file = null;
  let lineNumber = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.slice(4) === '/dev/null' ? null : line.slice(4);
      continue;
    }
    if (line.startsWith('@@')) {
      const match = line.match(/\+(\d+)/);
      lineNumber = match ? Number(match[1]) : 0;
      continue;
    }
    if (file && line.startsWith('+')) {
      scanLine(file, lineNumber, line.slice(1));
      lineNumber++;
    }
  }
}

function isBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

const args = process.argv.slice(2);
const mode = args[0] ?? '--staged';
let scope;

if (mode === '--sources') {
  console.log(`${blockedTerms.length} confidential terms`);
  console.log(`${localSecrets.length} local credentials (values not shown):`);
  for (const [, source] of localSecrets) console.log(`  ${source}`);
  process.exit(0);
}

if (mode === '--message') {
  scope = 'commit message';
  const text = readFileSync(args[1], 'utf8');
  text.split('\n').forEach((line, index) => {
    if (!line.startsWith('#')) scanLine('COMMIT_EDITMSG', index + 1, line);
  });
} else if (mode === '--all') {
  scope = 'tracked files';
  for (const file of git('ls-files', '-z').split('\0').filter(Boolean)) {
    scanFileName(file);
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const buffer = readFileSync(path);
    if (isBinary(buffer)) continue;
    buffer
      .toString('utf8')
      .split('\n')
      .forEach((line, index) => scanLine(file, index + 1, line));
  }
} else if (mode === '--range') {
  scope = `changes ${args[1]}`;
  const [base, head] = args[1].split('..');
  const range = `${base}...${head || 'HEAD'}`;
  git('diff', '--name-only', '-z', '--diff-filter=ACMR', range).split('\0').filter(Boolean).forEach(scanFileName);
  scanDiff(git('diff', '--no-color', '--no-ext-diff', '--no-prefix', '-U0', '--diff-filter=ACMR', range));
  git('log', '--format=%B', range.replace('...', '..'))
    .split('\n')
    .forEach((line, index) => scanLine('commit messages', index + 1, line));
} else {
  scope = 'staged changes';
  git('diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR').split('\0').filter(Boolean).forEach(scanFileName);
  scanDiff(git('diff', '--cached', '--no-color', '--no-ext-diff', '--no-prefix', '-U0', '--diff-filter=ACMR'));
}

if (blockedTerms.length === 0) {
  console.warn(
    'sensitive-scan: no confidential terms configured (CLAUDE.local.md ```blocked-terms block or YACRAG_BLOCKED_TERMS).',
  );
}

if (findings.length === 0) process.exit(0);

console.error(`\nsensitive-scan: ${findings.length} finding(s) in ${scope}. This repository is public.\n`);
for (const { file, line, rule, detail } of findings) {
  console.error(`  ${file}${line ? `:${line}` : ''}  [${rule}]  ${detail}`);
}
console.error(`
Remove the data, or move it to an ignored file (.env, CLAUDE.local.md).
False positive for a secret or personal-data rule: add "${ALLOW_MARKER}" to that line.
`);
process.exit(1);
