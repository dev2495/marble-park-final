import { NextRequest } from 'next/server';
import { servePdf } from '@/lib/pdf-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The 7 PM Reserve Sheet: bookings still to be set aside. `?search=` narrows it like the page. No money on it. */
export async function GET(req: NextRequest) {
  return servePdf({ id: 'today', request: req, scriptName: 'render-reserve-sheet-pdf.cjs', filename: 'Reserve_Sheet.pdf', action: 'GenerateReserveSheetPdf', errorMessage: 'The reserve sheet could not be made. Try again.', includeApiUrl: true });
}
