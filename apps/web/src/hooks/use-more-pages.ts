'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type Page<T> = { items?: T[] | null; nextCursor?: string | null } | null | undefined;

/**
 * "Load more" for a cursor-paged list whose first page comes from a useQuery.
 *
 * Later pages are asked for with `fetchPage(cursor)`, each after the cursor of the page before it,
 * and kept here. Apollo's fetchMore on a JSON field kept reading the first page's cursor, so every
 * click after the first asked for page two again and the list stopped growing (Dec 2026).
 * A new first page (filters changed, or a refetch) starts the list over; an answer that comes back
 * for an older first page is dropped. Rows are de-duplicated by id. The next page also loads by
 * itself when the element given to `endRef` scrolls into view.
 */
export function useMorePages<T extends { id: string }>(firstPage: Page<T>, fetchPage: (cursor: string) => Promise<Page<T>>) {
  const latest = useRef<Page<T>>(null);
  latest.current = firstPage;
  const [more, setMore] = useState<{ base: Page<T>; items: T[]; nextCursor: string | null }>({ base: null, items: [], nextCursor: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const current = Boolean(firstPage) && more.base === firstPage;
  const nextCursor: string | null = current ? more.nextCursor : (firstPage?.nextCursor || null);
  const items = useMemo<T[]>(() => {
    const seen = new Set<string>();
    return [...(firstPage?.items || []), ...(current ? more.items : [])].filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)));
  }, [firstPage, current, more.items]);

  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const loadMore = useCallback(async () => {
    const base = latest.current;
    if (!base || !nextCursor || busy.current) return;
    busy.current = true; setLoadingMore(true); setError('');
    try {
      const page = await fetchRef.current(nextCursor);
      if (latest.current !== base) return;
      setMore((previous) => ({ base, items: [...(previous.base === base ? previous.items : []), ...((page?.items || []) as T[])], nextCursor: page?.nextCursor || null }));
    } catch (failure: any) {
      setError(String(failure?.message || 'More rows could not be loaded'));
    } finally {
      busy.current = false; setLoadingMore(false);
    }
  }, [nextCursor]);

  const [endNode, setEndNode] = useState<HTMLElement | null>(null);
  const endRef = useCallback((node: HTMLElement | null) => setEndNode(node), []);
  useEffect(() => {
    if (!endNode || !nextCursor || error || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) void loadMore(); }, { rootMargin: '600px 0px' });
    observer.observe(endNode);
    return () => observer.disconnect();
  }, [endNode, nextCursor, error, loadMore]);

  return { items, nextCursor, loadMore, loadingMore, error, clearError: () => setError(''), endRef };
}
