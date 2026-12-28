import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { itemWeight } from '@marble-park/pricing-contract/item-weight';
import { readReason, saveReasonUse } from '../reasons/reasons';
import { clean, paise, rupees, splitPaise } from './freight-rules';
import { transporterByNameTx } from './transport-links';
import { WEIGHT_FIELDS, paidFor } from './trip-costs';

export const RECEIPT_TERMS = ['supplier_pays', 'we_pay', 'in_bill'];
export type ReceiptFreightInput = { terms: string; amount?: number | null; transporterName?: string | null; lrNumber?: string | null; vehicleNumber?: string | null };

/** Checks what was typed about incoming freight and finds, or saves, the transporter named. */
export async function readReceiptFreightTx(tx: any, input: ReceiptFreightInput | null | undefined, actorUserId: string) {
  if (!input) return {};
  const terms = clean(input.terms) || 'supplier_pays';
  if (!RECEIPT_TERMS.includes(terms)) throw new BadRequestException('Choose who pays the freight on these goods.');
  const amount = Math.round(Number(input.amount || 0) * 100) / 100;
  if (!Number.isFinite(amount) || amount < 0 || amount > 10_000_000) throw new BadRequestException('Freight must be an amount in rupees, zero or more.');
  if (terms === 'supplier_pays' && amount > 0) throw new BadRequestException('The supplier pays this freight, so leave the amount empty.');
  const transporter = clean(input.transporterName) ? await transporterByNameTx(tx, input.transporterName, actorUserId) : null;
  return { freightTerms: terms, freightCost: amount, transporterId: transporter?.id || null, lrNumber: clean(input.lrNumber).slice(0, 40) || null, vehicleNumber: clean(input.vehicleNumber).toUpperCase().slice(0, 20) || null };
}

/**
 * Spreads a receipt's freight over what came in: by weight when every item has one, else by buying value,
 * else by quantity. It is kept per stock unit beside the buying cost, which does not change, so stock value
 * does not either. The exact rupees of each batch stay on the batch. An item bought only for an order has no
 * batch; its part is kept on the receipt line.
 */
export async function spreadReceiptFreightTx(tx: any, receiptId: string) {
  const note = await tx.goodsReceiptNote.findUnique({ where: { id: receiptId }, include: { lines: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } } });
  const total = note.freightTerms === 'supplier_pays' ? 0 : paise(note.freightCost);
  const lines = note.lines.filter((line: any) => Number(line.receivedQuantity) > 0);
  if (!total && !lines.some((line: any) => line.metadata?.freightAmount)) return;
  const products: any[] = await tx.product.findMany({ where: { id: { in: lines.map((line: any) => line.productId).filter(Boolean) } }, select: WEIGHT_FIELDS });
  const productById = new Map(products.map((row) => [row.id, row]));
  const weights = lines.map((line: any) => itemWeight(productById.get(line.productId), line.receivedQuantity).kg || 0);
  const values = lines.map((line: any) => Number(line.unitCost) * Number(line.receivedQuantity));
  const by = weights.every((value: number) => value > 0) ? 'weight' : values.every((value: number) => value > 0) ? 'value' : 'quantity';
  const parts = splitPaise(total, by === 'weight' ? weights : by === 'value' ? values : lines.map((line: any) => Number(line.receivedQuantity)));
  for (const [index, line] of lines.entries()) {
    const amount = parts[index] / 100;
    await tx.goodsReceiptLine.update({ where: { id: line.id }, data: { metadata: { ...(line.metadata || {}), freightAmount: amount, freightBy: by } } });
    if (!line.lotId) continue;
    const lot = await tx.inventoryLot.findUnique({ where: { id: line.lotId }, select: { metadata: true } });
    await tx.inventoryLot.update({ where: { id: line.lotId }, data: { freightUnitCost: (amount / Number(line.receivedQuantity)).toFixed(6), metadata: { ...((lot?.metadata as any) || {}), freightAmount: amount } } });
  }
}

/**
 * "Correct freight" on a posted receipt: who pays, how much, and by whom it came. The old and new stay on the
 * receipt's history. An amount left out stays as it is. Someone who may not see buying cost (`seesCost` false)
 * does not see the amount either: they may add one that is missing, never replace or remove one that is there.
 */
export async function correctReceiptFreightTx(tx: any, receiptId: string, input: ReceiptFreightInput, reasonInput: string, actorUserId: string, seesCost: boolean) {
  const note = await tx.goodsReceiptNote.findUnique({ where: { id: clean(receiptId) } });
  if (!note) throw new NotFoundException('Goods receipt not found.');
  const reason = await readReason(tx, 'receipt_correct', reasonInput, { min: 3, missing: 'Choose why the freight is corrected.' });
  const given = input.amount !== undefined && input.amount !== null;
  const noFreight = clean(input.terms) === 'supplier_pays';
  // Taking it off "we pay" would also take it out of Freight to pay.
  const leavesDues = note.freightTerms === 'we_pay' && clean(input.terms) !== 'we_pay';
  if (!seesCost && Number(note.freightCost) > 0 && (given || noFreight || leavesDues)) throw new BadRequestException('The freight amount is already entered. Only the owner or an admin can change it.');
  const next: any = await readReceiptFreightTx(tx, { ...input, amount: given ? input.amount : noFreight ? 0 : Number(note.freightCost) }, actorUserId);
  const paid = (await paidFor(tx, 'receipt', [note.id])).get(note.id) || 0;
  if (paid > 0 && (next.freightTerms !== 'we_pay' || paise(next.freightCost) < paid)) throw new BadRequestException(`${seesCost ? rupees(paid / 100) : 'Part'} of this freight is already paid. Cancel that payment first if it was wrong.`);
  if (paid > 0 && next.transporterId !== note.transporterId) throw new BadRequestException('Freight on this receipt is already paid to another transporter. Cancel that payment first.');
  const read = (row: any) => ({ freightTerms: row.freightTerms, freightCost: Number(row.freightCost), transporterId: row.transporterId || null, lrNumber: row.lrNumber || null, vehicleNumber: row.vehicleNumber || null });
  const before = read(note); const after = read({ ...note, ...next });
  if (JSON.stringify(before) === JSON.stringify(after)) throw new BadRequestException('Nothing about the freight has changed.');
  const metadata = (note.metadata as any) || {};
  const correction = { kind: 'freight', correctedAt: new Date().toISOString(), correctedBy: actorUserId, reason: reason.text, before, after };
  await tx.goodsReceiptNote.update({ where: { id: note.id }, data: { ...next, metadata: { ...metadata, corrections: [...(Array.isArray(metadata.corrections) ? metadata.corrections : []), correction] }, updatedAt: new Date() } });
  await spreadReceiptFreightTx(tx, note.id);
  await tx.auditEvent.create({ data: {
    id: ulid(), actorUserId, action: 'grn.freight_correct', entityType: 'GoodsReceiptNote', entityId: note.id, metadata: { reason: reason.text, before, after, stockQuantitiesChanged: false },
    summary: `Freight on ${note.grnNumber} changed from ${rupees(before.freightCost)} to ${rupees(after.freightCost)}: ${reason.text}`,
  } });
  await saveReasonUse(tx, reason, { entityType: 'GoodsReceiptNote', entityId: note.id, actorUserId, amount: after.freightCost });
  return tx.goodsReceiptNote.findUnique({ where: { id: note.id } });
}
