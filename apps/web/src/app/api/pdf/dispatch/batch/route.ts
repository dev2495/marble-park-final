import { NextRequest, NextResponse } from 'next/server';
import { servePdf } from '@/lib/pdf-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Several dispatch slips in one PDF, one after another: /api/pdf/dispatch/batch?ids=a,b,c */
export async function GET(req: NextRequest) {
  const ids = Array.from(new Set((req.nextUrl.searchParams.get('ids') || '').split(',').map((id) => id.trim()).filter(Boolean)));
  if (!ids.length || ids.length > 60 || ids.some((id) => !/^[\w-]{1,64}$/.test(id))) {
    return NextResponse.json({ error: 'Choose between 1 and 60 slips to print.' }, { status: 400 });
  }
  return servePdf({
    id: ids.join(','),
    request: req,
    scriptName: 'render-dispatch-slip-pdf.cjs',
    filename: 'Dispatch_Slips.pdf',
    action: 'GenerateDispatchSlipsPdf',
    errorMessage: 'The slips could not be printed. Try again.',
    includeApiUrl: true,
  });
}
