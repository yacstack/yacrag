import { useQuery } from '@tanstack/react-query';
import {
  KEEP_COPY_TYPES,
  WEB_DEFAULT_DEPTH,
  WEB_DEFAULT_MAX_PAGES,
  WEB_MAX_DEPTH,
  WEB_MAX_PAGES,
  isExperimentalSourceType,
  isSitemapUrl,
  type ChunkingConfig,
  type ConnectorInput,
} from '@yacrag/shared';
import { strategyLabel } from '../components/admin/chunking-info';
import { api } from './api';
import { defineMessages, msg } from './i18n';
import type { AdminWorkspace, ConnectorWithSync } from './types';

const M = defineMessages({
  de: {
    types: {
      sharepoint: {
        label: 'SharePoint/OneDrive',
        auth: 'App-Registrierung',
        hint: 'Bibliotheken einer Site über Microsoft Graph',
      },
      s3: {
        label: 'S3-Speicher',
        auth: 'Zugangsschlüssel',
        hint: 'Dateien aus einem Cloud-Speicher (Amazon S3, Hetzner, IONOS, MinIO …)',
        about:
          'S3 ist ein verbreiteter Standard für Cloud-Dateispeicher. Ein „Bucket“ ist dort so etwas wie ein Laufwerk, ein „Präfix“ ein Ordner darin. Die Plattform liest regelmäßig alle Dateien des Buckets (oder nur eines Ordners) und übernimmt Änderungen. ' +
          'Sie brauchen vom Anbieter oder Ihrer IT: den Namen des Buckets, einen Zugangsschlüssel (Access Key ID und Secret Access Key, ähnlich wie Benutzername und Passwort) und – außer bei Amazon – die Adresse des Speichers (Endpoint). ' +
          'Lesen reicht. Nur für Bilder legt die Plattform eine Textdatei mit der erkannten Schrift daneben (z. B. „foto.png.md“); dafür braucht der Schlüssel Schreibrecht.',
      },
      bookstack: { label: 'BookStack', auth: 'API-Token', hint: 'Bücher und Seiten eines BookStack-Wikis' },
      moodle: {
        label: 'Moodle',
        auth: 'Webservice-Token',
        hint: 'Dateien, Textseiten, Bücher und Foren aus Moodle-Kursen',
        about:
          'Die Plattform liest Kurse aus Moodle über dessen Webservices und übernimmt Änderungen regelmäßig: Dateien und Verzeichnisse, Textseiten, Bücher (je Kapitel), Textfelder und auf Wunsch Foren. Ausgeblendete Kurse, Abschnitte und Aktivitäten bleiben draußen. ' +
          'Die Moodle-Administration richtet dafür ein: Webservices und das Protokoll REST einschalten, ein eigenes Konto (z. B. „kb-sync“) mit Leserechten in den gewünschten Kursen, einen externen Dienst mit den nötigen Funktionen und „Dateien herunterladen“, und für dieses Konto einen Token. ' +
          'Alle Mitglieder der gewählten Workspaces können alles lesen, was dieses Konto sieht. Moodle-Einschreibungen werden nicht übernommen.',
      },
      webdav: {
        label: 'WebDAV / Nextcloud',
        auth: 'App-Passwort',
        hint: 'Dateien aus Nextcloud, ownCloud, Sciebo, ILIAS oder einem anderen WebDAV-Server',
        about:
          'Die Plattform liest Dateien aus einem Ordner auf einem WebDAV-Server und übernimmt Änderungen regelmäßig. WebDAV sprechen Nextcloud, ownCloud, Sciebo, ILIAS (wenn die ILIAS-Administration WebDAV eingeschaltet hat) und viele andere Dateiserver. ' +
          'Sie brauchen: die WebDAV-Adresse, ein eigenes Konto (z. B. „yacrag-sync“) mit Leserechten auf den gewünschten Ordnern und für dieses Konto ein App-Passwort. ' +
          'Alle Mitglieder der gewählten Workspaces können alles lesen, was dieses Konto im Startordner sieht. Freigaben und Rechte aus dem Server werden nicht übernommen.',
      },
      web: { label: 'Webseite', auth: '–', hint: 'Sitemap oder Crawl, beachtet robots.txt' },
      folder: {
        label: 'Ordner auf dem Server',
        auth: '–',
        hint: 'Ein Ordner, den der Server der Plattform selbst sieht, z. B. ein dort eingebundenes Netzlaufwerk',
        about:
          'Die Plattform liest Dateien aus einem Ordner auf ihrem eigenen Server und übernimmt Änderungen regelmäßig. Ordner auf Ihrem Rechner oder ein Netzlaufwerk wie „\\\\fileserver\\handbuch“ sieht der Server nicht von selbst: ' +
          'Die IT muss den Ordner erst auf dem Server einbinden und nennt Ihnen dann den Pfad, z. B. „/mnt/share/handbuch“. Deshalb richten nur Mandanten-Admins diese Quelle ein. ' +
          'Die Plattform liest nur und ändert nichts im Ordner. Für Ordner auf dem eigenen Rechner gibt es den Sync-Agent, für einzelne Dateien „Dokumente hochladen“.',
      },
      git: { label: 'Git', auth: 'Token', hint: 'Repository, das der Server klont' },
      agent: { label: 'Sync-Agent', auth: 'Service-Key', hint: 'Lokaler Ordner über den Sync-Agent' },
    },
    wiki: 'Wiki',
    api: 'Push-API',
    upload: 'Uploads',
    experimental: 'Experimentell',
    experimentalHint:
      'Experimentell: Der Connector funktioniert, ist aber noch wenig im Einsatz erprobt. Einstellungen und Verhalten können sich in späteren Versionen ändern.',
    include: 'Einschließen (Glob, eine Zeile je Muster)',
    includeHint: '**/ trifft keine Dateien direkt im Wurzelordner; dafür zusätzlich *.md angeben.',
    exclude: 'Ausschließen (Glob, eine Zeile je Muster)',
    excludePlaceholder: '**/Archiv/**',
    uriBase: 'Basis-URL für Quellenlinks (optional)',
    folderPath: 'Pfad auf dem Server',
    folderPathHint:
      'Den Pfad nennt Ihnen die IT, nachdem sie den Ordner auf dem Server eingebunden hat. Er beginnt mit „/“.',
    folderPathPlaceholder: '/mnt/share/handbuch',
    folderUriBasePlaceholder: 'https://files.example/handbuch',
    folderUriBaseHint:
      'Optional: Ist derselbe Ordner auch im Browser erreichbar, hier dessen Adresse eintragen. Dann öffnen Links in Suche und Chat die Datei; sonst zeigen sie nur den Pfad.',
    obsidianHint: 'Nur ankreuzen, wenn der Ordner ein Notizbuch der App Obsidian ist.',
    obsidian: 'Obsidian-Vault (.obsidian/ überspringen)',
    s3Platform: 'Plattform-Zugang verwenden',
    s3PlatformHint:
      'Für einen weiteren Bucket beim selben Anbieter wie die Plattform: Dann sind keine eigenen Schlüssel nötig, Adresse und Region kommen von der Plattform. Der Bucket der Plattform selbst ist als Quelle gesperrt.',
    s3BucketHint: 'Name des Speicherbereichs beim Anbieter, z. B. „firma-dokumente“.',
    s3EndpointHint:
      'Adresse des Speichers. Leer lassen bei Amazon S3; bei anderen Anbietern steht sie in deren Anleitung, z. B. https://fsn1.your-objectstorage.com.',
    s3RegionHint: 'Rechenzentrum des Anbieters, z. B. eu-central-1. Leer lassen, wenn der Anbieter keine nennt.',
    s3PathStyleHint: 'Nur ankreuzen, wenn der Anbieter es verlangt (meist bei MinIO oder SeaweedFS im eigenen Haus).',
    s3KeyHint:
      'Zugangsschlüssel vom Anbieter oder der IT, wie Benutzername (Access Key ID) und Passwort (Secret Access Key). Wird verschlüsselt gespeichert.',
    s3PrefixHint: 'Nur diesen Ordner im Bucket lesen. Leer = der ganze Bucket.',
    push: 'Änderungen sofort übernehmen (Graph-Benachrichtigungen)',
    pushHint:
      'SharePoint meldet Änderungen, der Sync startet sofort. Braucht eine öffentliche https-Adresse und in der App-Registrierung Files.ReadWrite.All; der Zeitplan bleibt als Rückfall.',
    gitUrl: 'Repository-URL',
    gitBranch: 'Branch (optional)',
    gitToken: 'Zugriffstoken (optional)',
    s3Endpoint: 'Endpoint (optional)',
    s3Region: 'Region (optional)',
    s3PathStyle: 'Path-Style-Adressierung (MinIO, SeaweedFS)',
    s3Prefix: 'Präfix (optional)',
    s3PrefixPlaceholder: 'belege/',
    s3UriBaseHint:
      'Optional: Sind die Dateien auch im Browser erreichbar, hier die Adresse davor eintragen. Dann öffnen Links in Suche und Chat die Datei.',
    bookstackUrl: 'BookStack-URL',
    tokenId: 'Token-ID',
    tokenSecret: 'Token-Secret',
    books: 'Nur diese Bücher (Slugs, eine Zeile je Buch; leer = alle)',
    moodleUrl: 'Moodle-Adresse',
    moodleUrlHint: 'Startseite der Moodle-Installation, z. B. https://moodle.example.de.',
    moodleToken: 'Webservice-Token',
    moodleTokenHint:
      'Token des Sync-Kontos für den externen Dienst (Website-Administration → Server → Webservices → Tokens verwalten). Wird verschlüsselt gespeichert.',
    moodleCourses: 'Nur diese Kurse (IDs, eine Zeile je Kurs)',
    moodleCoursesHint:
      'Die ID steht in der Kursadresse: …/course/view.php?id=42. Ohne Kurse und Kategorien: alle Kurse, in die das Sync-Konto eingeschrieben ist.',
    moodleCategories: 'Alle Kurse dieser Kategorien (IDs, eine Zeile je Kategorie)',
    moodleFiles: 'Dateien und Verzeichnisse',
    moodlePages: 'Textseiten, Bücher und Textfelder',
    moodleForums: 'Foren (eine Diskussion je Dokument, mit den Namen der Schreibenden)',
    webdavUrl: 'WebDAV-Adresse',
    webdavUrlHint:
      'Nextcloud, ownCloud, Sciebo: https://cloud.example.de/remote.php/dav/files/<Benutzer>/ (Nextcloud zeigt sie unter Dateien → Dateien-Einstellungen → WebDAV). ILIAS: https://ilias.example.de/webdav.php/<Mandant>/ref_<ID>/ (die ID steht in der Adresse des Ordners im Magazin). Nur https.',
    webdavUser: 'Benutzername',
    webdavPassword: 'App-Passwort',
    webdavPasswordHint:
      'Nextcloud und ownCloud: ein App-Passwort des Sync-Kontos (Einstellungen → Sicherheit → „Neues App-Passwort erstellen“), nicht das Anmeldepasswort; es lässt sich jederzeit widerrufen. ILIAS: das Passwort des Kontos. Wird verschlüsselt gespeichert.',
    webdavPath: 'Startordner (optional)',
    webdavPathHint:
      'Nur diesen Ordner unterhalb der WebDAV-Adresse lesen, z. B. „Abteilungen/Lehre“. Leer = alles, was das Konto unter der Adresse sieht.',
    webdavUriBaseHint:
      'Nur für andere Server als Nextcloud und ownCloud (die öffnen die Datei in ihrer eigenen Ansicht): Adresse, unter der die Dateien im Browser zu öffnen sind; der Pfad wird angehängt. Ohne Angabe verlinken Suche und Chat die WebDAV-Adresse.',
    startUrl: 'Startadresse',
    startUrlHint: 'Die erste Seite, von der aus der Crawler Links folgt, z. B. die Startseite der Website.',
    sitemapUrl: 'Adresse der sitemap.xml',
    sitemapUrlHint: 'Die Datei, in der die Website ihre Seiten aufzählt, z. B. https://www.example.de/sitemap.xml.',
    sitemapUrlInvalid: 'Bei „Sitemap“ muss die Adresse auf eine .xml-Datei zeigen, z. B. …/sitemap.xml.',
    mode: 'Modus',
    modeSitemap: 'Sitemap',
    modeSitemapHint: 'Liest die Seiten, die eine sitemap.xml-Datei aufzählt.',
    modeCrawl: 'Crawlen',
    modeCrawlHint: 'Folgt den Links ab der Startadresse bis zur gewählten Tiefe.',
    depth: 'Tiefe',
    depthHint: `Standard ${WEB_DEFAULT_DEPTH}, höchstens ${WEB_MAX_DEPTH}. 0 = nur die Startseite, 1 = dazu die dort verlinkten Seiten.`,
    maxPages: 'Höchstens Dokumente',
    maxPagesHint: `Standard ${WEB_DEFAULT_MAX_PAGES}, höchstens ${WEB_MAX_PAGES}. Mehr legt nur ein Super-Admin fest.`,
    maxPagesHintSuper: `Standard ${WEB_DEFAULT_MAX_PAGES}. Über ${WEB_MAX_PAGES} dürfen nur Super-Admins gehen, Sie sind einer.`,
    numberMin: 'zu klein',
    numberMax: 'zu groß',
    numberInvalid: 'keine ganze Zahl',
    tooManyPages: `höchstens ${WEB_MAX_PAGES} (mehr nur für Super-Admins)`,
    delayMs: 'Pause zwischen Abrufen (ms)',
    followOnly: 'Nur Links folgen, nicht indexieren (Pfade, eine Zeile je Muster; z. B. Übersichtsseiten)',
    tenantId: 'Tenant-ID',
    site: 'Site',
    auth: 'Anmeldung',
    authApplication: 'Application Permissions (App-Registrierung, Admin-Consent)',
    authDelegated: 'Delegated Permissions (ein Konto meldet sich an)',
    clientId: 'Client-ID',
    clientSecret: 'Client-Secret',
    refreshToken: 'Refresh-Token des Kontos',
    drives: 'Bibliotheken (eine Zeile je Name; leer = alle)',
    chunkingDefault: 'Standard der Instanz',
    tokens: 'Tokens',
    chars: 'Zeichen',
    overlap: (n: number) => `${n} Überlappung`,
    once: 'einmalig',
    daily: 'täglich',
    everyDays: (n: number) => `alle ${n} Tage`,
    hourly: 'stündlich',
    everyHours: (n: number) => `alle ${n} Stunden`,
    everyMinutes: (n: number) => `alle ${n} Minuten`,
  },
  en: {
    types: {
      sharepoint: {
        label: 'SharePoint/OneDrive',
        auth: 'App registration',
        hint: 'Libraries of a site via Microsoft Graph',
      },
      s3: {
        label: 'S3 storage',
        auth: 'Access key',
        hint: 'Files from a cloud storage (Amazon S3, Hetzner, IONOS, MinIO …)',
        about:
          'S3 is a common standard for cloud file storage. A “bucket” there is something like a drive, a “prefix” a folder in it. The platform regularly reads all files of the bucket (or of one folder only) and picks up changes. ' +
          'You need from the provider or your IT: the bucket name, an access key (access key ID and secret access key, similar to user name and password) and, except with Amazon, the address of the storage (endpoint). ' +
          'Read access is enough. Only for images the platform puts a text file with the recognised text next to them (e.g. “photo.png.md”); that needs write access for the key.',
      },
      bookstack: { label: 'BookStack', auth: 'API token', hint: 'Books and pages of a BookStack wiki' },
      moodle: {
        label: 'Moodle',
        auth: 'Web service token',
        hint: 'Files, pages, books and forums from Moodle courses',
        about:
          'The platform reads courses from Moodle through its web services and picks up changes regularly: files and folders, pages, books (per chapter), text fields and, if wanted, forums. Hidden courses, sections and activities stay out. ' +
          'The Moodle administration sets up: web services and the REST protocol switched on, an own account (e.g. “kb-sync”) that can read the wanted courses, an external service with the needed functions and “Download files”, and a token for this account. ' +
          'Every member of the chosen workspaces can read everything this account sees. Moodle enrolments are not taken over.',
      },
      webdav: {
        label: 'WebDAV / Nextcloud',
        auth: 'App password',
        hint: 'Files from Nextcloud, ownCloud, Sciebo, ILIAS or any other WebDAV server',
        about:
          'The platform reads files from a folder on a WebDAV server and picks up changes regularly. Nextcloud, ownCloud, Sciebo, ILIAS (once the ILIAS administration has switched WebDAV on) and many other file servers speak WebDAV. ' +
          'You need: the WebDAV address, an own account (e.g. “yacrag-sync”) that can read the wanted folders, and an app password for this account. ' +
          'Every member of the chosen workspaces can read everything this account sees in the start folder. Shares and permissions of the server are not taken over.',
      },
      web: { label: 'Website', auth: '–', hint: 'Sitemap or crawl, respects robots.txt' },
      folder: {
        label: 'Folder on the server',
        auth: '–',
        hint: 'A folder the platform’s own server can see, e.g. a network drive mounted there',
        about:
          'The platform reads files from a folder on its own server and picks up changes regularly. The server does not see folders on your computer or a network drive like “\\\\fileserver\\handbook” by itself: ' +
          'IT has to mount the folder on the server first and then tells you the path, e.g. “/mnt/share/handbook”. That is why only tenant admins set up this source. ' +
          'The platform only reads and changes nothing in the folder. For folders on your own computer use the sync agent, for single files “Upload documents”.',
      },
      git: { label: 'Git', auth: 'Token', hint: 'Repository that the server clones' },
      agent: { label: 'Sync agent', auth: 'Service key', hint: 'Local folder via the sync agent' },
    },
    wiki: 'Wiki',
    api: 'Push API',
    upload: 'Uploads',
    experimental: 'Experimental',
    experimentalHint:
      'Experimental: the connector works but has seen little production use so far. Settings and behaviour may change in later versions.',
    include: 'Include (glob, one pattern per line)',
    includeHint: '**/ does not match files directly in the root folder; add *.md for those as well.',
    exclude: 'Exclude (glob, one pattern per line)',
    excludePlaceholder: '**/Archive/**',
    uriBase: 'Base URL for source links (optional)',
    folderPath: 'Path on the server',
    folderPathHint: 'IT gives you the path after mounting the folder on the server. It starts with “/”.',
    folderPathPlaceholder: '/mnt/share/handbook',
    folderUriBasePlaceholder: 'https://files.example/handbook',
    folderUriBaseHint:
      'Optional: if the same folder can be opened in the browser, enter its address. Links in search and chat then open the file; otherwise they only show the path.',
    obsidianHint: 'Only tick this if the folder is a notebook of the Obsidian app.',
    obsidian: 'Obsidian vault (skip .obsidian/)',
    s3Platform: 'Use the platform access',
    s3PlatformHint:
      'For another bucket at the same provider as the platform: no own keys are needed then; address and region come from the platform. The platform’s own bucket is blocked as a source.',
    s3BucketHint: 'Name of the storage area at the provider, e.g. “company-documents”.',
    s3EndpointHint:
      'Address of the storage. Leave empty for Amazon S3; other providers name it in their guide, e.g. https://fsn1.your-objectstorage.com.',
    s3RegionHint: 'Data centre of the provider, e.g. eu-central-1. Leave empty if the provider names none.',
    s3PathStyleHint: 'Only tick this if the provider asks for it (mostly MinIO or SeaweedFS run in-house).',
    s3KeyHint:
      'Access key from the provider or IT, like a user name (access key ID) and password (secret access key). Stored encrypted.',
    s3PrefixHint: 'Read only this folder in the bucket. Empty = the whole bucket.',
    push: 'Apply changes at once (Graph notifications)',
    pushHint:
      'SharePoint reports changes and the sync starts at once. Needs a public https address and Files.ReadWrite.All in the app registration; the schedule stays as a fallback.',
    gitUrl: 'Repository URL',
    gitBranch: 'Branch (optional)',
    gitToken: 'Access token (optional)',
    s3Endpoint: 'Endpoint (optional)',
    s3Region: 'Region (optional)',
    s3PathStyle: 'Path-style addressing (MinIO, SeaweedFS)',
    s3Prefix: 'Prefix (optional)',
    s3PrefixPlaceholder: 'receipts/',
    s3UriBaseHint:
      'Optional: if the files can also be opened in the browser, enter the address in front of them. Links in search and chat then open the file.',
    bookstackUrl: 'BookStack URL',
    tokenId: 'Token ID',
    tokenSecret: 'Token secret',
    books: 'Only these books (slugs, one book per line; empty = all)',
    moodleUrl: 'Moodle address',
    moodleUrlHint: 'Start page of the Moodle site, e.g. https://moodle.example.org.',
    moodleToken: 'Web service token',
    moodleTokenHint:
      'Token of the sync account for the external service (Site administration → Server → Web services → Manage tokens). Stored encrypted.',
    moodleCourses: 'Only these courses (IDs, one course per line)',
    moodleCoursesHint:
      'The ID is in the course address: …/course/view.php?id=42. Without courses and categories: every course the sync account is enrolled in.',
    moodleCategories: 'All courses of these categories (IDs, one category per line)',
    moodleFiles: 'Files and folders',
    moodlePages: 'Pages, books and text fields',
    moodleForums: 'Forums (one discussion per document, with the names of the authors)',
    webdavUrl: 'WebDAV address',
    webdavUrlHint:
      'Nextcloud, ownCloud, Sciebo: https://cloud.example.org/remote.php/dav/files/<user>/ (Nextcloud shows it under Files → Files settings → WebDAV). ILIAS: https://ilias.example.org/webdav.php/<client>/ref_<ID>/ (the ID is in the address of the folder in the repository). https only.',
    webdavUser: 'User name',
    webdavPassword: 'App password',
    webdavPasswordHint:
      'Nextcloud and ownCloud: an app password of the sync account (Settings → Security → “Create new app password”), not the login password; it can be revoked at any time. ILIAS: the account’s password. Stored encrypted.',
    webdavPath: 'Start folder (optional)',
    webdavPathHint:
      'Read only this folder below the WebDAV address, e.g. “Departments/Teaching”. Empty = everything the account sees below the address.',
    webdavUriBaseHint:
      'Only for servers other than Nextcloud and ownCloud (those open the file in their own view): the address where the files open in the browser; the path is appended. Without it, search and chat link the WebDAV address.',
    startUrl: 'Start address',
    startUrlHint: 'The first page the crawler follows links from, e.g. the home page of the website.',
    sitemapUrl: 'Address of the sitemap.xml',
    sitemapUrlHint: 'The file in which the website lists its pages, e.g. https://www.example.com/sitemap.xml.',
    sitemapUrlInvalid: 'With “Sitemap” the address must point to an .xml file, e.g. …/sitemap.xml.',
    mode: 'Mode',
    modeSitemap: 'Sitemap',
    modeSitemapHint: 'Reads the pages a sitemap.xml file lists.',
    modeCrawl: 'Crawl',
    modeCrawlHint: 'Follows the links from the start address down to the chosen depth.',
    depth: 'Depth',
    depthHint: `Default ${WEB_DEFAULT_DEPTH}, at most ${WEB_MAX_DEPTH}. 0 = only the start page, 1 = plus the pages it links to.`,
    maxPages: 'Maximum documents',
    maxPagesHint: `Default ${WEB_DEFAULT_MAX_PAGES}, at most ${WEB_MAX_PAGES}. Only a super admin sets more.`,
    maxPagesHintSuper: `Default ${WEB_DEFAULT_MAX_PAGES}. Only super admins may go above ${WEB_MAX_PAGES}; you are one.`,
    numberMin: 'too small',
    numberMax: 'too large',
    numberInvalid: 'not a whole number',
    tooManyPages: `at most ${WEB_MAX_PAGES} (more only for super admins)`,
    delayMs: 'Pause between requests (ms)',
    followOnly: 'Only follow links, do not index (paths, one pattern per line; e.g. overview pages)',
    tenantId: 'Tenant ID',
    site: 'Site',
    auth: 'Sign-in',
    authApplication: 'Application permissions (app registration, admin consent)',
    authDelegated: 'Delegated permissions (an account signs in)',
    clientId: 'Client ID',
    clientSecret: 'Client secret',
    refreshToken: 'Refresh token of the account',
    drives: 'Libraries (one name per line; empty = all)',
    chunkingDefault: 'Instance default',
    tokens: 'tokens',
    chars: 'characters',
    overlap: (n: number) => `${n} overlap`,
    once: 'once',
    daily: 'daily',
    everyDays: (n: number) => `every ${n} days`,
    hourly: 'hourly',
    everyHours: (n: number) => `every ${n} hours`,
    everyMinutes: (n: number) => `every ${n} minutes`,
  },
});

type Text = Exclude<keyof (typeof M)['de'], 'types' | 'overlap' | 'everyDays' | 'everyHours' | 'everyMinutes'>;
/** Text in the current language, read when accessed (getters below), so labels follow a language switch. */
const tx = (k: Text): string => msg(M)[k];

/** Connector types an admin can create (wiki and api are built in). */
export type CreatableType = ConnectorInput['type'];

/** The source can keep copies of its originals in the platform's S3 (wiki, push API and agent already live there). */
export const canKeepCopy = (type: string) => (KEEP_COPY_TYPES as readonly string[]).includes(type);

/** Experimental types (list in @yacrag/shared): only super admins see them, marked with a chip. */
export const isExperimental = isExperimentalSourceType;
export const experimentalText = () => ({ label: tx('experimental'), hint: tx('experimentalHint') });

const CREATABLE: CreatableType[] = [
  'sharepoint',
  's3',
  'bookstack',
  'moodle',
  'webdav',
  'web',
  'folder',
  'git',
  'agent',
];

export const CONNECTOR_TYPES: { type: CreatableType; label: string; auth: string; hint: string; about?: string }[] =
  CREATABLE.map((type) => ({
    type,
    get label() {
      return msg(M).types[type].label;
    },
    get auth() {
      return msg(M).types[type].auth;
    },
    get hint() {
      return msg(M).types[type].hint;
    },
    /** A plain-language explanation for people without technical background; only where the type needs one. */
    get about() {
      const info = msg(M).types[type];
      return 'about' in info ? info.about : undefined;
    },
  }));

export const typeLabel = (t: string) =>
  CONNECTOR_TYPES.find((c) => c.type === t)?.label ?? (t === 'wiki' || t === 'api' || t === 'upload' ? tx(t) : t);

/** `choice`: the options side by side as cards, the active one marked. */
export type FieldKind = 'text' | 'list' | 'bool' | 'number' | 'select' | 'choice' | 'password';

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  /** `connection`: wizard step 2, `scope`: step 3. */
  step: 'connection' | 'scope';
  secret?: boolean;
  required?: boolean;
  options?: { value: string; label: string; hint?: string }[];
  placeholder?: string;
  hint?: string;
  /** Hint for super admins instead of `hint`. */
  hintSuper?: string;
  /** Numbers: bounds. `softMax` may be exceeded by super admins only. */
  min?: number;
  max?: number;
  softMax?: number;
  /** Further check of a filled-in value; returns the problem as text. */
  check?: (value: string, values: FieldValues) => string | null;
  /** Only shown when another field has this value. */
  when?: { key: string; value: string };
  /** Hidden when another field has this value. */
  unless?: { key: string; value: string | boolean };
}

const include: FieldDef = {
  key: 'include',
  get label() {
    return tx('include');
  },
  kind: 'list',
  step: 'scope',
  placeholder: '*.md\n**/*.md',
  get hint() {
    return tx('includeHint');
  },
};
const exclude: FieldDef = {
  key: 'exclude',
  get label() {
    return tx('exclude');
  },
  kind: 'list',
  step: 'scope',
  get placeholder() {
    return tx('excludePlaceholder');
  },
};

/** Config and secret fields per type, as the connectors in `packages/connectors` read them. */
export const CONNECTOR_FIELDS: Record<CreatableType, FieldDef[]> = {
  folder: [
    {
      key: 'path',
      get label() {
        return tx('folderPath');
      },
      kind: 'text',
      step: 'connection',
      required: true,
      get placeholder() {
        return tx('folderPathPlaceholder');
      },
      get hint() {
        return tx('folderPathHint');
      },
    },
    {
      key: 'uriBase',
      get label() {
        return tx('uriBase');
      },
      kind: 'text',
      step: 'connection',
      get placeholder() {
        return tx('folderUriBasePlaceholder');
      },
      get hint() {
        return tx('folderUriBaseHint');
      },
    },
    {
      key: 'obsidian',
      get label() {
        return tx('obsidian');
      },
      get hint() {
        return tx('obsidianHint');
      },
      kind: 'bool',
      step: 'connection',
    },
    include,
    exclude,
  ],
  git: [
    {
      key: 'url',
      get label() {
        return tx('gitUrl');
      },
      kind: 'text',
      step: 'connection',
      required: true,
      placeholder: 'https://git.example/team/vault.git',
    },
    {
      key: 'branch',
      get label() {
        return tx('gitBranch');
      },
      kind: 'text',
      step: 'connection',
      placeholder: 'main',
    },
    {
      key: 'webBase',
      get label() {
        return tx('uriBase');
      },
      kind: 'text',
      step: 'connection',
      placeholder: 'https://git.example/team/vault/blob/main',
    },
    {
      key: 'token',
      get label() {
        return tx('gitToken');
      },
      kind: 'password',
      step: 'connection',
      secret: true,
    },
    include,
    exclude,
  ],
  s3: [
    {
      key: 'bucket',
      label: 'Bucket',
      kind: 'text',
      step: 'connection',
      required: true,
      get hint() {
        return tx('s3BucketHint');
      },
    },
    {
      key: 'endpoint',
      get label() {
        return tx('s3Endpoint');
      },
      kind: 'text',
      step: 'connection',
      placeholder: 'https://s3.eu-central-1.amazonaws.com',
      get hint() {
        return tx('s3EndpointHint');
      },
    },
    {
      key: 'region',
      get label() {
        return tx('s3Region');
      },
      kind: 'text',
      step: 'connection',
      placeholder: 'eu-central-1',
      get hint() {
        return tx('s3RegionHint');
      },
    },
    {
      key: 'forcePathStyle',
      get label() {
        return tx('s3PathStyle');
      },
      get hint() {
        return tx('s3PathStyleHint');
      },
      kind: 'bool',
      step: 'connection',
    },
    {
      key: 'platformCredentials',
      get label() {
        return tx('s3Platform');
      },
      get hint() {
        return tx('s3PlatformHint');
      },
      kind: 'bool',
      step: 'connection',
    },
    {
      key: 'accessKeyId',
      label: 'Access Key ID',
      kind: 'text',
      step: 'connection',
      secret: true,
      required: true,
      unless: { key: 'platformCredentials', value: true },
    },
    {
      key: 'secretAccessKey',
      label: 'Secret Access Key',
      kind: 'password',
      step: 'connection',
      secret: true,
      required: true,
      get hint() {
        return tx('s3KeyHint');
      },
      unless: { key: 'platformCredentials', value: true },
    },
    {
      key: 'prefix',
      get label() {
        return tx('s3Prefix');
      },
      kind: 'text',
      step: 'scope',
      get placeholder() {
        return tx('s3PrefixPlaceholder');
      },
      get hint() {
        return tx('s3PrefixHint');
      },
    },
    {
      key: 'uriBase',
      get label() {
        return tx('uriBase');
      },
      kind: 'text',
      step: 'scope',
      get hint() {
        return tx('s3UriBaseHint');
      },
    },
    include,
    exclude,
  ],
  bookstack: [
    {
      key: 'baseUrl',
      get label() {
        return tx('bookstackUrl');
      },
      kind: 'text',
      step: 'connection',
      required: true,
      placeholder: 'https://wiki.example',
    },
    {
      key: 'tokenId',
      get label() {
        return tx('tokenId');
      },
      kind: 'text',
      step: 'connection',
      secret: true,
      required: true,
    },
    {
      key: 'tokenSecret',
      get label() {
        return tx('tokenSecret');
      },
      kind: 'password',
      step: 'connection',
      secret: true,
      required: true,
    },
    {
      key: 'books',
      get label() {
        return tx('books');
      },
      kind: 'list',
      step: 'scope',
    },
  ],
  moodle: [
    {
      key: 'baseUrl',
      get label() {
        return tx('moodleUrl');
      },
      kind: 'text',
      step: 'connection',
      required: true,
      placeholder: 'https://moodle.example.de',
      get hint() {
        return tx('moodleUrlHint');
      },
    },
    {
      key: 'token',
      get label() {
        return tx('moodleToken');
      },
      kind: 'password',
      step: 'connection',
      secret: true,
      required: true,
      get hint() {
        return tx('moodleTokenHint');
      },
    },
    {
      key: 'courses',
      get label() {
        return tx('moodleCourses');
      },
      kind: 'list',
      step: 'scope',
      placeholder: '42\n57',
      get hint() {
        return tx('moodleCoursesHint');
      },
    },
    {
      key: 'categories',
      get label() {
        return tx('moodleCategories');
      },
      kind: 'list',
      step: 'scope',
    },
    {
      key: 'files',
      get label() {
        return tx('moodleFiles');
      },
      kind: 'bool',
      step: 'scope',
    },
    {
      key: 'pages',
      get label() {
        return tx('moodlePages');
      },
      kind: 'bool',
      step: 'scope',
    },
    {
      key: 'forums',
      get label() {
        return tx('moodleForums');
      },
      kind: 'bool',
      step: 'scope',
    },
  ],
  webdav: [
    {
      key: 'baseUrl',
      get label() {
        return tx('webdavUrl');
      },
      kind: 'text',
      step: 'connection',
      required: true,
      placeholder: 'https://cloud.example.de/remote.php/dav/files/yacrag-sync/',
      get hint() {
        return tx('webdavUrlHint');
      },
    },
    {
      key: 'username',
      get label() {
        return tx('webdavUser');
      },
      kind: 'text',
      step: 'connection',
      secret: true,
      required: true,
      placeholder: 'yacrag-sync',
    },
    {
      key: 'password',
      get label() {
        return tx('webdavPassword');
      },
      kind: 'password',
      step: 'connection',
      secret: true,
      required: true,
      get hint() {
        return tx('webdavPasswordHint');
      },
    },
    {
      key: 'uriBase',
      get label() {
        return tx('uriBase');
      },
      kind: 'text',
      step: 'connection',
      get hint() {
        return tx('webdavUriBaseHint');
      },
    },
    {
      key: 'path',
      get label() {
        return tx('webdavPath');
      },
      kind: 'text',
      step: 'scope',
      placeholder: 'Abteilungen/Lehre',
      get hint() {
        return tx('webdavPathHint');
      },
    },
    include,
    exclude,
  ],
  web: [
    {
      key: 'mode',
      get label() {
        return tx('mode');
      },
      kind: 'choice',
      step: 'connection',
      options: [
        {
          value: 'crawl',
          get label() {
            return tx('modeCrawl');
          },
          get hint() {
            return tx('modeCrawlHint');
          },
        },
        {
          value: 'sitemap',
          get label() {
            return tx('modeSitemap');
          },
          get hint() {
            return tx('modeSitemapHint');
          },
        },
      ],
    },
    {
      key: 'startUrl',
      get label() {
        return tx('startUrl');
      },
      kind: 'text',
      step: 'connection',
      required: true,
      placeholder: 'https://www.example.de/',
      get hint() {
        return tx('startUrlHint');
      },
      unless: { key: 'mode', value: 'sitemap' },
    },
    {
      key: 'startUrl',
      get label() {
        return tx('sitemapUrl');
      },
      kind: 'text',
      step: 'connection',
      required: true,
      placeholder: 'https://www.example.de/sitemap.xml',
      get hint() {
        return tx('sitemapUrlHint');
      },
      when: { key: 'mode', value: 'sitemap' },
      check: (v) => (isSitemapUrl(v.trim()) ? null : tx('sitemapUrlInvalid')),
    },
    {
      key: 'depth',
      get label() {
        return tx('depth');
      },
      kind: 'number',
      step: 'scope',
      min: 0,
      max: WEB_MAX_DEPTH,
      placeholder: String(WEB_DEFAULT_DEPTH),
      get hint() {
        return tx('depthHint');
      },
      unless: { key: 'mode', value: 'sitemap' },
    },
    {
      key: 'maxPages',
      get label() {
        return tx('maxPages');
      },
      kind: 'number',
      step: 'scope',
      min: 1,
      softMax: WEB_MAX_PAGES,
      placeholder: String(WEB_DEFAULT_MAX_PAGES),
      get hint() {
        return tx('maxPagesHint');
      },
      get hintSuper() {
        return tx('maxPagesHintSuper');
      },
    },
    {
      key: 'delayMs',
      get label() {
        return tx('delayMs');
      },
      kind: 'number',
      step: 'scope',
      min: 0,
      max: 60_000,
    },
    include,
    exclude,
    {
      key: 'followOnly',
      get label() {
        return tx('followOnly');
      },
      kind: 'list',
      step: 'scope',
      unless: { key: 'mode', value: 'sitemap' },
    },
  ],
  sharepoint: [
    {
      key: 'tenantId',
      get label() {
        return tx('tenantId');
      },
      kind: 'text',
      step: 'connection',
      required: true,
    },
    {
      key: 'site',
      get label() {
        return tx('site');
      },
      kind: 'text',
      step: 'connection',
      required: true,
      placeholder: 'https://contoso.sharepoint.com/sites/vertrieb',
    },
    {
      key: 'auth',
      get label() {
        return tx('auth');
      },
      kind: 'select',
      step: 'connection',
      options: [
        {
          value: 'application',
          get label() {
            return tx('authApplication');
          },
        },
        {
          value: 'delegated',
          get label() {
            return tx('authDelegated');
          },
        },
      ],
    },
    {
      key: 'clientId',
      get label() {
        return tx('clientId');
      },
      kind: 'text',
      step: 'connection',
      secret: true,
      required: true,
    },
    {
      key: 'clientSecret',
      get label() {
        return tx('clientSecret');
      },
      kind: 'password',
      step: 'connection',
      secret: true,
      required: true,
    },
    {
      key: 'refreshToken',
      get label() {
        return tx('refreshToken');
      },
      kind: 'password',
      step: 'connection',
      secret: true,
      when: { key: 'auth', value: 'delegated' },
    },
    {
      key: 'drives',
      get label() {
        return tx('drives');
      },
      kind: 'list',
      step: 'scope',
    },
    {
      key: 'push',
      get label() {
        return tx('push');
      },
      get hint() {
        return tx('pushHint');
      },
      kind: 'bool',
      step: 'scope',
    },
  ],
  agent: [],
};

export type FieldValues = Record<string, string | boolean>;

/** Values a new source starts with. Website: crawl, depth 1, 10 documents. */
export function defaultValues(type: CreatableType): FieldValues {
  if (type === 'web')
    return { mode: 'crawl', depth: String(WEB_DEFAULT_DEPTH), maxPages: String(WEB_DEFAULT_MAX_PAGES) };
  if (type === 'sharepoint') return { auth: 'application' };
  if (type === 'moodle') return { files: true, pages: true, forums: true };
  return {};
}

/** Where a source reads from (start URL, repository, bucket, folder, site), for lists and overviews; null for built-ins. */
export function sourceAddress(type: string, config: Record<string, unknown>): string | null {
  const str = (k: string) => (typeof config[k] === 'string' && config[k] ? (config[k] as string) : null);
  switch (type) {
    case 'web':
      return str('startUrl');
    case 'git':
      return str('url');
    case 'bookstack':
    case 'moodle':
      return str('baseUrl');
    case 'webdav': {
      const base = str('baseUrl');
      const path = str('path');
      return base ? `${base.replace(/\/+$/, '')}${path ? `/${path}` : ''}` : null;
    }
    case 'folder':
      return str('path');
    case 'sharepoint':
      return str('site');
    case 's3': {
      const bucket = str('bucket');
      const prefix = str('prefix');
      return bucket ? `s3://${bucket}${prefix ? `/${prefix.replace(/^\/+/, '')}` : ''}` : null;
    }
    default:
      return null;
  }
}

/** Fields only tenant admins set: the platform's own S3 keys. */
export const TENANT_ONLY_FIELDS = ['platformCredentials'] as const;

export const visibleFields = (type: CreatableType, values: FieldValues, step?: FieldDef['step']) =>
  CONNECTOR_FIELDS[type].filter(
    (f) =>
      (!step || f.step === step) &&
      (!f.when || values[f.when.key] === f.when.value) &&
      (!f.unless || values[f.unless.key] !== f.unless.value),
  );

const listOf = (s: string) =>
  s
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Splits form values into `config` and `secrets` with the right types. */
export function buildConfig(
  type: CreatableType,
  values: FieldValues,
): { config: Record<string, unknown>; secrets: Record<string, string> } {
  const config: Record<string, unknown> = {};
  const secrets: Record<string, string> = {};
  for (const f of visibleFields(type, values)) {
    const v = values[f.key];
    if (v === undefined || v === '') continue;
    if (f.secret) {
      if (typeof v === 'string' && v.trim()) secrets[f.key] = v.trim();
      continue;
    }
    if (f.kind === 'bool') config[f.key] = v === true;
    else if (f.kind === 'number') {
      const n = Number(v);
      if (Number.isFinite(n)) config[f.key] = n;
    } else if (f.kind === 'list') {
      const xs = listOf(String(v));
      if (xs.length) config[f.key] = xs;
    } else config[f.key] = String(v).trim();
  }
  return { config, secrets };
}

/** Missing required fields, as labels. */
export function missingFields(
  type: CreatableType,
  values: FieldValues,
  step?: FieldDef['step'],
  skipSecrets = false,
): string[] {
  return visibleFields(type, values, step)
    .filter((f) => f.required && !(skipSecrets && f.secret) && (values[f.key] === undefined || values[f.key] === ''))
    .map((f) => f.label);
}

/**
 * Problems with filled-in values (number bounds, `check`), as „label: problem“. `initial`: the stored values; a stored
 * number above `softMax` (set by a super admin) may stay.
 */
export function invalidFields(
  type: CreatableType,
  values: FieldValues,
  opts: { step?: FieldDef['step']; superadmin?: boolean; initial?: FieldValues } = {},
): string[] {
  const out: string[] = [];
  for (const f of visibleFields(type, values, opts.step)) {
    const v = values[f.key];
    if (typeof v !== 'string' || v.trim() === '') continue;
    let problem: string | null = null;
    if (f.kind === 'number') {
      const n = Number(v);
      if (!Number.isInteger(n)) problem = tx('numberInvalid');
      else if (f.min !== undefined && n < f.min) problem = tx('numberMin');
      else if (f.max !== undefined && n > f.max) problem = tx('numberMax');
      else if (f.softMax !== undefined && n > f.softMax && !opts.superadmin && v !== opts.initial?.[f.key])
        problem = tx('tooManyPages');
    }
    problem ??= f.check?.(v, values) ?? null;
    if (problem) out.push(`${f.label}: ${problem}`);
  }
  return out;
}

/**
 * Turns a stored config back into form values (for display or editing). A website source keeps an empty depth or
 * document count empty: the connector then reads its old defaults, and saving must not cut the source down.
 */
export function valuesOf(type: CreatableType, config: Record<string, unknown>): FieldValues {
  const out: FieldValues = type === 'web' ? { mode: 'crawl' } : defaultValues(type);
  for (const f of CONNECTOR_FIELDS[type]) {
    const v = config[f.key];
    if (v === undefined || v === null) continue;
    if (f.kind === 'bool') out[f.key] = v === true;
    else if (Array.isArray(v)) out[f.key] = v.join('\n');
    else out[f.key] = String(v);
  }
  return out;
}

export function useAdminWorkspaces() {
  return useQuery({ queryKey: ['admin-workspaces'], queryFn: () => api<AdminWorkspace[]>('/api/admin/workspaces') });
}

export function chunkingLabel(c: ChunkingConfig | null | undefined): string {
  if (!c) return tx('chunkingDefault');
  const parts: string[] = [strategyLabel(c.strategy)];
  if (c.size) parts.push(`${c.size} ${c.unit === 'tokens' ? tx('tokens') : tx('chars')}`);
  if (c.overlap !== undefined) parts.push(msg(M).overlap(c.overlap));
  if (c.seconds) parts.push(`${c.seconds} s`);
  return parts.join(' · ');
}

export function scheduleLabel(minutes: number): string {
  const t = msg(M);
  if (minutes === 0) return t.once;
  if (minutes % 1440 === 0) return minutes === 1440 ? t.daily : t.everyDays(minutes / 1440);
  if (minutes % 60 === 0) return minutes === 60 ? t.hourly : t.everyHours(minutes / 60);
  return t.everyMinutes(minutes);
}

/**
 * Syncs asked for in this tab whose run has not started yet: source ID → time of the request and the start of the
 * run before it. A requested sync waits in the queue until the worker takes it, and its stored status stays the old
 * one (`ok`, `idle` …) until then; without this the pages would not poll and never notice the run.
 */
const requested = new Map<string, { at: number; startedAt: string | null }>();
/** How long a request counts as waiting at most (worker down or busy with other runs). */
const QUEUED_MS = 10 * 60_000;

type SyncView = { id: string; sync: { status: string; startedAt: string | null } };

/** Call after starting a sync (or creating a source that syncs at once), with the run start known before. */
export function markSyncRequested(id: string, startedAt: string | null = null) {
  requested.set(id, { at: Date.now(), startedAt });
}

/** The run asked for has not started yet: the source shows „queued“ and the pages keep polling. */
export function isSyncQueued(c: SyncView): boolean {
  const r = requested.get(c.id);
  if (!r) return false;
  if (c.sync.status === 'running' || c.sync.startedAt !== r.startedAt || Date.now() - r.at > QUEUED_MS) {
    requested.delete(c.id);
    return false;
  }
  return true;
}

/** The status to show: `paused`, `queued` from the request until the run starts, else the stored one. */
export const shownSyncStatus = (c: SyncView & { paused: boolean }) =>
  c.paused ? 'paused' : isSyncQueued(c) ? 'queued' : c.sync.status;

/** Poll while a run is active or waits to start, so status and progress update without a reload. */
export const syncPollMs = (list: SyncView[] | undefined, ms = 3_000): number | false =>
  list?.some((c) => c.sync.status === 'running' || isSyncQueued(c)) ? ms : false;

/** All sources the caller may manage; refreshes every 3 s while a run is active or waits to start. */
export function useConnectors() {
  return useQuery({
    queryKey: ['admin-connectors'],
    queryFn: () => api<ConnectorWithSync[]>('/api/admin/connectors'),
    refetchInterval: (q) => syncPollMs(q.state.data),
  });
}
