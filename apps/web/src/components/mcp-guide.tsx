import { useState, type ReactNode } from 'react';
import { CopyButton } from '@/components/ui';
import { defineMessages, useT } from '@/lib/i18n';

type Client = 'claude' | 'chatgpt' | 'copilot' | 'openwebui';

const CLIENTS: { id: Client; label: string }[] = [
  { id: 'claude', label: 'Claude' },
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'copilot', label: 'Copilot' },
  { id: 'openwebui', label: 'Open WebUI' },
];

const M = defineMessages({
  de: {
    placeholder: '<Ihr-Schlüssel>',
    copyValue: (label: string) => `${label} kopieren`,
    copy: 'Kopieren',
    secretUrl: 'Die URL enthält Ihren Schlüssel: nicht weitergeben. Wird sie bekannt, den Schlüssel oben widerrufen.',
    createFirst: 'Erzeugen Sie oben einen Schlüssel; er erscheint dann direkt in den Anleitungen.',
    aiClient: 'KI-Client',
    url: 'URL',
    key: 'Schlüssel',
    serverName: 'wissen',
    claudeTitle: 'claude.ai und Claude Desktop',
    claudeStep1: 'Einstellungen → Konnektoren → „Benutzerdefinierten Konnektor hinzufügen“.',
    claudeStep2:
      'Name frei wählen, z. B. „Wissen“, und diese URL eintragen; die erweiterten Einstellungen leer lassen:',
    claudeStep3: '„Hinzufügen“. Im Chat den Konnektor über „+“ → Konnektoren einschalten.',
    claudeOrg:
      'In Team- und Enterprise-Organisationen legt ein Owner Konnektoren für alle an. Tragen Sie dort keinen persönlichen Schlüssel ein, sonst nutzen alle Mitglieder Ihre Rechte.',
    chatgptStep1: 'Einstellungen → Apps → Erweiterte Einstellungen → „Entwicklermodus“ einschalten.',
    chatgptStep2: 'Unter Apps „App erstellen“, Name frei wählen und diese URL eintragen:',
    chatgptStep3: 'Authentifizierung „Keine Authentifizierung“ wählen und erstellen.',
    chatgptStep4: 'Im Chat über „+“ → Entwicklermodus die App einschalten.',
    chatgptPlan:
      'Der Entwicklermodus steht je nach Plan nur eingeschränkt zur Verfügung; in Business-, Enterprise- und Edu-Workspaces muss ein Admin ihn freigeben.',
    copilotTitle: 'GitHub Copilot in VS Code',
    copilotStep1Before: 'Die Datei',
    copilotStep1After:
      '(nur dieses Projekt) oder über die Befehlspalette „MCP: Benutzerkonfiguration öffnen“ (alle Projekte) mit diesem Inhalt anlegen:',
    copilotKeyDescription: 'yacRag-MCP-Schlüssel',
    copilotStep2: 'Server starten; VS Code fragt einmal nach dem Schlüssel und speichert ihn sicher:',
    copilotStep3: 'Im Copilot-Chat in den Agent-Modus wechseln; die Tools erscheinen unter „Tools konfigurieren“.',
    owuiStep1: 'Admin-Einstellungen → Externe Tools (je nach Version „Integrationen“) → Verbindung hinzufügen.',
    owuiStep2: 'Typ „MCP (Streamable HTTP)“ und die Server-URL eintragen:',
    owuiStep3: 'Authentifizierung „Bearer“ und den Schlüssel eintragen:',
    owuiStep4: 'Speichern und das Tool im Chat über das Integrationen-Menü einschalten.',
    owuiShared:
      'Eine Verbindung in Open WebUI gilt für alle, die das Tool dort nutzen dürfen, und alle sehen dann, was Sie sehen. Für eine gemeinsame Installation lieber einen Service-Key mit passenden Workspaces beim Mandanten-Admin anfragen.',
  },
  en: {
    placeholder: '<your-key>',
    copyValue: (label: string) => `Copy ${label}`,
    copy: 'Copy',
    secretUrl: 'The URL contains your key: do not share it. If it leaks, revoke the key above.',
    createFirst: 'Create a key above; it then shows up directly in the guides.',
    aiClient: 'AI client',
    url: 'URL',
    key: 'Key',
    serverName: 'knowledge',
    claudeTitle: 'claude.ai and Claude Desktop',
    claudeStep1: 'Settings → Connectors → "Add custom connector".',
    claudeStep2: 'Pick any name, e.g. "Knowledge", and enter this URL; leave the advanced settings empty:',
    claudeStep3: '"Add". In the chat, turn on the connector via "+" → Connectors.',
    claudeOrg:
      'In Team and Enterprise organizations an owner sets up connectors for everyone. Do not enter a personal key there, or all members will use your rights.',
    chatgptStep1: 'Settings → Apps → Advanced settings → turn on "Developer mode".',
    chatgptStep2: 'Under Apps, "Create app", pick any name and enter this URL:',
    chatgptStep3: 'Choose authentication "No authentication" and create it.',
    chatgptStep4: 'In the chat, turn on the app via "+" → Developer mode.',
    chatgptPlan:
      'Depending on the plan, developer mode is only partly available; in Business, Enterprise and Edu workspaces an admin has to enable it.',
    copilotTitle: 'GitHub Copilot in VS Code',
    copilotStep1Before: 'Create the file',
    copilotStep1After:
      '(this project only) or, via the command palette, "MCP: Open User Configuration" (all projects) with this content:',
    copilotKeyDescription: 'yacRag MCP key',
    copilotStep2: 'Start the server; VS Code asks for the key once and stores it securely:',
    copilotStep3: 'In Copilot Chat, switch to agent mode; the tools show up under "Configure Tools".',
    owuiStep1: 'Admin Settings → External Tools ("Integrations" depending on the version) → add a connection.',
    owuiStep2: 'Enter type "MCP (Streamable HTTP)" and the server URL:',
    owuiStep3: 'Enter authentication "Bearer" and the key:',
    owuiStep4: 'Save and turn on the tool in the chat via the Integrations menu.',
    owuiShared:
      'A connection in Open WebUI applies to everyone allowed to use the tool there, and they all see what you see. For a shared setup, ask your tenant admin for a service key with the right workspaces instead.',
  },
});

/** A value to paste into the client, with a copy button. */
function Value({ label, value }: { label: string; value: string }) {
  const t = useT(M);
  return (
    <div className="mcp-value">
      <span className="small muted">{label}</span>
      <code className="mono">{value}</code>
      <CopyButton text={value} iconOnly label={t.copyValue(label)} />
    </div>
  );
}

function Code({ children }: { children: string }) {
  const t = useT(M);
  return (
    <div className="mcp-code">
      <pre className="mono">{children}</pre>
      <CopyButton text={children} iconOnly label={t.copy} />
    </div>
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="mcp-steps">{children}</ol>;
}

/**
 * How to connect the common AI clients to the MCP server (S09) with a personal key. Clients that can send headers get
 * the key as Bearer token; claude.ai and ChatGPT cannot, so they get it in the URL (`/mcp/<key>`).
 * `apiKey` is the key just created; until then the snippets show a placeholder.
 */
export function McpGuide({ endpoint, apiKey }: { endpoint: string; apiKey: string | null }) {
  const t = useT(M);
  const [client, setClient] = useState<Client>('claude');
  const key = apiKey ?? t.placeholder;
  const keyUrl = `${endpoint}/${key}`;
  const secretUrl = <div className="small muted">{t.secretUrl}</div>;

  return (
    <div className="mcp-guide">
      {apiKey ? null : <div className="small muted">{t.createFirst}</div>}
      <div className="seg" role="tablist" aria-label={t.aiClient}>
        {CLIENTS.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={client === c.id}
            className={client === c.id ? 'on' : ''}
            onClick={() => setClient(c.id)}
          >
            {c.label}
          </button>
        ))}
      </div>

      {client === 'claude' ? (
        <div role="tabpanel">
          <b>{t.claudeTitle}</b>
          <Steps>
            <li>{t.claudeStep1}</li>
            <li>
              {t.claudeStep2}
              <Value label={t.url} value={keyUrl} />
            </li>
            <li>{t.claudeStep3}</li>
          </Steps>
          {secretUrl}
          <div className="small muted">{t.claudeOrg}</div>
          <b style={{ display: 'block', marginTop: 10 }}>Claude Code</b>
          <Code>{`claude mcp add --transport http ${t.serverName} ${endpoint} --header "Authorization: Bearer ${key}"`}</Code>
        </div>
      ) : null}

      {client === 'chatgpt' ? (
        <div role="tabpanel">
          <Steps>
            <li>{t.chatgptStep1}</li>
            <li>
              {t.chatgptStep2}
              <Value label={t.url} value={keyUrl} />
            </li>
            <li>{t.chatgptStep3}</li>
            <li>{t.chatgptStep4}</li>
          </Steps>
          {secretUrl}
          <div className="small muted">{t.chatgptPlan}</div>
        </div>
      ) : null}

      {client === 'copilot' ? (
        <div role="tabpanel">
          <b>{t.copilotTitle}</b>
          <Steps>
            <li>
              {t.copilotStep1Before} <code>.vscode/mcp.json</code> {t.copilotStep1After}
              <Code>{`{
  "inputs": [
    { "type": "promptString", "id": "kb-key", "description": "${t.copilotKeyDescription}", "password": true }
  ],
  "servers": {
    "${t.serverName}": {
      "type": "http",
      "url": "${endpoint}",
      "headers": { "Authorization": "Bearer \${input:kb-key}" }
    }
  }
}`}</Code>
            </li>
            <li>
              {t.copilotStep2}
              <Value label={t.key} value={key} />
            </li>
            <li>{t.copilotStep3}</li>
          </Steps>
        </div>
      ) : null}

      {client === 'openwebui' ? (
        <div role="tabpanel">
          <Steps>
            <li>{t.owuiStep1}</li>
            <li>
              {t.owuiStep2}
              <Value label={t.url} value={endpoint} />
            </li>
            <li>
              {t.owuiStep3}
              <Value label={t.key} value={key} />
            </li>
            <li>{t.owuiStep4}</li>
          </Steps>
          <div className="small muted">{t.owuiShared}</div>
        </div>
      ) : null}
    </div>
  );
}
