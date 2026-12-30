"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BarChart3 } from "lucide-react";
import { gql } from "@/lib/gql";
import { useQuery } from "@/hooks/use-query";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { FigureTable, ReportFiles, filled } from "@/components/accounts/report-parts";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { QueryErrorBanner } from "@/components/query-state";
import { exactRupees, indiaToday } from "@/lib/payment-reminder";
import { Tag, plural } from "../dispatch/desk-parts";
import { PANEL, Problem } from "../transport/parts";

const REPORT = gql`query MonthlySalesAudit($filters: AccountFilterInput) { monthlySalesAudit(filters: $filters) }`;
const STATUS: Record<string, string> = { open: "Confirmed", counter: "Counter sale", dispatched: "On the way", delivered: "Delivered", closed: "Closed", returned: "Goods returned" };
const date = (value: string) => new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/** Basic sales of each salesperson for a month. For management: it says nothing about commission. */
export default function SalesAuditPage() {
  useDocumentTitle("Sales audit");
  const [month, setMonth] = useState("");
  const [range, setRange] = useState(false);
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [problem, setProblem] = useState("");
  // The month of today is known in the browser, in India time.
  useEffect(() => { setMonth(indiaToday().slice(0, 7)); }, []);
  const filters = filled(range ? { from, to, ownerId } : { month, ownerId });
  const ready = range ? Boolean(from || to) : Boolean(month);
  const { data, previousData, loading, error, refetch } = useQuery(REPORT, { variables: { filters }, skip: !ready, fetchPolicy: "cache-and-network" });
  const report = (data || (loading ? previousData : undefined))?.monthlySalesAudit;
  if (error && isAccessRefused(error)) return <NoAccessState area="the sales audit" pageTitle="Sales audit" />;
  const hasOther = Boolean(report?.totals.other); const hasReturns = Boolean(report?.totals.returned);
  const person = report?.people.find((row: any) => row.id === ownerId)?.name;
  return (
    <div className="stack-4 pb-10">
      <PageHeader title="Monthly sales audit" description="Confirmed orders of each salesperson at basic amounts: before GST, without freight and loading." actions={<ReportFiles kind="sales-audit" filters={filters} disabled={!report} onError={setProblem} />} />
      <section aria-label="Filters" className={`${PANEL} grid gap-3 p-4 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end`}>
        {range ? (
          <>
            <Field label="From"><Input type="date" className="h-11 dark:[color-scheme:dark]" max={indiaToday()} value={from} onChange={(event) => setFrom(event.target.value)} /></Field>
            <Field label="Up to"><Input type="date" className="h-11 dark:[color-scheme:dark]" max={indiaToday()} value={to} onChange={(event) => setTo(event.target.value)} /></Field>
          </>
        ) : <Field label="Month"><Input type="month" className="h-11 dark:[color-scheme:dark]" value={month} onChange={(event) => setMonth(event.target.value)} /></Field>}
        <Button variant="outline" className="h-11 self-end" onClick={() => setRange(!range)}>{range ? "Choose a month" : "Choose dates"}</Button>
        <Field label="Salesperson" className="lg:w-60"><Select className="h-11" value={ownerId} onChange={(event) => setOwnerId(event.target.value)}><option value="">All salespeople</option>{(report?.people || []).map((row: any) => <option key={row.id} value={row.id}>{row.name}</option>)}</Select></Field>
      </section>
      <Problem text={problem} />
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {!ready && range ? <p className="text-sm text-[var(--ink-3)]">Choose a from or an up to date.</p> : !report ? (error ? null : <Skeleton className="h-48 w-full rounded-xl" />) : !report.details.length ? <div className={PANEL}><EmptyState icon={BarChart3} title={`No confirmed orders in ${report.periodLabel}`} description="Choose another month, or another salesperson." /></div> : (
        <>
          <section aria-label="Summary" className={PANEL}>
            <h2 className="px-4 pt-4 text-lg font-semibold text-[var(--ink)]">{report.periodLabel}</h2>
            <FigureTable label="Sales by salesperson" rows={report.rows} rowKey={(row) => row.ownerId} highlight={(row) => row.ownerId === ownerId}
              columns={[
                { key: "ownerName", label: "Salesperson", render: (row) => <Button variant="link" className="h-auto min-h-6 whitespace-normal px-0 py-0 text-left font-semibold" onClick={() => setOwnerId(row.ownerId === ownerId ? "" : row.ownerId)}>{row.ownerName}</Button> },
                { key: "orders", label: "Confirmed orders", num: true },
                { key: "tiles", label: "Tiles basic", num: true, render: (row) => exactRupees(row.tiles) },
                { key: "sanitary", label: "CP and sanitary basic", num: true, render: (row) => exactRupees(row.sanitary) },
                ...(hasOther ? [{ key: "other", label: "Other goods basic", num: true, render: (row: any) => exactRupees(row.other) }] : []),
                ...(hasReturns ? [{ key: "returned", label: "Less goods returned", num: true, render: (row: any) => (row.returned ? `- ${exactRupees(row.returned)}` : exactRupees(0)) }] : []),
                { key: "basic", label: "Total basic sales", num: true, render: (row) => <b className="font-semibold text-[var(--ink)]">{exactRupees(row.basic)}</b> },
              ]}
              totals={{ ownerName: "Total", orders: report.totals.orders, tiles: exactRupees(report.totals.tiles), sanitary: exactRupees(report.totals.sanitary), other: exactRupees(report.totals.other), returned: `- ${exactRupees(report.totals.returned)}`, basic: exactRupees(report.totals.basic) }} />
          </section>
          <section aria-label="Orders" className={PANEL}>
            <header className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
              <h2 className="text-lg font-semibold text-[var(--ink)]">{ownerId && person ? `Orders of ${person}` : "Every order"}<span className="block text-[13px] font-normal text-[var(--ink-3)]">{plural(report.totals.orders, "order")}</span></h2>
              {ownerId ? <Button variant="link" className="h-11 px-0" onClick={() => setOwnerId("")}>Show every salesperson</Button> : null}
            </header>
            <FigureTable label="Orders" minWidth="60rem" rows={report.details} rowKey={(row) => row.id}
              columns={[
                { key: "number", label: "Order or quote", render: (row) => <><Link href={`/dashboard/orders/${row.orderId}`} className="font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline">{row.number}</Link><span className="block text-[13px] text-[var(--ink-3)]">{row.kind === "return" ? `for ${row.orderNumber}` : row.quoteNumber || "Direct order"}</span></> },
                { key: "date", label: "Date", render: (row) => <span className="whitespace-nowrap">{date(row.date)}</span> },
                { key: "customerName", label: "Customer" },
                ...(ownerId ? [] : [{ key: "ownerName", label: "Salesperson" }]),
                { key: "gross", label: "Gross total", num: true, render: (row) => exactRupees(row.gross) },
                { key: "gst", label: "GST left out", num: true, render: (row) => exactRupees(row.gst) },
                ...(report.details.some((row: any) => row.charges) ? [{ key: "charges", label: "Freight and loading left out", num: true, render: (row: any) => exactRupees(row.charges || 0) }] : []),
                { key: "basic", label: "Basic amount", num: true, render: (row) => <b className="font-semibold text-[var(--ink)]">{exactRupees(row.basic)}</b> },
                { key: "status", label: "Status", render: (row) => <Tag tone={row.kind === "return" ? "warning" : row.status === "delivered" || row.status === "closed" ? "success" : "plain"}>{STATUS[row.status] || row.status}</Tag> },
              ]} />
          </section>
        </>
      )}
    </div>
  );
}
