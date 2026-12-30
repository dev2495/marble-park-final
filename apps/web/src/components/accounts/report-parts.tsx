"use client";

import { useState } from "react";
import { useMutation } from "@apollo/client/react";
import { Download, FileText } from "lucide-react";
import { gql } from "@/lib/gql";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const EXPORT = gql`mutation ExportAccountReport($kind: String!, $filters: AccountFilterInput) { exportAccountReport(kind: $kind, filters: $filters) }`;

/** Without empty values, so the page, the Excel file and the PDF all ask for the same thing. */
export const filled = (filters: Record<string, string | undefined>) => Object.fromEntries(Object.entries(filters).filter(([, value]) => value)) as Record<string, string>;

/** One click each: the Excel file and the PDF of what the page shows. */
export function ReportFiles({ kind, filters, disabled, onError }: { kind: "sales-audit" | "commission"; filters: Record<string, string>; disabled?: boolean; onError: (message: string) => void }) {
  const [make] = useMutation(EXPORT);
  const [busy, setBusy] = useState(false);
  const query = new URLSearchParams(filters).toString();
  const excel = async () => {
    setBusy(true); onError("");
    try {
      const file = (await make({ variables: { kind, filters } })).data.exportAccountReport;
      const bytes = Uint8Array.from(atob(file.contentBase64), (char) => char.charCodeAt(0));
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([bytes], { type: file.mimeType }));
      link.download = file.filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (caught: any) { onError(`The Excel file was not made. ${caught?.message || "Try again."}`); } finally { setBusy(false); }
  };
  return (
    <>
      <Button variant="outline" className="h-11" loading={busy} disabled={disabled} onClick={() => void excel()}><Download className="mr-2 h-4 w-4" aria-hidden="true" />Excel</Button>
      <Button asChild variant="outline" className="h-11"><a href={`/api/pdf/account-report/${kind}${query ? `?${query}` : ""}`} target="_blank" rel="noreferrer"><FileText className="mr-2 h-4 w-4" aria-hidden="true" />PDF</a></Button>
    </>
  );
}

export type Column = { key: string; label: string; num?: boolean; render?: (row: any) => React.ReactNode };

/** A plain table of figures that scrolls sideways on a phone, with its totals in the last row. */
export function FigureTable({ label, columns, rows, totals, minWidth = "44rem", tight, rowKey, highlight }: { label: string; columns: Column[]; rows: any[]; totals?: Record<string, React.ReactNode>; minWidth?: string; /** Many columns: less room between them. */ tight?: boolean; rowKey: (row: any) => string; highlight?: (row: any) => boolean }) {
  const pad = tight ? "px-2.5 py-3 first:pl-4 last:pr-4" : "px-4 py-3";
  const cell = (column: Column) => cn("align-top", pad, column.num && "whitespace-nowrap text-right tabular-nums");
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-sm" style={{ minWidth }}>
        <thead className="text-left text-[13px] text-[var(--ink-3)]"><tr>{columns.map((column) => <th key={column.key} scope="col" className={cn("align-bottom font-semibold", pad, column.num && "!text-right")}>{column.label}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={rowKey(row)} className={cn("border-t border-[var(--line)] text-[var(--ink-2)]", highlight?.(row) && "bg-[var(--brand-50)]")}>{columns.map((column) => <td key={column.key} className={cell(column)}>{column.render ? column.render(row) : row[column.key]}</td>)}</tr>)}</tbody>
        {totals ? <tfoot><tr className="border-t-2 border-[var(--line-strong)] font-semibold text-[var(--ink)]">{columns.map((column) => <td key={column.key} className={cell(column)}>{totals[column.key]}</td>)}</tr></tfoot> : null}
      </table>
    </div>
  );
}
