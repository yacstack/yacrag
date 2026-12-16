#!/usr/bin/env node
// Claude Code PreToolUse hook: blocks `git commit` until /security-review has run on
// exactly the staged changes.
//
//   node .claude/hooks/security-review-gate.mjs          hook mode, reads the tool call on stdin
//   node .claude/hooks/security-review-gate.mjs --mark   records the current staged state as reviewed
//
// The marker holds the tree id of the index (`git write-tree`), so any change to the
// staged files after the review requires a new review.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

let cwd = process.cwd();
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', cwd }).trim();

const markerPath = () => join(git('rev-parse', '--absolute-git-dir'), 'security-review.ok');
const stagedTree = () => git('write-tree');

if (process.argv[2] === '--mark') {
  const tree = stagedTree();
  writeFileSync(markerPath(), `${tree}\n`);
  console.log(`security review recorded for staged tree ${tree.slice(0, 12)}`);
  process.exit(0);
}

let input = '';
for await (const chunk of process.stdin) input += chunk;

const event = JSON.parse(input || '{}');
const command = event.tool_input?.command ?? '';
if (event.cwd) cwd = event.cwd;
// `git commit` in command position (start, after && ; | ( $( a backtick or a newline,
// optionally after VAR=value), also with `-C dir` or `-c key=value` options. Text that
// merely mentions git commit in a sentence does not count.
const GIT = String.raw`(?:^|[;&|(\n\x60])\s*(?:\w+=\S*\s+)*git(?:\s+-[Cc]\s+\S+)*\s+`;
if (!new RegExp(`${GIT}commit\\b`).test(command)) process.exit(0);

const deny = (reason) => {
  console.log(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    }),
  );
  process.exit(0);
};

if (
  new RegExp(`${GIT}(add|rm|mv)\\b`).test(command) ||
  new RegExp(`${GIT}commit\\b[^|;&\\n]*\\s(-a|--all|-[a-zA-Z]*a[a-zA-Z]*)\\b`).test(command)
) {
  deny(
    'Stage the files in a separate step (no `git add … && git commit`, no `commit -a`), then run /security-review on the staged changes before committing.',
  );
}

const marker = existsSync(markerPath()) ? readFileSync(markerPath(), 'utf8').trim() : '';
if (marker && marker === stagedTree()) process.exit(0);

deny(
  'This repository is public. Run /security-review on the staged changes first and fix or report its findings. ' +
    'Then record the review with `node .claude/hooks/security-review-gate.mjs --mark` and commit again. ' +
    'Changing the staged files afterwards requires a new review.',
);
