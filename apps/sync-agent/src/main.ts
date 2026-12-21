#!/usr/bin/env node
import { watch } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { accessToken, deviceLogin } from './auth.ts';
import { syncOnce } from './sync.ts';

const HELP = `yacrag-agent – lokale Ordner und Obsidian-Vaults in yacRag synchronisieren

  yacrag-agent login  --issuer <url> [--client kb-agent]
      Anmeldung per Device-Flow beim Identity Provider.

  yacrag-agent sync   --server <url> --connector <id> --dir <pfad> [--watch] [--dry-run] [--key kb_sk_…]
      Gleicht den Ordner einmal ab (oder fortlaufend mit --watch). Mit --key statt Anmeldung
      ein Service-Key mit Scope ingest:write.

Umgebung: KB_SERVER, KB_CONNECTOR, KB_KEY, KB_ISSUER.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    issuer: { type: 'string', default: process.env.KB_ISSUER },
    client: { type: 'string', default: 'kb-agent' },
    server: { type: 'string', default: process.env.KB_SERVER },
    connector: { type: 'string', default: process.env.KB_CONNECTOR },
    dir: { type: 'string' },
    key: { type: 'string', default: process.env.KB_KEY },
    watch: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const log = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);
const fail = (s: string): never => {
  console.error(s);
  process.exit(1);
};

const cmd = positionals[0];
if (values.help || !cmd) {
  console.log(HELP);
  process.exit(0);
}

if (cmd === 'login') {
  if (!values.issuer) fail('--issuer fehlt (z. B. https://login.example.de/realms/kb)');
  await deviceLogin(values.issuer!, values.client!, log);
  log('Angemeldet.');
} else if (cmd === 'sync') {
  if (!values.server || !values.connector || !values.dir) fail('--server, --connector und --dir sind Pflicht');
  const key = values.key;
  const opts = {
    server: values.server!,
    connectorId: values.connector!,
    dir: resolve(values.dir!),
    token: key ? async () => key : accessToken,
    dryRun: values['dry-run'],
    log,
  };
  const run = async () => {
    try {
      const s = await syncOnce(opts);
      log(`fertig: ${s.uploaded} hochgeladen, ${s.deleted} gelöscht, ${s.unchanged} unverändert, ${s.failed} Fehler`);
    } catch (e) {
      log(`Abgleich fehlgeschlagen: ${(e as Error).message}`);
    }
  };
  await run();
  if (values.watch) {
    // Changes are batched: a save in an editor often writes several times.
    let timer: NodeJS.Timeout | null = null;
    let running = false;
    let again = false;
    const trigger = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        if (running) {
          again = true;
          return;
        }
        running = true;
        do {
          again = false;
          await run();
        } while (again);
        running = false;
      }, 2000);
    };
    watch(opts.dir, { recursive: true }, (_e, file) => {
      if (
        file &&
        !String(file)
          .split(/[\\/]/)
          .some((p) => p.startsWith('.'))
      )
        trigger();
    });
    setInterval(trigger, 15 * 60_000); // safety net for missed events
    log(`beobachte ${opts.dir}`);
  }
} else {
  fail(`Unbekannter Befehl: ${cmd}\n\n${HELP}`);
}
