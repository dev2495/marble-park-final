/** One formatter for the whole app: building a new one for each date took more than half of a long report (Dec 2026). */
const INDIA_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The India calendar day of a moment, as YYYY-MM-DD. */
export const indiaCalendarDay = (value: Date | number): string => INDIA_DAY.format(value);
