import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { PrismaService } from '../prisma/prisma.service';
import { withSerializableRetry } from '../common/serializable-retry';
import { OUR_VEHICLES, RATE_BASES, clean, nameKey, rateText, vehicleKey } from './freight-rules';
import { PAPERS, PAPER_DAYS, VEHICLE_TYPES, dayDate, daysUntil, loadMasters, paperWarnings } from './transport-links';
import { settleLoadTx } from './trip-costs';

const CONFLICT = 'Someone else saved this at the same moment. Refresh and check it.';
const num = (value: unknown) => Number(value || 0);

export type TransporterInput = { id?: string | null; name: string; phone?: string | null; contactPerson?: string | null; city?: string | null; gstNo?: string | null; notes?: string | null; active?: boolean | null };
export type VehicleInput = {
  id?: string | null; number: string; own: boolean; transporterId?: string | null; vehicleType?: string | null; capacityKg?: number | null; driverName?: string | null; driverPhone?: string | null;
  insuranceTill?: string | null; fitnessTill?: string | null; permitTill?: string | null; pollutionTill?: string | null; notes?: string | null; active?: boolean | null;
};
export type FreightRateInput = { id?: string | null; transporterId?: string | null; area?: string | null; vehicleType?: string | null; basis: string; amount: number; minimum?: number | null; active?: boolean | null };

/** Transporters, vehicles, freight rates and item weights. */
@Injectable()
export class TransportMastersService {
  constructor(private prisma: PrismaService) {}

  private saved<T>(work: (tx: any) => Promise<T>): Promise<T> {
    return withSerializableRetry(() => this.prisma.$transaction(work, { isolationLevel: 'Serializable', timeout: 30000 }), 3, CONFLICT);
  }

  private phone(value: unknown, label: string) {
    const text = clean(value).slice(0, 24);
    const digits = text.replace(/\D/g, '');
    if (text && (digits.length < 10 || digits.length > 13 || /^0+$/.test(digits))) throw new BadRequestException(`${label}: enter a 10 digit number, or leave it empty.`);
    return text || null;
  }

  private async write(tx: any, model: 'transporter' | 'vehicle' | 'freightRate', entityType: string, id: string | null, data: any, name: string, actorUserId: string) {
    const before = id ? await tx[model].findUnique({ where: { id } }) : null;
    if (id && !before) throw new NotFoundException('This record was not found. Refresh the list.');
    const now = new Date();
    const row = before
      ? await tx[model].update({ where: { id }, data: { ...data, updatedAt: now } })
      : await tx[model].create({ data: { id: ulid(), ...data, createdBy: actorUserId, updatedAt: now } });
    const changed = before ? Object.keys(data).filter((key) => String(before[key] ?? '') !== String(row[key] ?? '')) : [];
    if (before && !changed.length) return row;
    const pick = (from: any) => Object.fromEntries(changed.map((key) => [key, from[key] ?? null]));
    const word = { transporter: 'transporter', vehicle: 'vehicle', freightRate: 'freight rate' }[model];
    await tx.auditEvent.create({ data: {
      id: ulid(), actorUserId, action: `${word.replace(' ', '_')}.${before ? 'update' : 'create'}`, entityType, entityId: row.id, summary: `${before ? 'Changed' : 'Saved'} ${word} ${name}`,
      metadata: before ? { before: pick(before), after: pick(row) } : { after: data },
    } });
    return row;
  }

  saveTransporter(input: TransporterInput, actorUserId: string) {
    const name = clean(input.name).slice(0, 80);
    if (name.length < 2) throw new BadRequestException("Enter the transporter's name.");
    const gstNo = clean(input.gstNo).toUpperCase().replace(/\s/g, '') || null;
    if (gstNo && !/^\d{2}[A-Z0-9]{13}$/.test(gstNo)) throw new BadRequestException('A GSTIN has 15 letters and digits, for example 24ABCDE1234F1Z5.');
    const data = { name, phone: this.phone(input.phone, 'Phone'), contactPerson: clean(input.contactPerson).slice(0, 80) || null, city: clean(input.city).slice(0, 80) || null, gstNo, notes: clean(input.notes).slice(0, 500), status: input.active === false ? 'inactive' : 'active' };
    return this.saved(async (tx) => {
      const same = await tx.transporter.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, ...(input.id ? { id: { not: input.id } } : {}) } });
      if (same) throw new BadRequestException(`${same.name} is already saved${same.status === 'active' ? '' : ', but switched off'}. Open that one instead.`);
      return this.write(tx, 'transporter', 'Transporter', input.id || null, data, name, actorUserId);
    });
  }

  saveVehicle(input: VehicleInput, actorUserId: string) {
    const displayNumber = clean(input.number).toUpperCase().slice(0, 20);
    if (!/^[A-Z0-9][A-Z0-9 -]{3,19}$/.test(displayNumber) || vehicleKey(displayNumber).length < 4) throw new BadRequestException('Enter the vehicle number with letters and digits, for example GJ 05 XX 0101.');
    const own = input.own === true;
    const capacity = input.capacityKg == null ? null : Number(input.capacityKg);
    if (capacity !== null && (!Number.isInteger(capacity) || capacity <= 0 || capacity > 100000)) throw new BadRequestException('Enter how many kg it may carry as a whole number, or leave it empty.');
    if (!own && !clean(input.transporterId)) throw new BadRequestException('Choose whose vehicle it is.');
    const dates = Object.fromEntries(PAPERS.map((paper) => [paper.field, dayDate((input as any)[paper.field], paper.label)]));
    const data = {
      number: vehicleKey(displayNumber), displayNumber, own, transporterId: own ? null : clean(input.transporterId), vehicleType: clean(input.vehicleType).slice(0, 40) || VEHICLE_TYPES[0], capacityKg: capacity,
      driverName: clean(input.driverName).slice(0, 80) || null, driverPhone: this.phone(input.driverPhone, 'Driver phone'), ...dates, notes: clean(input.notes).slice(0, 500), status: input.active === false ? 'inactive' : 'active',
    };
    return this.saved(async (tx) => {
      const same = await tx.vehicle.findUnique({ where: { number: data.number } });
      if (same && same.id !== input.id) throw new BadRequestException(`${same.displayNumber} is already saved${same.status === 'active' ? '' : ', but switched off'}. Open that one instead.`);
      if (!own && !(await tx.transporter.findUnique({ where: { id: data.transporterId! } }))) throw new BadRequestException('That transporter was not found. Refresh the list.');
      const row = await this.write(tx, 'vehicle', 'Vehicle', input.id || null, data, displayNumber, actorUserId);
      // A renewed paper closes its reminder now; the inbox checks again every minute and agrees.
      const fine = PAPERS.filter((paper) => row.status !== 'active' || row[paper.field] === null || daysUntil(row[paper.field])! > PAPER_DAYS);
      if (fine.length) await tx.notification.updateMany({ where: { taskKey: { in: fine.map((paper) => `work_vehicle_${paper.key}:${row.id}`) }, status: 'open' }, data: { status: 'resolved', resolvedAt: new Date(), assignedUserId: null } });
      return row;
    });
  }

  saveFreightRate(input: FreightRateInput, actorUserId: string) {
    const basis = clean(input.basis);
    if (!RATE_BASES.includes(basis)) throw new BadRequestException('Choose how the rate is worked out: per trip, kg, box or stop.');
    const money = (value: unknown, label: string, least: number) => {
      const amount = Math.round(num(value) * 100) / 100;
      if (!Number.isFinite(amount) || amount < least || amount > 10_000_000) throw new BadRequestException(`${label}: enter an amount in rupees.`);
      return amount;
    };
    const transporterId = clean(input.transporterId) || null;
    const data = { transporterId, area: clean(input.area).slice(0, 80) || null, vehicleType: clean(input.vehicleType).slice(0, 40) || null, basis, amount: money(input.amount, 'Rate', 0.01), minimum: money(input.minimum, 'Minimum', 0), status: input.active === false ? 'inactive' : 'active' };
    return this.saved(async (tx) => {
      const transporter = transporterId && transporterId !== OUR_VEHICLES ? await tx.transporter.findUnique({ where: { id: transporterId } }) : null;
      if (transporterId && transporterId !== OUR_VEHICLES && !transporter) throw new BadRequestException('That transporter was not found. Refresh the list.');
      return this.write(tx, 'freightRate', 'FreightRate', input.id || null, data, `${transporter?.name || (transporterId ? 'our vehicles' : 'any transporter')}${data.area ? `, ${data.area}` : ''}: ${rateText(data)}`, actorUserId);
    });
  }

  /** Kg of one selling unit, or null to go back to the estimate. Loads still out are weighed again. */
  setItemWeight(productId: string, weightKg: number | null, actorUserId: string) {
    const kg = weightKg == null ? null : Math.round(Number(weightKg) * 1000) / 1000;
    if (kg !== null && (!Number.isFinite(kg) || kg <= 0 || kg > 10000)) throw new BadRequestException('Enter the weight in kg, more than zero.');
    return this.saved(async (tx) => {
      const product = await tx.product.findUnique({ where: { id: clean(productId) }, select: { id: true, sku: true, name: true, weightKg: true } });
      if (!product) throw new NotFoundException('Item not found.');
      const before = product.weightKg == null ? null : num(product.weightKg);
      if (before !== kg) {
        await tx.product.update({ where: { id: product.id }, data: { weightKg: kg, updatedAt: new Date() } });
        await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'product.weight', entityType: 'Product', entityId: product.id, summary: `Weight of ${product.name} ${kg === null ? 'removed' : `set to ${kg} kg`}`, metadata: { before, after: kg } } });
        const lines: any[] = await tx.dispatchLine.findMany({ where: { productId: product.id, challanId: { not: null }, status: { in: ['packed', 'dispatched', 'failed_delivery'] } }, select: { challanId: true }, distinct: ['challanId'], take: 2000 });
        const loads: any[] = await tx.dispatchLoad.findMany({ where: { returnedAt: null, challans: { some: { id: { in: lines.map((line) => line.challanId) } } } }, select: { id: true, leftAt: true, metadata: true }, take: 200 });
        // A trip that has left keeps the weight it left with, unless this item was the one not counted.
        for (const load of loads) if (!load.leftAt || (load.metadata?.notWeighed || []).some((row: any) => row.productId === product.id)) await settleLoadTx(tx, load.id, { weigh: true });
      }
      return { id: product.id, name: product.name, weightKg: kg };
    });
  }

  /** What the load form offers: switched-on masters only, vehicles used lately first. */
  async choices() {
    const [masters, lately] = await Promise.all([
      loadMasters(this.prisma),
      this.prisma.dispatchChallan.findMany({ where: { vehicleNumber: { not: null }, transportMode: 'vehicle' }, orderBy: { createdAt: 'desc' }, take: 300, select: { vehicleNumber: true, driverName: true, contactPhone: true, transporterName: true } }),
    ]);
    const transporterName = new Map(masters.transporters.map((row) => [row.id, row.name]));
    const seen = new Map<string, any>();
    for (const row of lately) {
      const key = vehicleKey(row.vehicleNumber);
      const known = seen.get(key);
      if (!known) seen.set(key, { vehicleNumber: clean(row.vehicleNumber).toUpperCase(), driverName: row.driverName || '', driverPhone: row.contactPhone || '', transporterName: row.transporterName || '', saved: false });
      else if (!known.driverName && row.driverName) Object.assign(known, { driverName: row.driverName, driverPhone: row.contactPhone || '' });
    }
    const vehicles = new Map(Array.from(seen).slice(0, 20));
    for (const row of masters.vehicles) {
      const used = seen.get(row.number);
      if (row.status !== 'active') { vehicles.delete(row.number); continue; }
      const entry = {
        vehicleNumber: row.displayNumber, driverName: row.driverName || used?.driverName || '', driverPhone: row.driverPhone || used?.driverPhone || '', transporterName: transporterName.get(row.transporterId) || '',
        saved: true, own: row.own, vehicleType: row.vehicleType, capacityKg: row.capacityKg, papers: paperWarnings(row).map((paper) => paper.text),
      };
      vehicles.set(row.number, entry);
    }
    return { vehicles: Array.from(vehicles.values()), transporters: masters.transporters.filter((row) => row.status === 'active').map((row) => ({ id: row.id, name: row.name, phone: row.phone })), vehicleTypes: this.vehicleTypes(masters.vehicles) };
  }

  private vehicleTypes(vehicles: any[]) {
    return Array.from(new Map([...VEHICLE_TYPES, ...vehicles.map((row) => row.vehicleType)].map((name) => [nameKey(name), clean(name)])).values());
  }

  /** The "Transporters and vehicles" tab. Trips are counted from loads and from older slips that carry only text. */
  async fleet() {
    const masters = await loadMasters(this.prisma);
    const used: any[] = await this.prisma.$queryRaw`
      SELECT "vehicleId", "transporterId", regexp_replace(upper(COALESCE("vehicleNumber", '')), '[^A-Z0-9]', '', 'g') AS "vehicleNumber", "transporterName", count(*)::int AS trips, max("leftAt") AS last
        FROM "DispatchLoad" WHERE "leftAt" IS NOT NULL AND "transportMode" <> 'self_pickup' GROUP BY 1, 2, 3, 4
      UNION ALL
      SELECT NULL, NULL, regexp_replace(upper("vehicleNumber"), '[^A-Z0-9]', '', 'g'), "transporterName", count(DISTINCT date("dispatchedAt"))::int, max("dispatchedAt")
        FROM "DispatchChallan" WHERE "loadId" IS NULL AND "dispatchedAt" IS NOT NULL AND COALESCE("vehicleNumber", 'PENDING') <> 'PENDING' GROUP BY 3, 4`;
    const count = (find: (row: any) => any) => {
      const out = new Map<string, { trips: number; last: Date }>();
      for (const row of used) {
        const master = find(row);
        if (!master) continue;
        const entry = out.get(master.id) || { trips: 0, last: row.last };
        out.set(master.id, { trips: entry.trips + row.trips, last: entry.last > row.last ? entry.last : row.last });
      }
      return out;
    };
    const byVehicle = count(masters.vehicleOf); const byTransporter = count(masters.transporterOf);
    const nameOf = new Map(masters.transporters.map((row) => [row.id, row.name]));
    const day = (value: any) => (value ? new Date(new Date(value).getTime() + 330 * 60000).toISOString().slice(0, 10) : null);
    return {
      transporters: masters.transporters.map((row) => ({ ...row, active: row.status === 'active', vehicles: masters.vehicles.filter((vehicle) => vehicle.transporterId === row.id).length, trips: byTransporter.get(row.id)?.trips || 0, lastTrip: byTransporter.get(row.id)?.last || null })),
      vehicles: masters.vehicles.map((row) => ({
        ...row, active: row.status === 'active', transporterName: nameOf.get(row.transporterId) || null, trips: byVehicle.get(row.id)?.trips || 0, lastTrip: byVehicle.get(row.id)?.last || null,
        ...Object.fromEntries(PAPERS.map((paper) => [paper.field, day(row[paper.field])])), papers: paperWarnings(row).map((paper) => ({ key: paper.key, text: paper.text, expired: paper.expired })),
      })),
      vehicleTypes: this.vehicleTypes(masters.vehicles),
    };
  }

  async rates() {
    const [rows, transporters, cities] = await Promise.all([
      this.prisma.freightRate.findMany({ orderBy: [{ status: 'asc' }, { createdAt: 'desc' }] }),
      this.prisma.transporter.findMany({ select: { id: true, name: true, status: true }, orderBy: { name: 'asc' } }),
      this.prisma.customer.findMany({ select: { city: true }, distinct: ['city'] }),
    ]);
    const nameOf = new Map(transporters.map((row) => [row.id, row.name]));
    return {
      rates: rows.map((row) => ({
        id: row.id, transporterId: row.transporterId, transporterName: row.transporterId === OUR_VEHICLES ? 'Our vehicles' : row.transporterId ? nameOf.get(row.transporterId) || 'Transporter not found' : 'Any transporter',
        area: row.area, vehicleType: row.vehicleType, basis: row.basis, amount: num(row.amount), minimum: num(row.minimum), text: rateText(row), active: row.status === 'active', createdAt: row.createdAt,
      })),
      transporters: transporters.filter((row) => row.status === 'active').map((row) => ({ id: row.id, name: row.name })),
      areas: Array.from(new Map(cities.map((row) => clean(row.city)).filter(Boolean).map((city) => [nameKey(city), city])).values()).sort((a, b) => a.localeCompare(b)),
      vehicleTypes: VEHICLE_TYPES,
    };
  }
}
