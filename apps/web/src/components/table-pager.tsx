import { useMemo, useState, useSyncExternalStore } from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { AppSelect } from '@/components/app-select';
import { Button } from '@/components/shadcn/button';
import { Pagination, PaginationContent, PaginationEllipsis, PaginationItem } from '@/components/shadcn/pagination';
import { fmtNumber } from '@/lib/format';
import { pageList } from '@/lib/page-list';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: {
    range: (from: string, to: string, total: string) => `${from}–${to} von ${total}`,
    perPage: 'Zeilen pro Seite',
    first: 'Erste Seite',
    prev: 'Vorherige Seite',
    next: 'Nächste Seite',
    last: 'Letzte Seite',
    page: (n: number) => `Seite ${n}`,
    nav: 'Seiten',
  },
  en: {
    range: (from: string, to: string, total: string) => `${from}–${to} of ${total}`,
    perPage: 'Rows per page',
    first: 'First page',
    prev: 'Previous page',
    next: 'Next page',
    last: 'Last page',
    page: (n: number) => `Page ${n}`,
    nav: 'Pages',
  },
});

/** Page sizes to choose from; the API lists allow up to 200 per request. */
export const PAGE_SIZES = [10, 25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 25;

// One page size for all tables, kept in the browser: who wants 100 rows wants them everywhere.
const KEY = 'kb-page-size';
const listeners = new Set<() => void>();
let current: number | null = null;
const read = (): number => {
  if (current !== null) return current;
  let n = DEFAULT_PAGE_SIZE;
  try {
    const v = Number(window.localStorage.getItem(KEY));
    if ((PAGE_SIZES as readonly number[]).includes(v)) n = v;
  } catch {
    // Storage blocked: keep the default.
  }
  current = n;
  return n;
};
const write = (n: number) => {
  current = n;
  try {
    window.localStorage.setItem(KEY, String(n));
  } catch {
    // Storage blocked: the size holds until the page reloads.
  }
  for (const fn of listeners) fn();
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** The chosen rows per page, shared by all tables and kept across visits. */
export function usePageSize(): [number, (n: number) => void] {
  return [useSyncExternalStore(subscribe, read, () => DEFAULT_PAGE_SIZE), write];
}

export interface PagerProps {
  /** Zero-based page. */
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
}

/**
 * Pages a list held in the browser. `resetKey` (search text, filters) sends the table back to the first page when it
 * changes; a page past the end (rows deleted) falls back to the last one.
 */
export function usePagination<T>(items: readonly T[] | undefined, resetKey?: string | number | null) {
  const [pageSize, setPageSize] = usePageSize();
  const [page, setPage] = useState(0);
  const [key, setKey] = useState(resetKey);
  if (key !== resetKey) {
    setKey(resetKey);
    setPage(0);
  }
  const list = items ?? [];
  const pageCount = Math.max(1, Math.ceil(list.length / pageSize));
  const p = Math.min(page, pageCount - 1);
  const pageItems = useMemo(() => (items ?? []).slice(p * pageSize, (p + 1) * pageSize), [items, p, pageSize]);
  const pager: PagerProps = {
    page: p,
    pageSize,
    total: list.length,
    onPageChange: setPage,
    onPageSizeChange: (n) => {
      setPageSize(n);
      setPage(0);
    },
  };
  return { pageItems, pager };
}

/**
 * The footer under a table: shown rows, rows per page and the page buttons. Hidden while all rows fit on the smallest
 * page, so short lists look as before.
 */
export function TablePager({ page, pageSize, total, onPageChange, onPageSizeChange }: PagerProps) {
  const t = useT(M);
  if (total <= PAGE_SIZES[0]) return null;
  const count = Math.max(1, Math.ceil(total / pageSize));
  const from = page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  const go = (n: number) => onPageChange(Math.max(0, Math.min(count - 1, n)));
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm">
      <div className="flex items-center gap-3 text-muted-foreground">
        <span>{t.range(fmtNumber(from), fmtNumber(to), fmtNumber(total))}</span>
        {onPageSizeChange ? (
          <span className="flex items-center gap-2">
            {t.perPage}
            <AppSelect
              value={String(pageSize)}
              onChange={(v) => onPageSizeChange(Number(v))}
              options={PAGE_SIZES.map((n) => ({ value: String(n), label: String(n) }))}
              aria-label={t.perPage}
            />
          </span>
        ) : null}
      </div>
      {count > 1 ? (
        <Pagination aria-label={t.nav} className="mx-0 w-auto">
          <PaginationContent>
            <PaginationItem>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={page === 0}
                onClick={() => go(0)}
                aria-label={t.first}
                title={t.first}
              >
                <ChevronsLeft />
              </Button>
            </PaginationItem>
            <PaginationItem>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={page === 0}
                onClick={() => go(page - 1)}
                aria-label={t.prev}
                title={t.prev}
              >
                <ChevronLeft />
              </Button>
            </PaginationItem>
            {pageList(page, count).map((n, i) =>
              n === null ? (
                <PaginationItem key={`gap-${i}`}>
                  <PaginationEllipsis className="size-8" />
                </PaginationItem>
              ) : (
                <PaginationItem key={n}>
                  <Button
                    variant={n === page ? 'outline' : 'ghost'}
                    size="icon-sm"
                    className="w-auto min-w-8 px-2"
                    aria-current={n === page ? 'page' : undefined}
                    aria-label={t.page(n + 1)}
                    onClick={() => go(n)}
                  >
                    {n + 1}
                  </Button>
                </PaginationItem>
              ),
            )}
            <PaginationItem>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={page >= count - 1}
                onClick={() => go(page + 1)}
                aria-label={t.next}
                title={t.next}
              >
                <ChevronRight />
              </Button>
            </PaginationItem>
            <PaginationItem>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={page >= count - 1}
                onClick={() => go(count - 1)}
                aria-label={t.last}
                title={t.last}
              >
                <ChevronsRight />
              </Button>
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      ) : null}
    </div>
  );
}
