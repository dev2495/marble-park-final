import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { documentNumberFromRendererLog, pdfContentDisposition, pdfDownloadName } from './pdf-filename';
import { QueueFullError, createRenderQueue } from './render-queue';
import { SERVER_API_URL, sessionIsLive } from './server-api';

const MAX_PDF_BYTES = 80 * 1024 * 1024;
const PDF_RENDER_TIMEOUT_MS = 60_000;
const inRenderQueue = createRenderQueue(Number(process.env.PDF_MAX_RUNNING || 3), Number(process.env.PDF_MAX_WAITING || 20));

type RenderPdfInput = {
  id: string;
  request: NextRequest;
  scriptName: string;
  /** Used when the renderer does not announce a document number. */
  filename: string;
  /** Builds the download name from the document number; default `<number>.pdf`. */
  filenameFromNumber?: (safeNumber: string) => string;
  action: string;
  errorMessage: string;
  includeApiUrl?: boolean;
  publicShareToken?: string;
  validationRedirectPath?: string;
  /** Extra environment for the renderer, e.g. the picture-only architect bundle. */
  rendererEnv?: Record<string, string>;
  /** Skip commercial PDF bookkeeping for documents that are not the quotation. */
  skipCommercialRecord?: boolean;
};

function rendererPath(scriptName: string) {
  const candidates = [
    path.join(process.cwd(), 'scripts', scriptName),
    path.join(process.cwd(), '..', '..', 'scripts', scriptName),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`${scriptName} renderer script not found`);
  return found;
}

function requestSessionToken(request: NextRequest) {
  const cookieToken = request.cookies.get('mp_session')?.value?.trim();
  if (cookieToken) return cookieToken;
  const authorization = request.headers.get('authorization') || '';
  return authorization.replace(/^Bearer\s+/i, '').trim();
}

function rendererErrorStatus(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || '');
  if (/login required|session expired|unauthenticated|unauthorized|account is disabled/i.test(message)) return 401;
  if (/not found|restricted|permission required|forbidden/i.test(message)) return 404;
  if (/MRP is required|exceeds MRP|PDF blocked|incomplete pricing|commercial.*not ready/i.test(message)) return 422;
  return 500;
}

function errorCode(status: number) {
  if (status === 401) return 'UNAUTHENTICATED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 422) return 'COMMERCIAL_VALIDATION_FAILED';
  return 'PDF_GENERATION_FAILED';
}

function rendererUserMessage(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error || '');
  const firstLine = raw.split(/\n\s*at\s+/i)[0].replace(/^Error:\s*/i, '').trim();
  if (!firstLine) return 'Complete quote pricing and MRP before generating this document.';
  return firstLine.length > 360 ? `${firstLine.slice(0, 357)}...` : firstLine;
}

async function executeRenderer(input: RenderPdfInput, sessionToken: string) {
  const args = [rendererPath(input.scriptName), input.id, input.request.url];
  if (input.includeApiUrl) args.push(SERVER_API_URL);

  return new Promise<{ buffer: Buffer; documentNumber: string }>((resolve, reject) => {
    execFile(
      process.execPath,
      args,
      {
        encoding: 'buffer',
        maxBuffer: MAX_PDF_BYTES,
        timeout: PDF_RENDER_TIMEOUT_MS,
        env: {
          ...process.env,
          PDF_SESSION_TOKEN: sessionToken,
          PDF_PUBLIC_SHARE_TOKEN: input.publicShareToken || '',
          ...(input.rendererEnv || {}),
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr?.toString().trim() || error.message));
          return;
        }
        const buffer = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
        if (buffer.subarray(0, 4).toString() !== '%PDF') {
          reject(new Error('Renderer returned an invalid PDF payload'));
          return;
        }
        resolve({ buffer, documentNumber: documentNumberFromRendererLog(stderr?.toString() || '') });
      },
    );
  });
}

async function recordCommercialResult(input: RenderPdfInput, sessionToken: string, success: boolean) {
  const entityType = input.scriptName === 'render-quote-pdf.cjs' ? 'Quote'
    : input.scriptName === 'render-sales-order-pdf.cjs' ? 'SalesOrder' : null;
  // Public links cannot mutate private workflow state. Telemetry must never block a valid PDF.
  if (!entityType || !sessionToken || input.publicShareToken || input.skipCommercialRecord) return;
  try {
    const response = await fetch(SERVER_API_URL, {
      method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ query: 'mutation PdfResult($entityType:String!,$id:ID!,$success:Boolean!){recordCommercialPdfResult(entityType:$entityType,id:$id,success:$success)}', variables: { entityType, id: input.id, success } }),
    });
    const result = await response.json();
    if (!response.ok || result.errors?.length) throw new Error('Document result was not recorded');
  } catch {
    console.error(`[${input.action}] PDF_RESULT_RECORD_FAILED`);
  }
}

function refusal(status: number, code: string, error: string, action: string, ref: string) {
  return NextResponse.json({ error, code, action, ref }, {
    status, headers: { 'Cache-Control': 'private, no-store', 'X-Request-Id': ref, ...(status === 503 ? { 'Retry-After': '5' } : {}) },
  });
}

export async function servePdf(input: RenderPdfInput) {
  const requestId = randomUUID();
  const sessionToken = requestSessionToken(input.request);
  // The sign-in is checked before a renderer starts, so a made-up cookie costs the server nothing.
  // A shared link was already checked by its own route.
  let signedIn = Boolean(input.publicShareToken);
  if (!signedIn && sessionToken) {
    try {
      signedIn = await sessionIsLive(sessionToken);
    } catch (error) {
      console.error(`[${input.action}] ref=${requestId} sign-in check failed`, error);
      return refusal(503, 'SERVICE_UNAVAILABLE', 'The server is not answering. Wait a few seconds and try again.', input.action, requestId);
    }
  }
  if (!signedIn) return refusal(401, 'UNAUTHENTICATED', 'Sign in again before opening this document.', input.action, requestId);

  try {
    const { buffer, documentNumber } = await inRenderQueue(() => executeRenderer(input, sessionToken));
    await recordCommercialResult(input, sessionToken, true);
    const disposition = input.request.nextUrl.searchParams.get('download') === '1' ? 'attachment' : 'inline';
    return new NextResponse(buffer as unknown as BodyInit, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': pdfContentDisposition(disposition, pdfDownloadName(documentNumber, input.filename, input.filenameFromNumber)),
        'Content-Length': String(buffer.length),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Request-Id': requestId,
      },
    });
  } catch (error) {
    if (error instanceof QueueFullError) return refusal(503, 'BUSY', error.message, input.action, requestId);
    const status = rendererErrorStatus(error);
    // Pricing has its own actionable rule; auth/not-found errors are not render failures.
    if (status === 500) await recordCommercialResult(input, sessionToken, false);
    console.error(`[${input.action}] ref=${requestId}`, error);
    if (status === 422 && input.validationRedirectPath && input.request.headers.get('accept')?.includes('text/html')) {
      const redirectUrl = new URL(input.validationRedirectPath, input.request.url);
      redirectUrl.searchParams.set('pdfError', 'commercial-pricing');
      const response = NextResponse.redirect(redirectUrl, 303);
      response.headers.set('Cache-Control', 'private, no-store');
      response.headers.set('X-Request-Id', requestId);
      return response;
    }
    return NextResponse.json(
      {
        error: status === 401
          ? 'Your session expired. Sign in again and retry.'
          : status === 422
            ? rendererUserMessage(error)
            : input.errorMessage,
        code: errorCode(status),
        action: input.action,
        ref: requestId,
      },
      { status, headers: { 'Cache-Control': 'private, no-store', 'X-Request-Id': requestId } },
    );
  }
}
