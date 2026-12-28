'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { Bookmark, Check, ChevronDown, RotateCcw, Star, Trash2, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { describeApolloError } from '@/lib/apollo-errors';
import { changedFilters, withDefaults, type FilterValues } from '@/hooks/use-filter-url';
import { ask } from '@/components/ui/ask';

const LIST_VIEWS = gql`query ListViews($page: String!) { listViews(page: $page) }`;
const SAVE_VIEW = gql`mutation SaveListView($input: JSON!) { saveListView(input: $input) }`;
const DELETE_VIEW = gql`mutation DeleteListView($id: ID!) { deleteListView(id: $id) }`;
const ME = gql`query SavedViewsMe { me { id role } }`;

type SavedView = { id: string; name: string; filters: Record<string, unknown>; isDefault: boolean; shared: boolean; mine: boolean };

/**
 * "Views" menu for a work list: save the current filters under a name, open a saved view, make one
 * the default (opened when the page opens without filters in its address), delete it, and for an
 * owner or admin share it with everyone. Views live on the server per user (list-views.resolver.ts).
 */
export function SavedViews({ page, filters, defaults, onApply, applyDefault }: {
  page: 'orders' | 'dispatch' | 'inventory' | 'quotes' | 'procurement' | 'customers' | 'leads' | 'payments';
  filters: FilterValues;
  defaults: FilterValues;
  onApply: (next: FilterValues) => void;
  /** True once the page knows it was not opened from a link with filters: then the default view opens. */
  applyDefault: boolean;
}) {
  const { data, refetch } = useQuery(LIST_VIEWS, { variables: { page }, fetchPolicy: 'cache-and-network', errorPolicy: 'all' });
  const { data: meData } = useQuery(ME);
  const canShare = ['admin', 'owner'].includes(String(meData?.me?.role || ''));
  const [saveView, saveState] = useMutation(SAVE_VIEW);
  const [deleteView] = useMutation(DELETE_VIEW);
  const views: SavedView[] = useMemo(() => (Array.isArray(data?.listViews) ? data.listViews : []), [data]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState('');
  const [makeDefault, setMakeDefault] = useState(false);
  const [share, setShare] = useState(false);
  const [message, setMessage] = useState('');

  const current = JSON.stringify(changedFilters(filters, defaults));
  const active = views.find((view) => JSON.stringify(changedFilters(withDefaults(view.filters, defaults), defaults)) === current) || null;
  const filtered = current !== '{}';

  // The default view opens once, when the page has no filters from its address.
  const appliedDefault = useRef(false);
  useEffect(() => {
    if (appliedDefault.current || !applyDefault || !data) return;
    appliedDefault.current = true;
    const preferred = views.find((view) => view.isDefault);
    if (preferred && current === '{}') onApply(withDefaults(preferred.filters, defaults));
  }, [applyDefault, data, views, current, defaults, onApply]);

  const openSave = () => {
    setName(active?.mine ? active.name : '');
    setMakeDefault(Boolean(active?.isDefault));
    setShare(Boolean(active?.shared));
    setMessage('');
    setDialogOpen(true);
  };
  const submit = async () => {
    setMessage('');
    try {
      await saveView({ variables: { input: { page, name, filters: changedFilters(filters, defaults), isDefault: makeDefault, shared: canShare && share } } });
      await refetch();
      setDialogOpen(false);
    } catch (failure) {
      setMessage(describeApolloError(failure, 'SaveListView').message);
    }
  };
  const remove = async (view: SavedView) => {
    if (!(await ask({ title: `Delete the view "${view.name}"?`, confirmLabel: 'Delete', tone: 'danger' }))) return;
    await deleteView({ variables: { id: view.id } }).catch(() => undefined);
    await refetch();
  };
  const setAsDefault = async (view: SavedView) => {
    await saveView({ variables: { input: { id: view.id, page, name: view.name, filters: view.filters, isDefault: !view.isDefault, shared: view.shared } } }).catch(() => undefined);
    await refetch();
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="inline-flex h-11 min-w-0 max-w-full items-center justify-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-xs font-black uppercase" aria-label={active ? `Saved views, showing ${active.name}` : 'Saved views'}>
            <Bookmark className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{active ? active.name : 'Views'}</span>
            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel>Saved views</DropdownMenuLabel>
          {views.length ? views.map((view) => (
            <DropdownMenuItem key={view.id} onSelect={() => onApply(withDefaults(view.filters, defaults))} className="flex items-center gap-2">
              <span className="w-4 shrink-0">{active?.id === view.id ? <Check className="h-4 w-4" aria-label="Showing" /> : null}</span>
              <span className="min-w-0 flex-1 truncate">{view.name}</span>
              {view.shared ? <Users className="h-3.5 w-3.5 shrink-0 text-[var(--ink-5)]" aria-label="Shared with everyone" /> : null}
              {view.mine ? (
                <>
                  <button type="button" title={view.isDefault ? 'Default view (opens with the page). Click to stop.' : 'Open this view by default'} aria-label={view.isDefault ? `Stop opening ${view.name} by default` : `Open ${view.name} by default`} onClick={(event) => { event.preventDefault(); event.stopPropagation(); void setAsDefault(view); }} className="rounded p-1 hover:bg-[var(--muted)]">
                    <Star className={`h-3.5 w-3.5 ${view.isDefault ? 'fill-amber-400 text-amber-500' : 'text-[var(--ink-5)]'}`} />
                  </button>
                  <button type="button" title="Delete view" aria-label={`Delete ${view.name}`} onClick={(event) => { event.preventDefault(); event.stopPropagation(); void remove(view); }} className="rounded p-1 hover:bg-[var(--muted)]">
                    <Trash2 className="h-3.5 w-3.5 text-[var(--danger-fg)]" />
                  </button>
                </>
              ) : null}
            </DropdownMenuItem>
          )) : <p className="px-2 py-1.5 text-xs font-semibold text-[var(--ink-4)]">No saved views yet. Set the filters you use, then save them here.</p>}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={openSave} disabled={!filtered}>
            <Bookmark className="mr-2 h-4 w-4" />{active?.mine ? 'Update or save as new view…' : 'Save these filters as a view…'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onApply({ ...defaults })} disabled={!filtered}>
            <RotateCcw className="mr-2 h-4 w-4" />Clear all filters
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save view</DialogTitle>
            <DialogDescription>Saves the filters, search and sort on screen now. Open it again from Views on any device.</DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="stack-3">
            <label className="block text-sm font-bold text-[var(--ink-2)]">
              Name
              <input data-autofocus value={name} maxLength={60} onChange={(event) => setName(event.target.value)} placeholder="For example: My cash orders this week" className="mt-1 h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-semibold outline-hidden focus:border-[var(--brand-500)] focus:ring-4 focus:ring-[var(--ring)]" />
            </label>
            <label className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-2)]">
              <input type="checkbox" checked={makeDefault} onChange={(event) => setMakeDefault(event.target.checked)} className="h-4 w-4" />
              Open this view when I open the page
            </label>
            {canShare ? (
              <label className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-2)]">
                <input type="checkbox" checked={share} onChange={(event) => setShare(event.target.checked)} className="h-4 w-4" />
                Share with everyone (they see it under Views)
              </label>
            ) : null}
            {message ? <p role="alert" className="text-sm font-semibold text-[var(--danger-fg)]">{message}</p> : null}
            {active?.mine && name.trim() !== active.name ? <p className="text-xs font-semibold text-[var(--ink-4)]">A new name saves a new view; "{active.name}" stays as it is.</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button type="submit" loading={saveState.loading} disabled={!name.trim() || saveState.loading}>Save view</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
