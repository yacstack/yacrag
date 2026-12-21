import type { ReactNode } from 'react';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/shadcn/select';

export interface SelectOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}
export interface SelectOptionGroup {
  label: ReactNode;
  options: SelectOption[];
}

/** Radix Select items cannot carry an empty value; "" (all, any, please choose) travels as this stand-in. */
const EMPTY = '__empty__';
const enc = (v: string) => (v === '' ? EMPTY : v);
const dec = (v: string) => (v === EMPTY ? '' : v);

/**
 * The app's drop-down on top of shadcn Select, a drop-in for a native `<select>`: plain string values, "" allowed,
 * optional groups (like `<optgroup>`). `onChange` receives the chosen value.
 */
export function AppSelect({
  value,
  onChange,
  options = [],
  groups = [],
  placeholder,
  onOpenChange,
  id,
  name,
  required,
  disabled,
  className,
  title,
  size = 'sm',
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options?: SelectOption[];
  groups?: SelectOptionGroup[];
  placeholder?: ReactNode;
  onOpenChange?: (open: boolean) => void;
  id?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  title?: string;
  size?: 'sm' | 'default';
  'aria-label'?: string;
}) {
  const all = [...options, ...groups.flatMap((g) => g.options)];
  // A required select on "" (please choose) stays empty, so the browser's form check still stops the submit;
  // the "" option's label then shows as placeholder.
  const emptyRequired = required && value === '';
  const known = !emptyRequired && all.some((o) => o.value === value);
  placeholder ??= emptyRequired ? all.find((o) => o.value === '')?.label : undefined;
  const item = (o: SelectOption) => (
    <SelectItem key={o.value} value={enc(o.value)} disabled={o.disabled}>
      {o.label}
    </SelectItem>
  );
  return (
    <Select
      // An unknown value (e.g. "" without an "" option) shows the placeholder instead of an empty trigger.
      value={known ? enc(value) : ''}
      onValueChange={(v) => onChange(dec(v))}
      onOpenChange={onOpenChange}
      name={name}
      required={required}
      disabled={disabled}
    >
      <SelectTrigger id={id} size={size} className={className} title={title} aria-label={ariaLabel}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map(item)}
        {groups.map((g, i) => (
          <SelectGroup key={i}>
            <SelectLabel>{g.label}</SelectLabel>
            {g.options.map(item)}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}
