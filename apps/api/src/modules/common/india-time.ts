// Calendar days for filters are India days. The API runs in UTC, so "today" built with setHours(0)
// started at 5:30 am India time and left out orders placed between midnight and 5:30 am (Dec 2026).

const IST_OFFSET_MS = 330 * 60000;
const DAY_MS = 86400000;

/** "2026-12-08" for the India day this instant falls on. */
export function indiaDayKey(date: Date = new Date()): string {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant an India day starts (00:00 IST), for a "YYYY-MM-DD" key or the day an instant falls on. */
export function startOfIndiaDay(day: string | Date = new Date()): Date {
  const key = typeof day === 'string' ? day : indiaDayKey(day);
  return new Date(Date.parse(`${key}T00:00:00.000Z`) - IST_OFFSET_MS);
}

/** The instant the India month this instant falls in starts (00:00 IST on the 1st). */
export function startOfIndiaMonth(now: Date = new Date()): Date {
  return startOfIndiaDay(`${indiaDayKey(now).slice(0, 7)}-01`);
}

/** A "YYYY-MM-DD" key, or null when the text is not a real calendar date. */
export function parseDayKey(value: unknown): string | null {
  const text = String(value ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text ? null : text;
}

/**
 * createdAt filter for a quick range and/or a from-to pair of India days (both ends included).
 * today = since 00:00 IST; week = today and the 6 days before; month = today and the 29 days before
 * ("Last 30 days" in the lists); this_month = since the 1st.
 * Returns null when nothing limits the dates.
 */
export function indiaDateWhere(range?: string | null, from?: unknown, to?: unknown, now: Date = new Date()): { gte?: Date; lt?: Date } | null {
  const where: { gte?: Date; lt?: Date } = {};
  const todayStart = startOfIndiaDay(now);
  if (range === 'today') where.gte = todayStart;
  else if (range === 'week') where.gte = new Date(todayStart.getTime() - 6 * DAY_MS);
  else if (range === 'month') where.gte = new Date(todayStart.getTime() - 29 * DAY_MS);
  else if (range === 'this_month') where.gte = startOfIndiaMonth(now);
  const fromKey = parseDayKey(from);
  const toKey = parseDayKey(to);
  if (fromKey) {
    const start = startOfIndiaDay(fromKey);
    if (!where.gte || start > where.gte) where.gte = start;
  }
  if (toKey) where.lt = new Date(startOfIndiaDay(toKey).getTime() + DAY_MS);
  return where.gte || where.lt ? where : null;
}
