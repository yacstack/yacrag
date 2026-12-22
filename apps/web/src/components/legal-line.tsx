import { useQuery } from '@tanstack/react-query';
import { defineMessages, useT } from '@/lib/i18n';
import { authConfigQuery } from '@/lib/queries';

const M = defineMessages({
  de: { source: 'Quellcode' },
  en: { source: 'Source code' },
});

/**
 * Legal notice of the app: author attribution (LICENSING.md, additional terms) and the offer of the source code to
 * everyone who uses the instance (AGPL section 13). Both must stay visible, also in modified versions.
 */
export function LegalLine() {
  const t = useT(M);
  const url = useQuery(authConfigQuery).data?.sourceCodeUrl;
  return (
    <div className="legalline">
      Based on yacRag, © efec AG
      {url ? (
        <>
          {' · '}
          <a href={url} target="_blank" rel="noreferrer">
            {t.source}
          </a>
        </>
      ) : null}
    </div>
  );
}
