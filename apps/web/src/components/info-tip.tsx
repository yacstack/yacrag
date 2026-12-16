import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/shadcn/tooltip';

/** A small ⓘ that explains something on hover or keyboard focus; `label` is what screen readers announce. */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className="info-tip" aria-label={label}>
            <Info />
          </button>
        </TooltipTrigger>
        <TooltipContent className="info-tip-content">{children}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
