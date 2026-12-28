'use client';

import Link from 'next/link';
import { isStone, sqftText } from '@/lib/stone';
import { useEffect, useState } from 'react';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { Boxes, CheckCircle2, ChevronLeft, ChevronRight, Search, Truck } from 'lucide-react';
import { QueryErrorBanner } from '@/components/query-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { ScrollTable } from '@/components/dashboard/scroll-table';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';

const DATA=gql`query PendingInwardQueue($search:String,$status:String,$sort:String,$skip:Int){purchaseDemandPage(search:$search,status:$status,sort:$sort,skip:$skip,take:40)}`;

// The status says whether the ORDER holds the goods; "Received" counts what came in (29 Nov 2026).
const STATUS_LABEL:Record<string,string>={
 open:'Not on a PO yet',
 ordered:'On PO, not in yet',
 partial_received:'Goods in, order still waiting',
 received:'Received as free stock',
 allocated:'Held for the order',
 closed:'Closed (delivered)',
 cancelled:'Cancelled',
};
const STATUS_TONE:Record<string,'success'|'warning'|'info'|'neutral'>={allocated:'success',closed:'success',received:'neutral',cancelled:'neutral',partial_received:'info'};
const statusLabel=(status:string)=>STATUS_LABEL[status]||String(status||'').replaceAll('_',' ');

/** "100 BOX", or "210.50 sq ft" for stone. */
const needed=(row:any,value:number)=>isStone(row.product)?sqftText(value):`${value} ${row.unit}`;

/** "Order holds 100 BOX · waits 100 BOX" from the order line, or null for a row with no order line. */
// "Needed" counts what already came in; the rest is still to buy (not on a PO) or still to come.
function stillToComeText(row:any){const left=Number(row.stillToComeQuantity??Math.max(0,Number(row.quantity||0)-Number(row.receivedQuantity||0)));if(!(Number(row.receivedQuantity||0)>0)||left<=0||!['open','ordered','partial_received'].includes(row.status))return '';return ` · ${needed(row,left)} ${row.onPurchaseOrder?'still to come':'still to buy'}`;}
/** "100 on PO/2026/0012 · 100 still to order" for a demand that is part on purchase orders. */
function poPartsText(row:any){const parts=(row.purchaseOrderParts||[]) as any[];if(!parts.length||!['open','ordered','partial_received'].includes(row.status))return null;const onPo=parts.map((p:any)=>`${needed(row,p.quantity)} on ${p.poNumber||'a PO'}`).join(' · ');const toOrder=Number(row.toOrderQuantity||0);return toOrder>0?`${onPo} · ${needed(row,toOrder)} still to order`:onPo;}
function holdsText(row:any){const h=row.orderHolds;if(!h)return null;const amount=(value:number)=>isStone(row.product)?sqftText(value):`${value} ${h.unit}`;const parts=[`Order holds ${amount(h.reservedQuantity)}`];if(h.waitingQuantity>0)parts.push(`waits ${amount(h.waitingQuantity)}`);if(h.dispatchedQuantity>0)parts.push(`sent ${amount(h.dispatchedQuantity)}`);return parts.join(' · ');}

/** Where the last receipt went when some of it reached another order first. */
function givenToText(row:any){const given=(row.metadata?.lastReceipt?.givenTo||[]) as any[];if(!given.length)return null;return `Last receipt ${row.metadata.lastReceipt.grnNumber||''}: given to ${given.map((g:any)=>`${g.orderNumber} (${g.quantity} ${g.unit})`).join(', ')}`;}

export default function PendingInwardPage(){
 const[search,setSearch]=useState('');useEffect(()=>{const value=new URLSearchParams(window.location.search).get('search');if(value)setSearch(value);},[]);const[status,setStatus]=useState('all');const[sort,setSort]=useState('priority');const[page,setPage]=useState(0);
 const{data,loading,error,refetch}=useQuery(DATA,{variables:{search:useDebouncedValue(search,250)||undefined,status,sort,skip:page*40},fetchPolicy:'cache-and-network'});
 const result=data?.purchaseDemandPage||{};const rows=result.items||[];
 return <div className="stack-5 pb-10">{error?<QueryErrorBanner error={error} onRetry={()=>refetch()}/>:null}
  <header className="mp-page-header"><div className="min-w-0"><p className="mp-eyebrow">Sales confirmed · supply pending</p><h1 className="mp-page-title">Pending inward queue</h1><p className="mp-page-sub">Items sold but still to arrive, with their purchase order and expected date.</p></div><div className="flex gap-3"><div><p className="text-2xl font-semibold tabular-nums">{loading&&!data?'…':Number(result.total||0).toLocaleString('en-IN')}</p><p className="text-xs text-[var(--ink-4)]">Matching rows</p></div><Button asChild><Link href="/dashboard/procurement?view=demand"><Boxes className="mr-2 h-4 w-4"/>Create PO</Link></Button></div></header>
  <section className="mp-panel overflow-hidden"><div className="flex flex-col gap-3 border-b border-[var(--line)] p-4 lg:flex-row"><label className="relative min-w-0 flex-1"><Search className="absolute left-3 top-3 h-4 w-4 text-[var(--ink-4)]"/><Input type="search" className="pl-9" aria-label="Search pending inward rows" value={search} onChange={(e)=>{setSearch(e.target.value);setPage(0)}} placeholder="Search SKU, item, supplier or source"/></label><select aria-label="Filter by status" value={status} onChange={(e)=>{setStatus(e.target.value);setPage(0)}} className="h-10 rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"><option value="all">All active (order still waiting for goods)</option><option value="open">{STATUS_LABEL.open}</option><option value="ordered">{STATUS_LABEL.ordered}</option><option value="partial_received">{STATUS_LABEL.partial_received}</option><option value="allocated">Held for the order, waiting to dispatch</option><option value="received">Received as free stock (no order waiting)</option><option value="closed">{STATUS_LABEL.closed}</option><option value="cancelled">{STATUS_LABEL.cancelled}</option><option value="everything">Every row</option></select><select aria-label="Sort rows" value={sort} onChange={(e)=>setSort(e.target.value)} className="h-10 rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"><option value="priority">Priority</option><option value="oldest">Oldest first</option><option value="sku_asc">SKU A–Z</option><option value="shortage_desc">Quantity high–low</option><option value="eta_asc">ETA soonest</option></select></div>
   <ScrollTable label="Pending inward rows"><table className="mp-table-skin w-full min-w-[960px] text-left text-sm"><thead className="bg-[var(--bg-soft)] text-xs uppercase tracking-wider text-[var(--ink-4)]"><tr><th scope="col" className="p-4">SKU / item</th><th>Customer / order</th><th>Needed</th><th>PO / supplier</th><th>ETA</th><th className="pr-4">Action</th></tr></thead><tbody className="divide-y divide-[var(--line)]">{rows.map((row:any)=><tr key={row.id} className="hover:bg-[var(--bg-soft)]"><td className="p-4"><b>{row.sku} · {row.name}</b><p className="text-xs text-[var(--ink-4)]">{row.brand} · {row.finish||'Standard'}</p></td><td>{row.customer?.name||'Replenishment'}<p className="text-xs text-[var(--ink-4)]">{row.salesOrder?.id?<Link className="font-medium text-[var(--ink)] underline-offset-2 hover:underline" href={`/dashboard/orders/${row.salesOrder.id}`}>{row.salesOrder.orderNumber}</Link>:row.sourceLineKey}</p></td><td className="tabular-nums">{needed(row,row.quantity)}<p className="text-xs text-[var(--ink-4)]">Received {needed(row,row.receivedQuantity||0)}{stillToComeText(row)}</p>{holdsText(row)?<p className="text-xs text-[var(--ink-3)]">{holdsText(row)}</p>:null}{poPartsText(row)?<p className="text-xs font-semibold text-[var(--ink-3)]">{poPartsText(row)}</p>:null}</td><td><StatusPill tone={STATUS_TONE[row.status]||'warning'}>{statusLabel(row.status)}</StatusPill><p className="mt-1 text-xs">{row.vendorName||'Supplier pending'}</p>{givenToText(row)?<p className="mt-1 max-w-[16rem] text-xs text-[var(--ink-4)]">{givenToText(row)}</p>:null}</td><td>{row.expectedDate?new Date(row.expectedDate).toLocaleDateString('en-IN'):'Not set'}</td><td className="pr-4"><div className="flex gap-2"><Button asChild size="sm"><Link href="/dashboard/procurement?view=demand">Procure</Link></Button><Button asChild size="sm" variant="outline"><Link href="/dashboard/dispatch"><Truck className="mr-2 h-4 w-4"/>Dispatch</Link></Button></div></td></tr>)}{loading&&!data?<tr><td colSpan={6} className="p-4"><div className="stack-2" aria-busy="true"><Skeleton className="h-12 w-full"/><Skeleton className="h-12 w-full"/><Skeleton className="h-12 w-full"/></div></td></tr>:null}{!loading&&!error&&!rows.length?<tr><td colSpan={6}><div className="grid min-h-64 place-items-center text-center"><div><CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600"/><p className="mt-3 font-semibold">No pending inward rows match these filters.</p></div></div></td></tr>:null}</tbody></table></ScrollTable><div className="flex items-center justify-between border-t border-[var(--line)] p-4"><span className="text-xs text-[var(--ink-4)]">Page {page+1} · {rows.length} shown</span><div className="flex gap-2"><Button size="icon" variant="outline" aria-label="Previous page" disabled={!page} onClick={()=>setPage(p=>p-1)}><ChevronLeft className="h-4 w-4"/></Button><Button size="icon" variant="outline" aria-label="Next page" disabled={!result.hasNext} onClick={()=>setPage(p=>p+1)}><ChevronRight className="h-4 w-4"/></Button></div></div>
  </section>
 </div>
}
