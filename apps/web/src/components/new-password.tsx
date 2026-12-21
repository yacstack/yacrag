import { PASSWORD_MAX, PASSWORD_MIN } from '@yacrag/shared';
import { TextField } from '@/components/auth-page';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: {
    password: 'Neues Passwort',
    repeat: 'Passwort wiederholen',
    hint: `Mindestens ${PASSWORD_MIN} Zeichen. Ein kurzer Satz ist gut zu merken.`,
    mismatch: 'Die Passwörter stimmen nicht überein.',
  },
  en: {
    password: 'New password',
    repeat: 'Repeat password',
    hint: `At least ${PASSWORD_MIN} characters. A short sentence is easy to remember.`,
    mismatch: 'The passwords do not match.',
  },
});

export interface NewPassword {
  password: string;
  repeat: string;
}

/** What is wrong with the two entries, or null. The API checks the other rules. */
export function useMismatch() {
  const t = useT(M);
  return (v: NewPassword) => (v.password === v.repeat ? null : t.mismatch);
}

/** New password, typed twice. */
export function NewPasswordFields({ value, onChange }: { value: NewPassword; onChange: (v: NewPassword) => void }) {
  const t = useT(M);
  const common = {
    type: 'password',
    autoComplete: 'new-password',
    minLength: PASSWORD_MIN,
    maxLength: PASSWORD_MAX,
    required: true,
  };
  return (
    <>
      <TextField
        {...common}
        label={t.password}
        hint={t.hint}
        value={value.password}
        onChange={(e) => onChange({ ...value, password: e.target.value })}
      />
      <TextField
        {...common}
        label={t.repeat}
        value={value.repeat}
        onChange={(e) => onChange({ ...value, repeat: e.target.value })}
      />
    </>
  );
}
