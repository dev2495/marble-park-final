import { BadRequestException } from '@nestjs/common';
import * as path from 'path';
import { getSessionUser } from '../auth/session-context';

/** Signed slips and delivery photos show customers' names and homes, so they open only for signed-in staff. */
export const DELIVERY_PHOTO_FOLDER = 'delivery-photos';
const NAME = /^[0-9A-Z]{26}\.(jpg|jpeg|png|webp)$/i;
const OLD_PATH = '/catalogue-images/manual/';
const NEW_PATH = '/api/document-vault/delivery/';

export const deliveryPhotoUrl = (name: string) => `${NEW_PATH}${name}`;

/** The address saved with a delivery must be one of our own uploads, never a link typed by hand. */
export function ownDeliveryPhoto(value: unknown): string | null {
  const url = String(value || '').trim();
  if (!url) return null;
  const folder = [NEW_PATH, OLD_PATH].find((start) => url.startsWith(start));
  if (!folder || !NAME.test(url.slice(folder.length))) throw new BadRequestException('Upload the delivery photo again.');
  return url;
}

async function signedIn(prisma: any, req: any) {
  try { return Boolean(await getSessionUser(prisma, { req } as any)); } catch { return false; }
}

/** GET /api/document-vault/delivery/<name> */
export function serveDeliveryPhoto(prisma: any, root: string) {
  return async (req: any, res: any) => {
    const name = String(req.params.name || '');
    if (!NAME.test(name)) return res.status(404).end();
    if (!await signedIn(prisma, req)) return res.status(401).send('Sign in to see this photo.');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(name, { root: path.join(root, DELIVERY_PHOTO_FOLDER), dotfiles: 'deny', cacheControl: false }, (error: any) => {
      if (error && !res.headersSent) res.status(404).end();
    });
  };
}

/** Photos taken before this change lie among the product pictures. Their addresses stay, but now ask for a sign-in too. */
export function guardOldDeliveryPhotos(prisma: any) {
  let known: Promise<Set<string>> | null = null;
  const load = async () => {
    const rows: Array<{ url: string }> = await prisma.$queryRaw`
      SELECT "proof"->>'proofUrl' AS url FROM "DispatchChallan" WHERE "proof"->>'proofUrl' LIKE '/catalogue-images/manual/%'
      UNION SELECT "proofUrl" FROM "DeliveryProof" WHERE "proofUrl" LIKE '/catalogue-images/manual/%'`;
    return new Set(rows.map((row) => row.url.slice(OLD_PATH.length)));
  };
  return async (req: any, res: any, next: () => void) => {
    let name: string;
    try { name = path.basename(decodeURIComponent(req.path)); } catch { return res.status(404).end(); }
    known ??= load().catch(() => { known = null; return null as any; });
    const names = await known;
    if (names && !names.has(name)) return next();
    if (names && await signedIn(prisma, req)) { res.setHeader('Cache-Control', 'private, no-store'); return next(); }
    return res.status(names ? 401 : 503).end();
  };
}
