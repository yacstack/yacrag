import type { ApiLocale } from './locale.ts';

/**
 * English texts of the API's error messages. The services write German messages (`ServiceError`); the API answers
 * in English when the caller asks for it (`Accept-Language`). `{0}`, `{1}` … stand for names and numbers in the
 * message and are carried over. A message without an entry stays German, so a missing entry is never an error;
 * `apps/api/test/error-messages.test.ts` fails when a literal message in the services or the API has none.
 */
export const ERROR_MESSAGES_EN: ReadonlyArray<readonly [de: string, en: string]> = [
  // Generic
  ['Nicht gefunden', 'Not found'],
  ['Keine Berechtigung', 'Permission denied'],
  ['Fehler', 'Error'],
  ['Interner Fehler', 'Internal error'],
  ['Unbekannter Pfad', 'Unknown path'],
  ['Body zu groß', 'Body too large'],
  ['Datei bei der Prüfung blockiert', 'File blocked by the file check'],
  ['API nicht erreichbar', 'API not reachable'],
  // Sign-in, keys, rights
  ['Nicht angemeldet', 'Not signed in'],
  ['Benutzer oder Passwort falsch', 'Wrong user or password'],
  ['Lokale Anmeldung ist nicht eingerichtet', 'Local sign-in is not set up'],
  ['Zu viele Fehlversuche, bitte 15 Minuten warten', 'Too many failed attempts, please wait 15 minutes'],
  ['Schlüssel oder Token ungültig, abgelaufen oder widerrufen', 'Key or token invalid, expired or revoked'],
  // Local accounts
  ['Lokale Konten sind nicht eingeschaltet', 'Local accounts are not switched on'],
  ['Selbstregistrierung ist nicht eingeschaltet', 'Self-registration is not switched on'],
  ['Es ist kein Mailserver eingerichtet', 'No mail server is set up'],
  ['Das Passwort braucht mindestens {0} Zeichen', 'The password needs at least {0} characters'],
  ['Das Passwort darf höchstens {0} Zeichen haben', 'The password may have at most {0} characters'],
  ['Das Passwort darf nicht aus der E-Mail-Adresse bestehen', 'The password must not be made of the e-mail address'],
  ['Dieses Passwort ist zu leicht zu erraten', 'This password is too easy to guess'],
  ['Der Link ist abgelaufen oder wurde schon benutzt', 'The link has expired or was already used'],
  [
    'Für diese Adresse gibt es schon ein Konto. Bitte melden Sie sich an',
    'This address already has an account. Please sign in',
  ],
  ['Das Konto wurde angelegt. Bitte melden Sie sich an', 'The account was created. Please sign in'],
  ['Das aktuelle Passwort ist falsch', 'The current password is wrong'],
  [
    'Das Passwort dieses Kontos wird nicht in yacRag verwaltet',
    'The password of this account is not managed in yacRag',
  ],
  ['Konto nicht gefunden', 'Account not found'],
  ['Das Konto ist gesperrt', 'The account is locked'],
  ['Zu dieser Adresse gibt es ein gesperrtes Konto', 'There is a locked account for this address'],
  ['Das eigene Konto lässt sich nicht sperren', 'You cannot lock your own account'],
  ['Der letzte aktive Super-Admin lässt sich nicht sperren', 'The last active super admin cannot be locked'],
  [
    'Zu viele Anfragen, bitte versuchen Sie es in einer Stunde erneut',
    'Too many requests, please try again in an hour',
  ],
  ['Header X-KB-Request fehlt', 'Header X-KB-Request missing'],
  ['Webhook-Token ungültig', 'Webhook token invalid'],
  ['Nur für angemeldete Personen', 'Only for signed-in people'],
  ['Nur für angemeldete Personen; Systeme nutzen die Push-API', 'Only for signed-in people; systems use the push API'],
  ['Persönliche Schlüssel gibt es nur für angemeldete Personen', 'Personal keys are only for signed-in people'],
  ['Schlüssel nicht gefunden', 'Key not found'],
  ['Schlüssel ist nicht an diesen Workspace gebunden', 'The key is not bound to this workspace'],
  ['Kein Mitglied dieses Workspace', 'Not a member of this workspace'],
  ['Scope ingest:write fehlt', 'Scope ingest:write missing'],
  ['Scope search:read fehlt', 'Scope search:read missing'],
  ['Für target=wiki fehlt der Scope wiki:write', 'target=wiki needs the scope wiki:write'],
  ['Für Wiki-Seiten fehlt der Scope wiki:write', 'Wiki pages need the scope wiki:write'],
  ['Keine Berechtigung für diese Agent-Quelle', 'No permission for this agent source'],
  [
    'Diese Rolle kommt aus SUPERADMIN_EMAILS und wird dort geändert.',
    'This role comes from SUPERADMIN_EMAILS and is changed there.',
  ],
  ['Zu viele Anfragen, bitte in {0} s erneut versuchen', 'Too many requests, please try again in {0} s'],
  // Objects not found
  ['Agent-Quelle nicht gefunden', 'Agent source not found'],
  ['Antwort nicht gefunden', 'Answer not found'],
  ['Aufgabe nicht gefunden', 'Task not found'],
  ['Bereich nicht gefunden', 'Space not found'],
  ['Chat nicht gefunden', 'Chat not found'],
  ['Datei nicht gefunden', 'File not found'],
  ['Dokument nicht gefunden', 'Document not found'],
  ['Entwurf nicht gefunden', 'Draft not found'],
  ['Quelle nicht gefunden', 'Source not found'],
  ['Seite nicht gefunden', 'Page not found'],
  ['Seite oder Ordner nicht gefunden', 'Page or folder not found'],
  ['Version nicht gefunden', 'Version not found'],
  ['Wissensbasis nicht gefunden', 'Knowledge base not found'],
  ['Wiki-Bereich „{0}“ gibt es in diesem Workspace nicht', 'There is no wiki space “{0}” in this workspace'],
  [
    'Keine Datei im Plattformspeicher; Original liegt in der Quelle',
    'No file in the platform storage; the original is in the source',
  ],
  // Wiki
  ['Bereich existiert bereits', 'The space already exists'],
  ['Unter diesem Pfad gibt es schon eine Seite', 'There is already a page at this path'],
  ['Unter „{0}“ gibt es schon eine Seite', 'There is already a page at “{0}”'],
  ['Den Ordner gibt es schon', 'The folder already exists'],
  ['Den Ordner „{0}“ gibt es schon', 'The folder “{0}” already exists'],
  ['Die Seite wurde inzwischen geändert', 'The page has been changed in the meantime'],
  ['If-Match mit dem ETag der Seite fehlt', 'If-Match with the ETag of the page missing'],
  ['Die Startseite eines Bereichs lässt sich nicht verschieben', 'The home page of a space cannot be moved'],
  ['Die Startseite eines Bereichs lässt sich nicht löschen', 'The home page of a space cannot be deleted'],
  ['Unter der Startseite lassen sich keine Ordner anlegen', 'Folders cannot be created under the home page'],
  ['Ein Ordner lässt sich nicht in sich selbst verschieben', 'A folder cannot be moved into itself'],
  ['Bild größer als 10 MB', 'Image larger than 10 MB'],
  ['Nur Bilder (PNG, JPEG, GIF, WebP) lassen sich hochladen', 'Only images (PNG, JPEG, GIF, WebP) can be uploaded'],
  [
    'Der Entwurf gehört zu einem anderen Workspace als dieser Wiki-Bereich',
    'The draft belongs to another workspace than this wiki space',
  ],
  // Uploads and push API
  ['Datei größer als 25 MB', 'File larger than 25 MB'],
  ['Leere Datei', 'Empty file'],
  ['Adresse nicht erreichbar: {0}', 'Address not reachable: {0}'],
  ['Adresse antwortet mit HTTP {0}', 'Address answers with HTTP {0}'],
  ['Download abgebrochen: {0}', 'Download stopped: {0}'],
  ['Feld "file" fehlt', 'Field "file" missing'],
  ['multipart/form-data mit Feld "file" erwartet', 'multipart/form-data with field "file" expected'],
  ['Unbekannter Dateityp', 'Unknown file type'],
  ['Unbekannter Quellentyp', 'Unknown source type'],
  ['externalId ungültig (1–1000 Zeichen)', 'externalId invalid (1–1000 characters)'],
  [
    'externalId taugt nicht als Wiki-Pfad: keine leeren Teile, keiner mit „.“ am Anfang, höchstens 500 Zeichen',
    'externalId is no valid wiki path: no empty parts, none starting with “.”, at most 500 characters',
  ],
  [
    'Für target=wiki fehlt space (ID oder Kürzel eines Wiki-Bereichs)',
    'target=wiki needs space (ID or slug of a wiki space)',
  ],
  [
    'Unter dieser externalId liegt schon ein Dokument in „{0}“; erst löschen',
    'There is already a document in “{0}” under this externalId; delete it first',
  ],
  [
    'Unter „medien“ nur Bilder, Audio und Video; andere Dateien nach „dokumente“',
    'Only images, audio and video under “medien”; other files go to “dokumente”',
  ],
  [
    'Ins Wiki nur Markdown oder Text (.md, .markdown, .txt)',
    'Only Markdown or text (.md, .markdown, .txt) into the wiki',
  ],
  [
    'Nur wer die Datei hochgeladen hat oder ein Admin des Workspace darf sie ersetzen oder löschen',
    'Only the person who uploaded the file or an admin of the workspace may replace or delete it',
  ],
  // Chat and drafts
  [
    'Bitte oben einen Workspace wählen: jeder Chat gehört zu einem Workspace.',
    'Please choose a workspace at the top: every chat belongs to a workspace.',
  ],
  [
    'Bitte oben einen Workspace wählen: jedes Dokument gehört zu einem Workspace.',
    'Please choose a workspace at the top: every document belongs to a workspace.',
  ],
  ['Das Modell „{0}“ ist im Chat nicht freigegeben', 'The model “{0}” is not released for the chat'],
  ['Analytics ist ausgeschaltet (Einstellungen)', 'Analytics is switched off (Settings)'],
  ['Antwort fehlgeschlagen', 'Answer failed'],
  ['Antwort fehlgeschlagen: {0}', 'Answer failed: {0}'],
  // Search
  [
    'Mindestens eine Gewichtung (Vektor oder BM25) muss größer als 0 sein',
    'At least one weight (vector or BM25) must be greater than 0',
  ],
  // Administration
  ['Einstellungen zu groß', 'Settings too large'],
  [
    'Die Person hat sich bereits angemeldet; eine Einladungs-E-Mail ist nicht nötig.',
    'The person has already signed in; an invitation email is not needed.',
  ],
  [
    'Ihr Konto hat keine bestätigte E-Mail-Adresse; ohne sie lässt sich der neue Workspace Ihnen nicht zuordnen.',
    'Your account has no verified email address; without one the new workspace cannot be assigned to you.',
  ],
  ['Der Workspace einer Wissensbasis lässt sich nicht ändern', 'The workspace of a knowledge base cannot be changed'],
  [
    'Die Standard-Wissensbasis eines Workspace lässt sich nicht löschen',
    'The default knowledge base of a workspace cannot be deleted',
  ],
  ['Quelle {0} gehört nicht zu diesem Workspace', 'Source {0} does not belong to this workspace'],
  [
    'Die Standard-Wissensbasis enthält jede Quelle ihres Workspace schon',
    'The default knowledge base already holds every source of its workspace',
  ],
  [
    'Wissensbasis {0} gehört zu keinem Workspace der Quelle',
    'Knowledge base {0} belongs to none of the source’s workspaces',
  ],
  ['Wiki-Bereich {0} gehört nicht zu diesem Workspace', 'Wiki space {0} does not belong to this workspace'],
  ['Unbekannte Workspaces: {0}', 'Unknown workspaces: {0}'],
  [
    'Quellen vom Typ {0} liegen schon im Plattformspeicher (keepCopy)',
    'Sources of type {0} are already in the platform storage (keepCopy)',
  ],
  ['Der Quelltyp „{0}“ ist in diesem Build nicht enthalten', 'The source type “{0}” is not part of this build'],
  [
    'Der Quelltyp „{0}“ ist abgeschaltet (Einstellungen, Super-Admin)',
    'The source type “{0}” is switched off (Settings, super admin)',
  ],
  ['Ungültige Konfiguration: {0}', 'Invalid configuration: {0}'],
  [
    'Höchstens {0} Dokumente je Website-Quelle; mehr legt nur ein Super-Admin fest',
    'At most {0} documents per website source; only a super admin sets more',
  ],
  ['Website-Quelle: {0}', 'Website source: {0}'],
  ['Website-Quellen laufen einmalig oder höchstens stündlich', 'Website sources run once or at most hourly'],
  [
    'Plattform-Zugangsdaten können nur Mandanten-Admins verwenden',
    'Only tenant admins can use the platform credentials',
  ],
  [
    'Neues Ziel: Zugangsdaten bitte neu eingeben, die gespeicherten gelten nur für das bisherige Ziel',
    'New target: please enter the credentials again, the stored ones only apply to the previous target',
  ],
  ['Bestätigung confirmReadableByAll fehlt', 'Confirmation confirmReadableByAll missing'],
  ['Eingebaute Quellen sind nicht änderbar (nur die Farbe)', 'Built-in sources cannot be changed (only the colour)'],
  ['Eingebaute Quellen werden beim Speichern indexiert', 'Built-in sources are indexed when saved'],
  ['Eingebaute Quellen werden mit dem Workspace gelöscht', 'Built-in sources are deleted with the workspace'],
  ['Kein Lauf aktiv', 'No run active'],
  ['id oder def fehlt', 'id or def missing'],
  // Background tasks of the administration
  ['Keine Quelle', 'No source'],
  ['connectorId fehlt', 'connectorId missing'],
  ['Neu-Verschlagwortung gilt immer für alle Dokumente', 'Re-tagging always applies to all documents'],
  ['Läufe über alle Quellen nur für Mandanten-Admins', 'Runs over all sources are for tenant admins only'],
  // Skills
  ['Skill nicht gefunden', 'Skill not found'],
  ['Der Name gehört zu einem Standard-Skill', 'The name belongs to a built-in skill'],
  ['Höchstens {0} eigene Skills', 'At most {0} custom skills'],
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type Entry = { exact: string; en: string } | { pattern: RegExp; slots: number[]; en: string };

/** Exact texts in a map, texts with placeholders as anchored patterns (longer ones first, so the more specific wins). */
const compiled = (() => {
  const exact = new Map<string, string>();
  const patterns: Extract<Entry, { pattern: RegExp }>[] = [];
  for (const [de, en] of [...ERROR_MESSAGES_EN].sort((a, b) => b[0].length - a[0].length)) {
    if (!/\{\d+\}/.test(de)) {
      exact.set(de, en);
      continue;
    }
    const slots: number[] = [];
    const source = de
      .split(/(\{\d+\})/)
      .map((part) => {
        const m = /^\{(\d+)\}$/.exec(part);
        if (!m) return escape(part);
        slots.push(Number(m[1]));
        return '([\\s\\S]+?)';
      })
      .join('');
    patterns.push({ pattern: new RegExp(`^${source}$`), slots, en });
  }
  return { exact, patterns };
})();

/** The English text of a German message, or null if the catalog has none. */
export function englishErrorMessage(message: string): string | null {
  const hit = compiled.exact.get(message);
  if (hit !== undefined) return hit;
  for (const { pattern, slots, en } of compiled.patterns) {
    const m = pattern.exec(message);
    if (!m) continue;
    const values = new Map(slots.map((slot, i) => [slot, m[i + 1] ?? '']));
    return en.replace(/\{(\d+)\}/g, (_, n: string) => values.get(Number(n)) ?? '');
  }
  return null;
}

/** An error message in the caller's language: German as written, English from the catalog, else unchanged. */
export function localizeError(message: string, locale: ApiLocale): string {
  if (locale === 'de') return message;
  return englishErrorMessage(message) ?? message;
}
