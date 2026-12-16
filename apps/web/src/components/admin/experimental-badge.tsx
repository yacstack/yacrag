import { experimentalText, isExperimental } from '@/lib/admin-connectors';

/** "Experimental" chip after a connector type; renders nothing for proven types. */
export function ExperimentalBadge({ type }: { type: string }) {
  if (!isExperimental(type)) return null;
  const x = experimentalText();
  return (
    <span className="chip" title={x.hint} style={{ marginLeft: 6 }}>
      {x.label}
    </span>
  );
}
