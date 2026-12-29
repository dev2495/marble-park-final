import { NextRequest, NextResponse } from 'next/server';
import { servePdf } from '@/lib/pdf-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Management reports as PDF: sales-audit or commission, with the page's filters in the address. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!['sales-audit', 'commission'].includes(id)) return NextResponse.json({ error: 'Report not found.' }, { status: 404 });
  return servePdf({ id, request: req, scriptName: 'render-account-report-pdf.cjs', filename: `${id}.pdf`, action: 'GenerateAccountReportPdf', errorMessage: 'The report could not be made. Try again.', includeApiUrl: true });
}
