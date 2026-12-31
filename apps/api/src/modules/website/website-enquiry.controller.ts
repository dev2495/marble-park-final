import { Body, Controller, HttpCode, HttpException, HttpStatus, Post, Req } from '@nestjs/common';
import { WebsiteEnquiriesService } from './website-enquiries.service';

const WINDOW_MS = 10 * 60 * 1000;
const PER_ADDRESS = 6;
// A showroom's site does not get this many real enquiries in ten minutes; a flood does.
const ALTOGETHER = 120;
const hits = new Map<string, { count: number; resetAt: number }>();

function within(key: string, limit: number, add = 1) {
  const now = Date.now();
  if (hits.size > 5000) for (const [old, hit] of hits) if (hit.resetAt <= now) hits.delete(old);
  const hit = hits.get(key);
  if (!hit || hit.resetAt <= now) {
    hits.set(key, { count: add, resetAt: now + WINDOW_MS });
    return true;
  }
  hit.count += add;
  return hit.count <= limit;
}

/** The enquiry form on www.marblepark.in. Caddy passes this one address through from the website. */
@Controller('api/website')
export class WebsiteEnquiryController {
  constructor(private readonly enquiries: WebsiteEnquiriesService) {}

  @Post('enquiry')
  @HttpCode(200)
  async receive(@Body() body: any, @Req() req: any) {
    const address = String(req.ip || req.socket?.remoteAddress || 'unknown');
    if (!within(`ip:${address}`, PER_ADDRESS) || !within('all', ALTOGETHER - 1, 0)) {
      throw new HttpException({ error: 'Too many messages in a few minutes. Please try again shortly.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const problem = await this.enquiries.receive(body && typeof body === 'object' ? body : {});
    if (problem) throw new HttpException({ error: problem }, HttpStatus.BAD_REQUEST);
    // Only enquiries that were taken count toward the shared limit, so bad posts cannot shut the form.
    within('all', ALTOGETHER);
    return { ok: true };
  }
}
