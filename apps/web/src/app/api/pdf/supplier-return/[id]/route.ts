import { NextRequest } from 'next/server';
import { servePdf } from '@/lib/pdf-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return servePdf({
    id,
    request: req,
    scriptName: 'render-supplier-return-pdf.cjs',
    filename: `Supplier_Return_${id}.pdf`,
    action: 'GenerateSupplierReturnPdf',
    errorMessage: 'The return note could not be made. Refresh the page and try again.',
    includeApiUrl: true,
  });
}
