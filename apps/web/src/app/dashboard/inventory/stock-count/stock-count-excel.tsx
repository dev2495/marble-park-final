'use client';

import { useRef, useState } from 'react';
import { gql } from '@/lib/gql';
import { useApolloClient, useMutation } from '@apollo/client/react';
import { Download, FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { saveBase64File } from '@/components/inventory/count-sheet-builder';
import { fileToBase64 } from '@/lib/file-base64';

const TEMPLATE = gql`query StockCountWorkbook($locationId: String!, $search: String) { stockCountWorkbook(locationId: $locationId, search: $search) }`;
const PREVIEW = gql`mutation PreviewStockCountWorkbook($filename: String!, $contentBase64: String!, $locationId: String!) { previewStockCountWorkbook(filename: $filename, contentBase64: $contentBase64, locationId: $locationId) }`;

/** Print or share a count sheet for one godown, then upload what was counted to fill the count. */
export function StockCountExcel({ locationId, locationName, search, loadedLotIds, onApply }: { locationId: string; locationName: string; search: string; loadedLotIds: Set<string>; onApply: (counts: Record<string, string>) => void }) {
  const client = useApolloClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<any>(null);
  const [preview, { loading: previewing }] = useMutation(PREVIEW);
  const [notice, setNotice] = useState('');

  async function download() {
    setError('');
    setDownloading(true);
    try {
      const { data } = await client.query({ query: TEMPLATE, variables: { locationId, search: search || undefined }, fetchPolicy: 'network-only' });
      const file = data?.stockCountWorkbook;
      if (!file?.contentBase64) throw new Error('The sheet could not be created.');
      saveBase64File(file.filename, file.mimeType, file.contentBase64);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The sheet could not be downloaded.');
    } finally {
      setDownloading(false);
    }
  }

  async function upload(file?: File) {
    if (!file) return;
    setError('');
    setResult(null);
    try {
      const response = await preview({ variables: { filename: file.name, contentBase64: await fileToBase64(file), locationId } });
      setResult(response.data?.previewStockCountWorkbook || null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The file could not be read.');
    } finally {
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  function apply() {
    const counts: any[] = result?.counts || [];
    // Only batches loaded on this screen (up to 500) can be filled; say so rather than drop counts quietly.
    const offScreen = counts.filter((count) => !loadedLotIds.has(count.lotId));
    onApply(Object.fromEntries(counts.filter((count) => loadedLotIds.has(count.lotId)).map((count) => [count.lotId, String(count.counted)])));
    setNotice(offScreen.length ? `${offScreen.length} counted batches are not in the list (only 500 load at a time). Send this count, search by brand or code, then upload the same sheet again for the rest.` : '');
    setResult(null);
  }

  return (
    <section className="mp-panel overflow-hidden" aria-labelledby="count-excel-title">
      <div className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="max-w-2xl">
          <h2 id="count-excel-title" className="text-lg font-semibold text-[var(--ink)]">Count on paper or in Excel</h2>
          <p className="mt-1 text-sm leading-6 text-[var(--ink-3)]">Download the batches at {locationName || 'this godown'}{search ? ` matching “${search}”` : ''} with what the system says. Fill the Counted column and upload the sheet. You check the numbers above before you send them.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="h-11" onClick={download} disabled={downloading || !locationId}>{downloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}Download count sheet</Button>
          <Button type="button" variant="outline" className="h-11" onClick={() => inputRef.current?.click()} disabled={previewing || !locationId}>{previewing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}Upload counted sheet</Button>
          <input ref={inputRef} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" aria-label="Upload counted stock sheet" onChange={(event) => upload(event.target.files?.[0])} />
        </div>
      </div>
      {notice ? <p role="status" className="mx-5 mb-4 rounded-lg bg-[var(--warning-bg)] p-3 text-sm text-[var(--warning-fg)]">{notice}</p> : null}
      {error ? <p role="alert" className="mx-5 mb-4 rounded-lg bg-[var(--danger-bg)] p-3 text-sm text-[var(--danger-fg)]">{error}</p> : null}
      {result ? (
        <div className="mx-5 mb-5 rounded-md border border-[var(--line)] bg-[var(--bg-soft)] p-4" role="status">
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink)]"><FileSpreadsheet className="h-4 w-4" aria-hidden="true" />{result.matchedCount} batches counted</span>
            <span className={result.varianceCount ? 'text-[var(--warning-fg)]' : 'text-[var(--success-fg)]'}>{result.varianceCount} differ from the system</span>
            {result.errorCount ? <span className="text-[var(--danger-fg)]">{result.errorCount} rows need fixing</span> : null}
          </p>
          {result.errors?.length ? <ul className="mt-2 max-h-40 stack-1 overflow-y-auto text-sm text-[var(--danger-fg)]">{result.errors.map((item: any) => <li key={`${item.row}-${item.message}`}>Row {item.row}: {item.message}</li>)}</ul> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" onClick={apply} disabled={!result.matchedCount}>Use these {result.matchedCount} counts</Button>
            <Button type="button" variant="ghost" onClick={() => setResult(null)}>Discard</Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
