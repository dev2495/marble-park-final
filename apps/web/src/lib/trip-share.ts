// The driver's stops as a WhatsApp message. Like every message here it is only opened, filled in, on the
// person's own phone; they press send. It never holds a price, a freight or the money to collect.

export type TripStop = { number: number; customerName: string; phone?: string | null; address?: string | null; area?: string | null; slips: Array<{ challanNumber: string }> };
export type TripFacts = { loadNumber: string; vehicleNumber?: string | null; driverName?: string | null; stops: TripStop[] };

export function tripMessage(trip: TripFacts) {
  return [
    `Trip ${trip.loadNumber}${trip.vehicleNumber ? `, ${trip.vehicleNumber}` : ''}`,
    ...trip.stops.flatMap((stop) => [
      '',
      `${stop.number}. ${stop.customerName}`,
      ...(stop.phone ? [`Phone: ${stop.phone}`] : []),
      ...(stop.address || stop.area ? [`Address: ${[stop.address, stop.area && !String(stop.address || '').toLowerCase().includes(String(stop.area).toLowerCase()) ? stop.area : ''].filter(Boolean).join(', ')}`] : []),
      `Slip: ${stop.slips.map((slip) => slip.challanNumber).join(', ')}`,
    ]),
    '',
    'Please bring back the signed slips.',
    'Marble Park',
  ].join('\n');
}

/** WhatsApp to the driver when the number is known, else it asks whom to send it to. */
export function driverWhatsapp(phone: string | null | undefined, text: string) {
  const digits = String(phone || '').replace(/\D/g, '').replace(/^0+/, '');
  const number = digits.length === 10 ? `91${digits}` : digits.length >= 12 ? digits : '';
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}
