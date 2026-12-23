import { BadRequestException } from '@nestjs/common';
import { ulid } from 'ulid';
import { indiaDayKey, parseDayKey } from '../common/india-time';
import { clean, nameKey, vehicleKey } from './freight-rules';

/** Saved transporters and vehicles, and how loads and slips that carry only typed text are matched to them. */

export const VEHICLE_TYPES = ['Tempo', 'Pickup', 'Truck', 'Rickshaw', 'Tractor'];
export const PAPERS = [
  { field: 'insuranceTill', key: 'insurance', label: 'Insurance' },
  { field: 'fitnessTill', key: 'fitness', label: 'Fitness certificate' },
  { field: 'permitTill', key: 'permit', label: 'Permit' },
  { field: 'pollutionTill', key: 'pollution', label: 'Pollution certificate' },
] as const;
/** Days before a paper runs out that the inbox and the screens start to say so. */
export const PAPER_DAYS = 15;
const DAY = 86400000;

/** A calendar day is kept at noon India time, so it reads as the same day everywhere. */
export function dayDate(value: unknown, label: string): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const day = parseDayKey(value);
  if (!day) throw new BadRequestException(`${label}: enter a date.`);
  return new Date(`${day}T12:00:00+05:30`);
}

/** Whole India days from today until a date: 0 today, negative once it has passed. */
export function daysUntil(value: Date | string | null | undefined, now = new Date()): number | null {
  if (!value) return null;
  return Math.round((Date.parse(indiaDayKey(new Date(value))) - Date.parse(indiaDayKey(now))) / DAY);
}

export function paperWarnings(vehicle: any, now = new Date()): Array<{ key: string; label: string; till: Date; expired: boolean; text: string }> {
  return PAPERS.flatMap((paper) => {
    const till = vehicle?.[paper.field];
    const days = daysUntil(till, now);
    if (days === null || days > PAPER_DAYS) return [];
    const text = days < 0 ? `${paper.label} ran out ${days === -1 ? 'yesterday' : `${-days} days ago`}` : days === 0 ? `${paper.label} runs out today` : `${paper.label} runs out in ${days} day${days === 1 ? '' : 's'}`;
    return [{ key: paper.key, label: paper.label, till, expired: days < 0, text }];
  });
}

export type Masters = { vehicles: any[]; transporters: any[]; vehicleOf: (row: any) => any | null; transporterOf: (row: any) => any | null };

/** Every master at once (a shop has some hundreds at most), with the two ways a load or slip finds its own. */
export async function loadMasters(db: any): Promise<Masters> {
  const [vehicles, transporters]: any[][] = await Promise.all([db.vehicle.findMany({ orderBy: { displayNumber: 'asc' } }), db.transporter.findMany({ orderBy: { name: 'asc' } })]);
  const vehicleById = new Map(vehicles.map((row) => [row.id, row]));
  const vehicleByNumber = new Map(vehicles.map((row) => [row.number, row]));
  const transporterById = new Map(transporters.map((row) => [row.id, row]));
  const transporterByName = new Map(transporters.map((row) => [nameKey(row.name), row]));
  return {
    vehicles, transporters,
    vehicleOf: (row) => vehicleById.get(row?.vehicleId) || vehicleByNumber.get(vehicleKey(row?.vehicleNumber)) || null,
    transporterOf: (row) => transporterById.get(row?.transporterId) || transporterByName.get(nameKey(row?.transporterName)) || null,
  };
}

export function findTransporterByName(db: any, name: unknown) {
  return clean(name) ? db.transporter.findFirst({ where: { name: { equals: clean(name), mode: 'insensitive' } } }) : null;
}

/** The transporter of that name, saved now when it is new. */
export async function transporterByNameTx(tx: any, name: unknown, actorUserId: string) {
  const text = clean(name).slice(0, 80);
  if (text.length < 2) throw new BadRequestException("Enter the transporter's name.");
  const found = await findTransporterByName(tx, text);
  if (found) return found;
  const row = await tx.transporter.create({ data: { id: ulid(), name: text, createdBy: actorUserId, updatedAt: new Date() } });
  await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'transporter.create', entityType: 'Transporter', entityId: row.id, summary: `Saved transporter ${text}`, metadata: { after: { name: text } } } });
  return row;
}

/** Ties a load to the saved vehicle and transporter its text names. `save` keeps a vehicle nobody saved yet. */
export async function linkMastersTx(tx: any, load: { transportMode: string; vehicleNumber?: string | null; transporterName?: string | null; driverName?: string | null; driverPhone?: string | null }, save: { vehicle: boolean; vehicleType?: string | null }, actorUserId: string) {
  if (load.transportMode === 'self_pickup') return { vehicleId: null, transporterId: null };
  const number = vehicleKey(load.vehicleNumber);
  let vehicle = number ? await tx.vehicle.findUnique({ where: { number } }) : null;
  const hired = load.transportMode === 'transporter';
  let transporter = hired ? await findTransporterByName(tx, load.transporterName) : null;
  if (save.vehicle && number && !vehicle) {
    if (hired && !transporter) transporter = await transporterByNameTx(tx, load.transporterName, actorUserId);
    vehicle = await tx.vehicle.create({ data: {
      id: ulid(), number, displayNumber: clean(load.vehicleNumber).toUpperCase(), own: !hired, transporterId: transporter?.id || null, vehicleType: clean(save.vehicleType).slice(0, 40) || VEHICLE_TYPES[0],
      driverName: clean(load.driverName) || null, driverPhone: clean(load.driverPhone) || null, createdBy: actorUserId, updatedAt: new Date(),
    } });
    await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'vehicle.create', entityType: 'Vehicle', entityId: vehicle.id, summary: `Saved vehicle ${vehicle.displayNumber}`, metadata: { from: 'dispatch_load' } } });
  }
  return { vehicleId: vehicle?.id || null, transporterId: transporter?.id || null };
}
