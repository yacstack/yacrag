import type { ChunkStrategy } from '@yacrag/shared';
import { CHUNK_STRATEGIES } from '@yacrag/shared';
import { defineMessages, msg, useT } from '../../lib/i18n';

/** Explanation of one chunking strategy: readable name, what it does, when to choose it, which parameters count. */
interface StrategyText {
  label: string;
  what: string;
  when: string;
  params: string;
}

/**
 * Texts for the strategies of `packages/core/src/chunk.ts`. Keep them in step with the code there: defaults
 * 1500 characters, overlap 200, threshold 0.25, 60 seconds; tokens count as about 4 characters.
 */
const M = defineMessages({
  de: {
    strategies: {
      auto: {
        label: 'Automatisch',
        what: 'Wählt die Strategie nach Dateityp: Markdown, HTML, Word und PDF → Struktur (PDF ohne Überschriften → Seite), PowerPoint → Seite, Excel und CSV → Tabelle, MP3 und MP4 → Zeitfenster, Bilder → Ganzes Dokument, Text und alles andere → Sätze.',
        when: 'Für gemischte Quellen. Die richtige Wahl, wenn nichts dagegen spricht.',
        params: 'Größe und Überlappung gelten für die gewählte Strategie.',
      },
      structure: {
        label: 'Struktur',
        what: 'Folgt den Überschriften: Abschnitte werden bis zur Größe zusammengepackt, ohne Kapitel oder Seiten zu mischen. Zu lange Abschnitte werden an Satzgrenzen geteilt. Jeder Chunk beginnt mit seinem Überschriftenpfad („Kapitel › Abschnitt“). Ohne Überschriften wie „Feste Länge“.',
        when: 'Handbücher, Richtlinien, Wiki-Seiten, Word und PDF mit Gliederung.',
        params: 'Größe, Überlappung (nur beim Teilen langer Abschnitte).',
      },
      fixed: {
        label: 'Feste Länge',
        what: 'Schneidet Fenster fester Größe mit Überlappung, möglichst an einem Leerzeichen. Achtet nicht auf Inhalt oder Gliederung.',
        when: 'Unstrukturierter Fließtext, Logs, Exporte ohne Überschriften.',
        params: 'Größe, Überlappung.',
      },
      sentence: {
        label: 'Sätze',
        what: 'Packt ganze Sätze bis zur Größe; kein Satz wird mitten im Satz getrennt.',
        when: 'Fließtext ohne Überschriften, E-Mails, Notizen, TXT.',
        params: 'Größe, Überlappung.',
      },
      semantic: {
        label: 'Semantisch',
        what: 'Bettet jeden Satz ein und beginnt einen neuen Chunk, wenn das Thema wechselt (Abstand größer als die Schwelle) oder die Größe erreicht ist. Langsamer, weil jeder Satz eingebettet wird. Ohne Embeddings oder bei weniger als 3 Sätzen wie „Sätze“.',
        when: 'Lange Texte ohne Gliederung, die mehrere Themen mischen, z. B. Protokolle.',
        params: 'Größe, Schwelle (0–1, Standard 0,25; kleiner = mehr, kürzere Chunks).',
      },
      page: {
        label: 'Seite',
        what: 'Ein Chunk je Seite oder Folie, mit Seitenzahl für das Zitat. Seiten länger als die doppelte Größe werden geteilt.',
        when: 'Präsentationen, Formulare, gescannte PDFs, Dokumente ohne Überschriften.',
        params: 'Größe (nur zum Teilen sehr langer Seiten).',
      },
      table: {
        label: 'Tabelle',
        what: 'Packt Zeilen bis zur Größe und wiederholt die Kopfzeile in jedem Chunk, damit jede Zeile ihre Spaltennamen behält. Blätter werden nicht gemischt. Ohne Tabelle wie „Struktur“.',
        when: 'Excel, CSV, Preis- und Kontaktlisten.',
        params: 'Größe.',
      },
      time: {
        label: 'Zeitfenster',
        what: 'Fasst Transkript-Abschnitte zu Fenstern von N Sekunden zusammen, mit Zeitangabe für das Zitat. Ohne Zeitmarken wie „Sätze“.',
        when: 'Audio und Video (MP3, MP4), Besprechungsaufnahmen.',
        params: 'Sekunden (Standard 60), Größe.',
      },
      whole: {
        label: 'Ganzes Dokument',
        what: 'Das ganze Dokument als ein Chunk. Ist es länger als das Vierfache der Größe (mindestens 8000 Zeichen), wie „Feste Länge“.',
        when: 'Kurze Texte, die nur als Ganzes Sinn ergeben: FAQ-Einträge, Bildbeschreibungen, Steckbriefe.',
        params: 'Größe (nur für die Grenze).',
      },
      hierarchical: {
        label: 'Hierarchisch',
        what: 'Zwei Ebenen: große Eltern-Abschnitte (vierfache Größe, nach Struktur) und kleine Kind-Chunks der Größe. Gesucht wird über die kleinen Chunks, die Antwort bekommt den Eltern-Abschnitt als Kontext.',
        when: 'Lange Fachdokumente, bei denen genaue Treffer und viel Umfeld wichtig sind, z. B. Verträge und Normen.',
        params: 'Größe (Kind; Eltern = 4 × Größe), Überlappung.',
      },
    } satisfies Record<ChunkStrategy, StrategyText>,
    about: 'Was ist Chunking?',
    aboutText:
      'Beim Indexieren wird jedes Dokument in Abschnitte (Chunks) geteilt. Gesucht und zitiert wird je Chunk: Zu große Chunks verwässern die Treffer, zu kleine verlieren den Zusammenhang. Eine Änderung gilt für neu indexierte Dokumente; für den Bestand die Quelle vollständig synchronisieren.',
    allExplained: 'Alle Strategien erklärt',
    strategy: 'Strategie',
    whatCol: 'Was sie tut',
    whenCol: 'Geeignet für',
    paramsCol: 'Parameter',
    when: 'Geeignet für:',
    params: 'Parameter:',
    defaults: 'Standardwerte: Größe 1500 Zeichen, Überlappung 200, Einheit Zeichen (1 Token ≈ 4 Zeichen).',
    sizeHelp: 'Höchstlänge eines Chunks',
    overlapHelp: 'So viel vom Ende des vorigen Chunks wird wiederholt, damit Sätze an der Grenze nicht verloren gehen',
  },
  en: {
    strategies: {
      auto: {
        label: 'Automatic',
        what: 'Picks the strategy by file type: Markdown, HTML, Word and PDF → Structure (PDF without headings → Page), PowerPoint → Page, Excel and CSV → Table, MP3 and MP4 → Time windows, images → Whole document, text and everything else → Sentences.',
        when: 'Mixed sources. The right choice unless something speaks against it.',
        params: 'Size and overlap apply to the chosen strategy.',
      },
      structure: {
        label: 'Structure',
        what: 'Follows the headings: sections are packed up to the size without mixing chapters or pages. Overlong sections are split at sentence boundaries. Each chunk starts with its heading path ("Chapter › Section"). Without headings like "Fixed length".',
        when: 'Manuals, policies, wiki pages, Word and PDF with an outline.',
        params: 'Size, overlap (only when splitting long sections).',
      },
      fixed: {
        label: 'Fixed length',
        what: 'Cuts windows of a fixed size with overlap, at a space where possible. Ignores content and outline.',
        when: 'Unstructured running text, logs, exports without headings.',
        params: 'Size, overlap.',
      },
      sentence: {
        label: 'Sentences',
        what: 'Packs whole sentences up to the size; no sentence is cut in the middle.',
        when: 'Running text without headings, e-mails, notes, TXT.',
        params: 'Size, overlap.',
      },
      semantic: {
        label: 'Semantic',
        what: 'Embeds every sentence and starts a new chunk when the topic changes (distance above the threshold) or the size is reached. Slower, because every sentence is embedded. Without embeddings or with fewer than 3 sentences like "Sentences".',
        when: 'Long texts without an outline that mix several topics, e.g. minutes.',
        params: 'Size, threshold (0–1, default 0.25; lower = more, shorter chunks).',
      },
      page: {
        label: 'Page',
        what: 'One chunk per page or slide, with the page number for the citation. Pages longer than twice the size are split.',
        when: 'Presentations, forms, scanned PDFs, documents without headings.',
        params: 'Size (only to split very long pages).',
      },
      table: {
        label: 'Table',
        what: 'Packs rows up to the size and repeats the header row in every chunk, so each row keeps its column names. Sheets are not mixed. Without a table like "Structure".',
        when: 'Excel, CSV, price and contact lists.',
        params: 'Size.',
      },
      time: {
        label: 'Time windows',
        what: 'Groups transcript segments into windows of N seconds, with the time range for the citation. Without timestamps like "Sentences".',
        when: 'Audio and video (MP3, MP4), meeting recordings.',
        params: 'Seconds (default 60), size.',
      },
      whole: {
        label: 'Whole document',
        what: 'The whole document as one chunk. If it is longer than four times the size (at least 8000 characters), like "Fixed length".',
        when: 'Short texts that only make sense as a whole: FAQ entries, image descriptions, profiles.',
        params: 'Size (only for the limit).',
      },
      hierarchical: {
        label: 'Hierarchical',
        what: 'Two levels: large parent sections (four times the size, by structure) and small child chunks of the size. Search runs over the small chunks; the answer gets the parent section as context.',
        when: 'Long specialist documents where exact hits and a lot of context matter, e.g. contracts and standards.',
        params: 'Size (child; parent = 4 × size), overlap.',
      },
    } satisfies Record<ChunkStrategy, StrategyText>,
    about: 'What is chunking?',
    aboutText:
      'When indexing, every document is split into sections (chunks). Search and citations work per chunk: chunks that are too large dilute the hits, chunks that are too small lose the context. A change applies to newly indexed documents; for existing ones run a full sync of the source.',
    allExplained: 'All strategies explained',
    strategy: 'Strategy',
    whatCol: 'What it does',
    whenCol: 'Suited for',
    paramsCol: 'Parameters',
    when: 'Suited for:',
    params: 'Parameters:',
    defaults: 'Defaults: size 1500 characters, overlap 200, unit characters (1 token ≈ 4 characters).',
    sizeHelp: 'Maximum length of a chunk',
    overlapHelp: 'How much of the end of the previous chunk is repeated, so sentences at the boundary are not lost',
  },
});

/** Readable name of a strategy, e.g. „Struktur“ for `structure`; unknown values as they are. */
export function strategyLabel(s: string): string {
  return (msg(M).strategies as Record<string, StrategyText>)[s]?.label ?? s;
}

/** Hook variant of the texts, for the editor. */
export function useChunkingTexts() {
  return useT(M);
}

/** What the selected strategy does, when to use it and which parameters count. */
export function StrategyExplanation({ strategy }: { strategy: ChunkStrategy }) {
  const t = useT(M);
  const s = t.strategies[strategy];
  return (
    <div className="small" style={{ margin: '0 0 8px', lineHeight: 1.5 }}>
      <div>{s.what}</div>
      <div className="muted">
        <b>{t.when}</b> {s.when} <b>{t.params}</b> {s.params}
      </div>
    </div>
  );
}

/** Collapsible overview of all strategies, with a short note what chunking is. */
export function ChunkingOverview() {
  const t = useT(M);
  return (
    <details className="small" style={{ marginTop: 8 }}>
      <summary style={{ cursor: 'pointer' }}>{t.allExplained}</summary>
      <p style={{ margin: '8px 0' }}>
        <b>{t.about}</b> {t.aboutText}
      </p>
      <table className="t">
        <thead>
          <tr>
            <th>{t.strategy}</th>
            <th>{t.whatCol}</th>
            <th>{t.whenCol}</th>
            <th>{t.paramsCol}</th>
          </tr>
        </thead>
        <tbody>
          {CHUNK_STRATEGIES.map((key) => {
            const s = t.strategies[key];
            return (
              <tr key={key}>
                <td style={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>
                  <b>{s.label}</b>
                  <div className="muted">
                    <code>{key}</code>
                  </div>
                </td>
                <td style={{ verticalAlign: 'top' }}>{s.what}</td>
                <td style={{ verticalAlign: 'top' }}>{s.when}</td>
                <td style={{ verticalAlign: 'top' }}>{s.params}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted" style={{ marginTop: 6 }}>
        {t.defaults}
      </p>
    </details>
  );
}
