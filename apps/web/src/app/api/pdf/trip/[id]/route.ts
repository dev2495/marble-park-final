import { NextRequest, NextResponse } from 'next/server';
import { servePdf } from '@/lib/pdf-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The driver's page for one trip: stops in order and their goods. No money on it. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[\w-]{1,64}$/.test(id)) return NextResponse.json({ error: 'Trip not found.' }, { status: 404 });
  return servePdf({ id, request: req, scriptName: 'render-trip-sheet-pdf.cjs', filename: `Trip_Sheet_${id}.pdf`, action: 'GenerateTripSheetPdf', errorMessage: 'The trip sheet could not be made. Try again.', includeApiUrl: true });
}
