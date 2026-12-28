import { Harness, Session, stamp } from './harness';
import { orderLines } from './stock-helpers';

/** Loads, trips and freight through the real API, shared by the transport specs. */
export const SIGNED = { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true };
export const message = (result: { errors?: any[] }) => String(result.errors?.[0]?.message || '');
export const ok = <T = any>(result: { data: any; errors?: any[] }, field: string): T => {
  if (result.errors?.length) throw new Error(result.errors.map((error) => error.message).join('; '));
  return result.data[field];
};

export class Transport {
  /** `s` does the work under test; `admin` sets the scene. */
  constructor(public h: Harness, public s: Session, public admin: Session = s) {}
  as(s: Session) { return new Transport(this.h, s, this.admin); }

  /** One customer with one order of `qty`, ready in the godown, in an area of its own unless given. */
  async ready(qty = 4, o: { city?: string; rate?: number; charges?: any[]; weightKg?: number; unitCost?: number } = {}) {
    const w = await this.h.world(this.admin, { stock: qty, rate: o.rate, unitCost: o.unitCost });
    if (o.city) await this.h.prisma.customer.update({ where: { id: w.customer.id }, data: { city: o.city } });
    if (o.weightKg) await this.h.prisma.product.update({ where: { id: w.product.id }, data: { weightKg: o.weightKg } });
    const order = await w.directOrder({ qty });
    if (o.charges) await this.h.prisma.salesOrder.update({ where: { id: order.id }, data: { charges: o.charges } });
    const line = (await orderLines(this.h, order.id))[0];
    return { w, order, line, entry: { salesOrderId: order.id as string, lines: [{ salesOrderLineId: line.id as string, quantity: qty }] } };
  }

  loadRaw(input: Record<string, any>) {
    return this.s.gqlRaw(`mutation($input: MakeDispatchLoadInput!) { makeDispatchLoad(input: $input) }`, { input: { idempotencyKey: `HT-TR-${stamp()}`, transportMode: 'own_vehicle', vehicleNumber: 'GJ 05 XX 0101', ...input } });
  }
  async load(input: Record<string, any>) { return ok(await this.loadRaw(input), 'makeDispatchLoad'); }
  row(id: string) { return this.h.prisma.dispatchLoad.findUniqueOrThrow({ where: { id }, include: { challans: { orderBy: { challanNumber: 'asc' } } } }); }
  /** Shares of the slips in paise, in slip order. */
  async shares(id: string) { return (await this.row(id)).challans.map((slip) => Math.round(Number(slip.freightShare) * 100)); }

  left(ids: string[]) { return this.s.gqlRaw(`mutation($ids: [ID!]!) { markSlipsLeft(ids: $ids) }`, { ids }); }
  deliver(ids: string[], money?: any[], proof: any = SIGNED) {
    return this.s.gqlRaw(`mutation($ids: [ID!]!, $proof: ConfirmDeliveryInput!, $money: [DoorMoneyInput!]) { confirmDeliveries(ids: $ids, proof: $proof, money: $money) }`, { ids, proof, money });
  }
  part(id: string, lines: any[], money?: any) {
    return this.s.gqlRaw(`mutation($id: ID!, $lines: [PartDeliveryLineInput!]!, $reason: String!, $proof: ConfirmDeliveryInput!, $money: DoorMoneyInput) { confirmPartDelivery(id: $id, lines: $lines, reason: $reason, proof: $proof, money: $money) }`, { id, lines, reason: 'Broken on the way', proof: SIGNED, money });
  }
  cancel(id: string) { return this.s.gqlRaw(`mutation($id: ID!) { cancelChallan(id: $id, reason: "Vehicle did not come", releasePick: true) }`, { id }); }
  fail(id: string) { return this.s.gqlRaw(`mutation($id: ID!) { reportFailedDelivery(id: $id, reason: "Site was closed") }`, { id }); }
  back(id: string) { return this.s.gqlRaw(`mutation($id: ID!) { markTripBack(id: $id) }`, { id }); }
  costs(id: string, input: any) { return this.s.gqlRaw(`mutation($id: ID!, $input: TripCostsInput!) { saveTripCosts(id: $id, input: $input) }`, { id, input }); }
  async trip(id: string) { return ok(await this.s.gqlRaw(`query($id: ID!) { transportTrip(id: $id) }`, { id }), 'transportTrip'); }
  async trips(vars: Record<string, any> = {}) {
    return ok(await this.s.gqlRaw(`query($view: String, $flag: String, $search: String, $transporterId: String, $vehicleId: String, $from: String, $to: String, $page: Float, $pageSize: Float) { transportTrips(view: $view, flag: $flag, search: $search, transporterId: $transporterId, vehicleId: $vehicleId, from: $from, to: $to, page: $page, pageSize: $pageSize) }`, vars), 'transportTrips');
  }

  saveRaw(kind: 'Transporter' | 'Vehicle' | 'FreightRate', input: any) { return this.s.gqlRaw(`mutation($input: ${kind}Input!) { save${kind}(input: $input) }`, { input }); }
  async save(kind: 'Transporter' | 'Vehicle' | 'FreightRate', input: any) { return ok(await this.saveRaw(kind, input), `save${kind}`); }
  async dues(search?: string) { return ok(await this.s.gqlRaw(`query($search: String) { freightDues(search: $search) }`, { search }), 'freightDues'); }
  payRaw(lines: any[], input: Record<string, any> = {}) {
    return this.s.gqlRaw(`mutation($input: PayFreightInput!) { payFreight(input: $input) }`, { input: { idempotencyKey: `HT-FP-${stamp()}`, lines, paidOn: today(), paymentMode: 'upi', reference: 'HT-UTR', ...input } });
  }
  cancelPayment(id: string, reason = 'Entered twice') { return this.s.gqlRaw(`mutation($id: ID!, $reason: String!) { cancelFreightPayment(id: $id, reason: $reason) }`, { id, reason }); }
}

export const today = (shift = 0) => new Date(Date.now() + 330 * 60000 + shift * 86400000).toISOString().slice(0, 10);

/** Switches one right on or off for the person a session belongs to, and puts it back. */
export async function withRight(h: Harness, s: Session, right: string, value: boolean, work: () => Promise<void>) {
  const before = (await h.prisma.user.findUniqueOrThrow({ where: { id: s.userId } })).permissionOverrides as any;
  await h.prisma.user.update({ where: { id: s.userId }, data: { permissionOverrides: { ...(before || {}), [right]: value } } });
  try { await work(); } finally { await h.prisma.user.update({ where: { id: s.userId }, data: { permissionOverrides: before ?? {} } }); }
}
