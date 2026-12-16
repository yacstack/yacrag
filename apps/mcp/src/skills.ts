import { SkillsExtension, memorySkillFiles } from '@modelcontextprotocol/server/ext/skills';
import { log } from '@yacrag/core';
import { tenantSkillFile } from '@yacrag/shared';
import { tenantSkills, type Runtime } from '@yacrag/services';

/**
 * Standard skills of the platform (FR-MCP-06, Skills extension SEP-2640). Kept in code, so they ship in the bundle
 * and the image without extra files. Tenant admins add their own (FR-MCP-07, `skillsFor`). A skill only explains how
 * to use the tools; it sees no data of its own.
 */
const FILES: Record<string, string> = {
  'wissensbasis-recherche/SKILL.md': `---
name: wissensbasis-recherche
description: In der Wissensbasis recherchieren – wann welches Tool, wie gute Suchanfragen aussehen und wie Antworten belegt werden.
---

# In der Wissensbasis recherchieren

Nutze diesen Skill, wenn eine Frage aus internem Wissen beantwortet werden soll: Dokumente, Wiki, Webseiten und
weitere Quellen, auf die die angemeldete Person Zugriff hat.

## Vorgehen

1. **Suchanfrage formulieren.** Der Server kennt das Gespräch nicht. Schreibe eine eigenständige Anfrage: Bezüge wie
   „davor“, „dort“ oder „und für X?“ auflösen, Namen, Organisationen und Jahre ausschreiben.
   Beispiel: statt „und wer davor?“ → „Geschäftsführung der Muster GmbH vor 2024“.
   Beispiel Kundensupport: Kunde fragt „Ich will von Pro auf Basic wechseln“, dann „und meine Daten?“ →
   „Produkt X Downgrade von Pro auf Basic: was passiert mit den Daten?“. Bei Fehlermeldungen den genauen
   Wortlaut oder Fehlercode suchen, z. B. „Produkt X Fehler E-1042 beim Login“.
2. **\`search\` aufrufen** (Standard 10 Treffer). Filter nur setzen, wenn die Frage sie nahelegt:
   \`filters.tags\`, \`filters.documentTypes\`, \`filters.languages\`, \`filters.from\`/\`to\` (Zeitraum),
   \`filters.sourceIds\` (Quelle; \`connectorId\` aus \`list_sources\`),
   \`filters.kbIds\` (Wissensbasis; IDs aus \`list_knowledge_bases\`).
3. **Schwache Treffer?** Mit Synonymen, Fachbegriffen oder der anderen Sprache erneut suchen. Schlagworte aus
   \`list_tags\` helfen beim Eingrenzen.
4. **Details lesen.** Reicht der Ausschnitt nicht, das Dokument mit \`get_document\` (Dokument-ID aus dem Treffer)
   ganz lesen.
5. **Große Fragen** über viele Dokumente: \`research\` nutzen. Unterstützt der Client Tasks, läuft das im Hintergrund.

## Antworten

- Nur sagen, was in den Treffern steht. Nichts ergänzen, was nicht belegt ist.
- Jede Aussage mit der Quelle belegen: [n] im Text, am Ende die Quellen als [n] [Titel](Link) mit dem Link aus dem Treffer.
- Findet die Suche nichts Passendes, das offen sagen und nennen, wonach gesucht wurde.
- Widersprechen sich Quellen, beide nennen und das Datum der Quelle angeben.

## Wiki

Wiki-Seiten liest \`wiki_get_page\`. Zum Ändern erst lesen, den ETag aufheben und mit \`wiki_save_page\` speichern.
Ist der ETag veraltet, neu lesen, zusammenführen, erneut speichern. Nie Inhalte überschreiben, die du nicht gelesen hast.
`,
  'schlagworte-nutzen/SKILL.md': `---
name: schlagworte-nutzen
description: Die Schlagworte der Wissensbasis nutzen, um Suchen einzugrenzen und Begriffe richtig zuzuordnen.
---

# Schlagworte nutzen

Die Wissensbasis verschlagwortet Dokumente beim Import: Schlagworte aus der Quelle und bis zu fünf Hauptthemen, die die
KI vergibt. Schlagworte sind oft genauer als freie Suchbegriffe.

## Vorgehen

1. \`list_tags\` liefert die Schlagworte mit der Anzahl der Dokumente, die die Person lesen darf.
2. Passt ein Schlagwort zur Frage, die Suche damit eingrenzen: \`search\` mit \`filters.tags: ["<Schlagwort>"]\`.
3. Mehrere Schlagworte in \`filters.tags\` wirken als Oder-Verknüpfung; für eine enge Suche ein Schlagwort wählen.
4. Liefert die Suche mit Schlagwort nichts, ohne Filter suchen: Nicht jedes Dokument ist verschlagwortet.

## Begriffe

- Verwende die Schreibweise aus \`list_tags\`, nicht eigene Varianten.
- Nutzt die Person einen anderen Begriff (Synonym, Abkürzung, andere Sprache), das passende Schlagwort nennen und
  damit suchen.
- Schlagworte nie erfinden. Fehlt ein passendes, das sagen.
`,
};

/** Names of the standard skills; must match `STANDARD_SKILL_NAMES` in shared (reserved for tenant skills). */
export const standardSkillNames = () => Object.keys(FILES).map((k) => k.split('/')[0]!);

const load = (files: Record<string, string>) =>
  SkillsExtension.load(memorySkillFiles(files), {
    strict: true,
    onWarning: (w) => log('warn', 'mcp.skill_warning', { path: w.path, message: w.message }),
  });

let standard: Promise<SkillsExtension> | null = null;

/** The standard skills alone, built once per process. */
export function standardSkills(): Promise<SkillsExtension> {
  standard ??= load(FILES);
  return standard;
}

/** Last catalog of standard + tenant skills, keyed by the tenant skills' content; rebuilt only when they change. */
let cached: { key: string; catalog: Promise<SkillsExtension> } | null = null;

/**
 * Standard skills plus the skills of the tenant (FR-MCP-07), for one request. Tenant skills are read from the app
 * database every time (one settings row), so a change in the admin UI reaches the next request on every instance.
 * A tenant skill the catalog refuses falls back to the standard skills, so a bad skill never takes the server down.
 */
export async function skillsFor(rt: Runtime): Promise<SkillsExtension> {
  const tenant = await tenantSkills(rt).catch((e: unknown) => {
    log('warn', 'mcp.tenant_skills_failed', { error: e as Error });
    return [];
  });
  if (!tenant.length) return standardSkills();
  const files: Record<string, string> = { ...FILES };
  for (const s of tenant) {
    // Standard names are reserved when saving; skip a clash anyway rather than replace a standard skill.
    if (`${s.name}/SKILL.md` in files) continue;
    files[`${s.name}/SKILL.md`] = tenantSkillFile(s);
  }
  // Every save sets `updatedAt`, so name + time identify the content without hashing it on every request.
  const key = tenant.map((s) => `${s.name}@${s.updatedAt}`).join('|');
  if (cached?.key !== key) {
    const catalog = load(files).catch((e: unknown) => {
      log('warn', 'mcp.tenant_skills_invalid', { error: e as Error });
      return standardSkills();
    });
    cached = { key, catalog };
  }
  return cached.catalog;
}
