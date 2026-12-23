import { BadRequestException } from '@nestjs/common';
import { clean, paise } from './freight-rules';
import { dayDate, daysUntil } from './transport-links';

/** Slips still in the shop's hands: loading, on the road, or back from a failed delivery. */
export const OPEN_SLIP = ['pending', 'dispatched', 'failed_delivery'];

export async function ewayLimitPaise(db: any): Promise<number> {
  const row = await db.appSetting.findFirst({ orderBy: { updatedAt: 'desc' }, select: { ewayReminderValue: true } });
  return paise(row?.ewayReminderValue ?? 50000);
}

export type EwayReading = { missing: boolean; state: 'fine' | 'soon' | 'expired' | null; text: string };
/** A reminder only: the shop decides whether a bill is needed. 0 in Settings turns the "missing" part off. */
export function ewayReading(slip: any, goodsPaise: number, limitPaise: number, now = new Date()): EwayReading {
  const open = OPEN_SLIP.includes(slip.status);
  const missing = open && limitPaise > 0 && goodsPaise > limitPaise && !slip.ewayBillNumber;
  const days = open ? daysUntil(slip.ewayValidTill, now) : null;
  const state = days === null ? null : days < 0 ? 'expired' : days <= 1 ? 'soon' : 'fine';
  const text = missing ? 'E-way bill number missing'
    : state === 'expired' ? `E-way bill ran out ${days === -1 ? 'yesterday' : `${-days!} days ago`}`
      : state === 'soon' ? `E-way bill runs out ${days === 0 ? 'today' : 'tomorrow'}` : '';
  return { missing, state, text };
}

export type PapersInput = { lrNumber?: string | null; ewayBillNumber?: string | null; ewayBillDate?: string | null; ewayValidTill?: string | null };
/** Checks what was typed. A field left out of the request stays as it was; an empty one is cleared. */
export function readPapers(input: PapersInput) {
  const data: any = {};
  if (input.lrNumber !== undefined) data.lrNumber = clean(input.lrNumber).slice(0, 40) || null;
  if (input.ewayBillNumber !== undefined) {
    const number = clean(input.ewayBillNumber).replace(/[\s-]/g, '');
    if (number && !/^\d{10,12}$/.test(number)) throw new BadRequestException('An e-way bill number has 12 digits. Check it and try again.');
    data.ewayBillNumber = number || null;
  }
  if (input.ewayBillDate !== undefined) data.ewayBillDate = dayDate(input.ewayBillDate, 'E-way bill date');
  if (input.ewayValidTill !== undefined) data.ewayValidTill = dayDate(input.ewayValidTill, 'E-way bill valid till');
  if (data.ewayBillDate && data.ewayValidTill && data.ewayValidTill < data.ewayBillDate) throw new BadRequestException('The e-way bill cannot run out before its own date.');
  return data;
}
