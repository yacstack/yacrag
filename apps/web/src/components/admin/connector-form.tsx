import { CHUNK_STRATEGIES, type ChunkingConfig, type ChunkStrategy } from '@yacrag/shared';
import type { AdminWorkspace } from '@/lib/types';
import { AppSelect } from '@/components/app-select';
import {
  invalidFields,
  visibleFields,
  type CreatableType,
  type FieldDef,
  type FieldValues,
} from '@/lib/admin-connectors';
import { accessOf } from '@/lib/access';
import { defineMessages, useT } from '@/lib/i18n';
import { useMe } from '@/lib/queries';
import { ChunkingOverview, StrategyExplanation, useChunkingTexts } from './chunking-info';
import { Checkbox } from '@/components/shadcn/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/shadcn/radio-group';

const M = defineMessages({
  de: {
    nothingToSet: 'Für diesen Typ gibt es hier nichts einzustellen.',
    secret: ' · geheim, wird verschlüsselt gespeichert',
    keepUnchanged: 'unverändert lassen',
    active: 'aktiv',
    workspace: 'Workspace',
    noWorkspaces: 'Keine Workspaces, die Sie verwalten.',
    readableBefore: 'Alle ',
    members: (n: number) => `${n} Mitglieder`,
    readableAfter: (ws: string) =>
      ` des Workspaces „${ws}“ können sämtliche Inhalte dieser Quelle lesen – auch solche, die in der Quelle eingeschränkt sind.`,
    confirm: 'Ich bestätige, dass alle Mitglieder diese Inhalte lesen dürfen.',
    confirmedBefore: 'Bestätigt beim Speichern der Workspaces. Eine Änderung braucht eine neue Bestätigung.',
    defaultHint: 'Es gilt die Zuordnung der Instanz (Einstellungen → Standard-Chunking).',
    standard: 'Standard',
    size: 'Größe',
    overlap: 'Überlappung',
    unit: 'Einheit',
    chars: 'Zeichen',
    tokens: 'Tokens',
    seconds: 'Sekunden',
    threshold: 'Schwelle',
  },
  en: {
    nothingToSet: 'There is nothing to set here for this type.',
    secret: ' · secret, stored encrypted',
    keepUnchanged: 'leave unchanged',
    active: 'active',
    workspace: 'Workspace',
    noWorkspaces: 'No workspaces that you manage.',
    readableBefore: 'All ',
    members: (n: number) => `${n} members`,
    readableAfter: (ws: string) =>
      ` of the workspace “${ws}” can read all content of this source, including content that is restricted in the source.`,
    confirm: 'I confirm that all members may read this content.',
    confirmedBefore: 'Confirmed when the workspaces were saved. A change needs a new confirmation.',
    defaultHint: 'The instance mapping applies (Settings → Default chunking).',
    standard: 'Default',
    size: 'Size',
    overlap: 'Overlap',
    unit: 'Unit',
    chars: 'Characters',
    tokens: 'Tokens',
    seconds: 'Seconds',
    threshold: 'Threshold',
  },
});

/** Inputs for the type-specific config and secret fields of one wizard step. */
export function ConnectorFields({
  type,
  values,
  onChange,
  step,
  secretsOptional,
  hide,
  initial,
}: {
  type: CreatableType;
  values: FieldValues;
  onChange: (v: FieldValues) => void;
  step?: FieldDef['step'];
  /** In the edit view stored secrets stay unless a new value is typed. */
  secretsOptional?: boolean;
  /** Fields this person may not set (platform S3 keys for workspace admins). */
  hide?: readonly string[];
  /** Stored values (edit view): a stored number above the limit for non-super admins is not flagged. */
  initial?: FieldValues;
}) {
  const t = useT(M);
  const superadmin = accessOf(useMe()).superadmin;
  const fields = visibleFields(type, values, step).filter((f) => !hide?.includes(f.key));
  if (!fields.length) return <div className="small muted">{t.nothingToSet}</div>;
  const set = (key: string, v: string | boolean) => onChange({ ...values, [key]: v });
  return (
    <>
      {fields.map((f) => {
        const id = `f-${f.key}`;
        // This field's problem, without the label the list of open points puts in front.
        const problem = invalidFields(type, values, { superadmin, initial })
          .find((x) => x.startsWith(`${f.label}: `))
          ?.slice(f.label.length + 2);
        const hint = superadmin && f.hintSuper ? f.hintSuper : f.hint;
        if (f.kind === 'choice')
          return (
            <div className="field" key={f.key}>
              <div className="label">{f.label}</div>
              <RadioGroup
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                value={String(values[f.key] ?? '')}
                onValueChange={(v) => set(f.key, v)}
                aria-label={f.label}
              >
                {f.options?.map((o) => {
                  const on = values[f.key] === o.value;
                  return (
                    <label key={o.value} className={`opt ${on ? 'on' : ''}`} style={{ marginBottom: 0 }}>
                      <span className="row" style={{ gap: 8 }}>
                        <RadioGroupItem value={o.value} />
                        <b>{o.label}</b>
                        {on ? <span className="st info">{t.active}</span> : null}
                      </span>
                      {o.hint ? (
                        <div className="small muted" style={{ marginTop: 4 }}>
                          {o.hint}
                        </div>
                      ) : null}
                    </label>
                  );
                })}
              </RadioGroup>
              {hint ? <div className="small muted">{hint}</div> : null}
            </div>
          );
        const label = (
          <>
            {f.label}
            {f.required && !(secretsOptional && f.secret) ? ' *' : ''}
            {f.secret ? <span className="muted">{t.secret}</span> : null}
          </>
        );
        if (f.kind === 'bool')
          return (
            <div className="field" key={f.key}>
              <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', color: 'var(--ink)' }}>
                <Checkbox
                  checked={values[f.key] === true}
                  onCheckedChange={(checked) => set(f.key, checked === true)}
                />
                {f.label}
              </label>
              {f.hint ? <div className="small muted">{f.hint}</div> : null}
            </div>
          );
        return (
          <div className="field" key={f.key}>
            <label htmlFor={id}>{label}</label>
            {f.kind === 'select' ? (
              <AppSelect
                id={id}
                className="select"
                value={String(values[f.key] ?? '')}
                onChange={(v) => set(f.key, v)}
                options={f.options?.map((o) => ({ value: o.value, label: o.label }))}
              />
            ) : f.kind === 'list' ? (
              <textarea
                id={id}
                className="ta"
                rows={3}
                placeholder={f.placeholder}
                value={String(values[f.key] ?? '')}
                onChange={(e) => set(f.key, e.target.value)}
              />
            ) : (
              <input
                id={id}
                className="input"
                type={f.kind === 'password' ? 'password' : f.kind === 'number' ? 'number' : 'text'}
                min={f.min}
                max={f.max ?? (superadmin ? undefined : f.softMax)}
                aria-invalid={problem ? true : undefined}
                autoComplete={f.secret ? 'new-password' : 'off'}
                placeholder={secretsOptional && f.secret ? t.keepUnchanged : f.placeholder}
                value={String(values[f.key] ?? '')}
                onChange={(e) => set(f.key, e.target.value)}
              />
            )}
            {problem ? (
              <div className="small" style={{ marginTop: 3, color: 'var(--err)' }}>
                {problem}
              </div>
            ) : null}
            {hint ? (
              <div className="small muted" style={{ marginTop: 3 }}>
                {hint}
              </div>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

/** Workspace choice with the mandatory confirmation of FR-ADM-03. */
export function WorkspaceConfirm({
  workspaces,
  selected,
  onSelected,
  confirmed,
  onConfirmed,
  saved = false,
}: {
  workspaces: AdminWorkspace[];
  selected: string[];
  onSelected: (ids: string[]) => void;
  confirmed: boolean;
  onConfirmed: (v: boolean) => void;
  /** The selection is the stored one: it was confirmed when it was saved (the API refuses a change without it). */
  saved?: boolean;
}) {
  const t = useT(M);
  const chosen = workspaces.filter((w) => selected.includes(w.id));
  const toggle = (id: string) => {
    onSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    onConfirmed(false);
  };
  return (
    <>
      <div className="small muted">{t.workspace}</div>
      <div style={{ margin: '4px 0 8px' }}>
        {workspaces.map((w) => (
          <button
            key={w.id}
            type="button"
            className={`chip ${selected.includes(w.id) ? 'on' : ''}`}
            onClick={() => toggle(w.id)}
          >
            {w.name} <span className="muted">{w.members}</span>
          </button>
        ))}
        {!workspaces.length ? <span className="small muted">{t.noWorkspaces}</span> : null}
      </div>
      {chosen.map((w) => (
        <div className={`notice ${saved ? 'info' : 'warn'}`} key={w.id}>
          {t.readableBefore}
          <b>{t.members(w.members)}</b>
          {t.readableAfter(w.name)}
        </div>
      ))}
      {chosen.length && saved ? (
        <label className="small muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Checkbox checked disabled />
          {t.confirmedBefore}
        </label>
      ) : chosen.length ? (
        <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Checkbox checked={confirmed} onCheckedChange={(checked) => onConfirmed(checked === true)} />
          {t.confirm}
        </label>
      ) : null}
    </>
  );
}

/** Strategy chips and parameters (FR-ING-02/02c). `null` = instance default. */
export function ChunkingEditor({
  value,
  onChange,
  allowDefault = true,
  defaultHint,
}: {
  value: ChunkingConfig | null;
  onChange: (v: ChunkingConfig | null) => void;
  allowDefault?: boolean;
  defaultHint?: string;
}) {
  const t = useT(M);
  const ct = useChunkingTexts();
  const set = (patch: Partial<ChunkingConfig>) => onChange({ strategy: value?.strategy ?? 'auto', ...value, ...patch });
  const num = (s: string) => (s === '' ? undefined : Number(s));
  return (
    <div>
      <div className="row small" style={{ gap: 0, marginBottom: 8 }}>
        {allowDefault ? (
          <button type="button" className={`chip ${value === null ? 'on' : ''}`} onClick={() => onChange(null)}>
            {t.standard}
          </button>
        ) : null}
        {CHUNK_STRATEGIES.map((s) => (
          <button
            key={s}
            type="button"
            className={`chip ${value?.strategy === s ? 'on' : ''}`}
            title={`${s}: ${ct.strategies[s].what}`}
            onClick={() => set({ strategy: s as ChunkStrategy })}
          >
            {ct.strategies[s].label}
          </button>
        ))}
      </div>
      {value ? <StrategyExplanation strategy={value.strategy} /> : null}
      {value ? (
        <div className="row small">
          <span title={ct.sizeHelp}>{t.size}</span>
          <input
            className="input"
            style={{ width: 90 }}
            type="number"
            min={100}
            max={20000}
            placeholder="1500"
            value={value.size ?? ''}
            onChange={(e) => set({ size: num(e.target.value) })}
          />
          <span title={ct.overlapHelp}>{t.overlap}</span>
          <input
            className="input"
            style={{ width: 80 }}
            type="number"
            min={0}
            max={5000}
            placeholder="200"
            value={value.overlap ?? ''}
            onChange={(e) => set({ overlap: num(e.target.value) })}
          />
          <span>{t.unit}</span>
          <AppSelect
            className="select"
            value={value.unit ?? 'chars'}
            onChange={(v) => set({ unit: v as 'chars' | 'tokens' })}
            options={[
              { value: 'chars', label: t.chars },
              { value: 'tokens', label: t.tokens },
            ]}
          />
          {value.strategy === 'time' ? (
            <>
              <span>{t.seconds}</span>
              <input
                className="input"
                style={{ width: 80 }}
                type="number"
                min={5}
                max={3600}
                placeholder="60"
                value={value.seconds ?? ''}
                onChange={(e) => set({ seconds: num(e.target.value) })}
              />
            </>
          ) : null}
          {value.strategy === 'semantic' ? (
            <>
              <span>{t.threshold}</span>
              <input
                className="input"
                style={{ width: 80 }}
                type="number"
                min={0}
                max={1}
                step={0.05}
                placeholder="0.25"
                value={value.threshold ?? ''}
                onChange={(e) => set({ threshold: num(e.target.value) })}
              />
            </>
          ) : null}
        </div>
      ) : (
        <div className="small muted">{defaultHint ?? t.defaultHint}</div>
      )}
      <ChunkingOverview />
    </div>
  );
}

/** Drops empty optional numbers so the API's validation sees only real values. */
export function cleanChunking(c: ChunkingConfig | null): ChunkingConfig | undefined {
  if (!c) return undefined;
  const out: ChunkingConfig = { strategy: c.strategy };
  if (c.size !== undefined && Number.isFinite(c.size)) out.size = c.size;
  if (c.overlap !== undefined && Number.isFinite(c.overlap)) out.overlap = c.overlap;
  if (c.unit && (c.size !== undefined || c.overlap !== undefined)) out.unit = c.unit;
  if (c.seconds !== undefined && Number.isFinite(c.seconds)) out.seconds = c.seconds;
  if (c.threshold !== undefined && Number.isFinite(c.threshold)) out.threshold = c.threshold;
  return out;
}
