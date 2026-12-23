import { NextRequest } from 'next/server';
import { servePdf } from '@/lib/pdf-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Receipt and slip of one counter sale on one page. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return servePdf({ id, request: req, scriptName: 'render-counter-sale-pdf.cjs', filename: `Counter_Sale_${id}.pdf`, action: 'GenerateCounterSalePdf', errorMessage: 'The receipt could not be printed. Try again.', includeApiUrl: true });
}
