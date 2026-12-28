'use client';

import { useEffect, useRef, useState } from 'react';

export type FilterValues = Record<string, string>;

/** Filters that differ from the page's defaults: what goes in the address and in a saved view. */
export function changedFilters(filters: FilterValues, defaults: FilterValues): FilterValues {
  const out: FilterValues = {};
  for (const [key, value] of Object.entries(filters)) {
    if (String(value ?? '') !== String(defaults[key] ?? '')) out[key] = String(value ?? '');
  }
  return out;
}

/** Defaults with a saved or linked set of filters laid over them (unknown keys are ignored). */
export function withDefaults(values: Record<string, unknown>, defaults: FilterValues): FilterValues {
  const out: FilterValues = { ...defaults };
  for (const key of Object.keys(defaults)) {
    if (values[key] !== undefined && values[key] !== null) out[key] = String(values[key]);
  }
  return out;
}

/**
 * Keeps a list's filters in the page address, so a refresh, the back button or a copied link opens
 * the same list. On first load, filters found in the address are applied (and `fromAddress` is true,
 * so a saved default view does not override a link). After that, every filter change is written to the
 * address without adding a history step. Keys not in `defaults` (for example ?view=) are left alone.
 */
export function useFilterUrl(filters: FilterValues, defaults: FilterValues, apply: (next: FilterValues) => void) {
  const [ready, setReady] = useState(false);
  const [fromAddress, setFromAddress] = useState(false);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const found: FilterValues = {};
    for (const key of Object.keys(defaultsRef.current)) {
      const value = params.get(key);
      if (value !== null) found[key] = value;
    }
    if (Object.keys(found).length) {
      setFromAddress(true);
      applyRef.current(withDefaults(found, defaultsRef.current));
    }
    setReady(true);
  }, []);

  const signature = JSON.stringify(changedFilters(filters, defaults));
  useEffect(() => {
    if (!ready) return;
    const url = new URL(window.location.href);
    for (const key of Object.keys(defaultsRef.current)) url.searchParams.delete(key);
    for (const [key, value] of Object.entries(JSON.parse(signature) as FilterValues)) url.searchParams.set(key, value);
    if (url.toString() !== window.location.href) window.history.replaceState(window.history.state, '', url.toString());
  }, [signature, ready]);

  return { ready, fromAddress };
}
