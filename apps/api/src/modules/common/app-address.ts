/** The app's own address from Settings, ready to put before a path. Empty when it is missing or not an address. */
export function appAddress(value: unknown): string {
  const typed = String(value || '').trim();
  if (!typed) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`);
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return '';
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}
