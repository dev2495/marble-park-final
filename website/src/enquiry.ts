// The enquiry form: four short things, sent straight to the showroom's own
// system. If the line is down, what was typed is not lost: it can go by WhatsApp.
const WHATSAPP = '919427119271';
let product = '';

/** Remember the product the visitor was looking at when they pressed "Ask about this". */
export function askAbout(title: string) {
  product = title.trim().slice(0, 120);
  const chip = document.querySelector<HTMLElement>('#enquiry-product');
  if (!chip) return;
  chip.hidden = !product;
  chip.querySelector('b')!.textContent = product;
}

const digits = (value: string) => {
  const only = value.replace(/\D/g, '');
  return only.length > 10 ? only.replace(/^(0091|91|0)(?=[6-9]\d{9}$)/, '') : only;
};

export function startEnquiry(form: HTMLFormElement | null) {
  if (!form) return;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const problem = form.querySelector<HTMLElement>('.enquiry__problem')!;
  const done = document.querySelector<HTMLElement>('#enquiry-done')!;

  form.querySelector('#enquiry-product button')?.addEventListener('click', () => { askAbout(''); field('name').focus(); });

  const complain = (name: string, message: string) => {
    const input = field(name);
    const note = form.querySelector<HTMLElement>(`#${name}-error`)!;
    note.textContent = message;
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    return Boolean(message);
  };
  const checks: Record<string, () => string> = {
    name: () => (field('name').value.trim().length < 2 ? 'Please tell us your name.' : ''),
    mobile: () => (/^[6-9]\d{9}$/.test(digits(field('mobile').value)) ? '' : 'Please enter a 10-digit mobile number.'),
  };
  for (const name of Object.keys(checks)) {
    // Only speak up once they have left the field; clear it as soon as it is right.
    field(name).addEventListener('blur', () => { if (field(name).value) complain(name, checks[name]()); });
    field(name).addEventListener('input', () => { if (field(name).getAttribute('aria-invalid') === 'true' && !checks[name]()) complain(name, ''); });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    problem.hidden = true;
    const wrong = Object.keys(checks).filter((name) => complain(name, checks[name]()));
    if (wrong.length) {
      field(wrong[0]).focus({ preventScroll: true });
      field(wrong[0]).closest('.field')!.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    const data = new FormData(form);
    const needs = data.getAll('needs').map(String);
    const query = new URLSearchParams(location.search);
    const enquiry = {
      name: String(data.get('name')).trim(),
      mobile: digits(String(data.get('mobile'))),
      city: String(data.get('city') || '').trim(),
      needs,
      note: String(data.get('note') || '').trim(),
      prefer: String(data.get('prefer') || 'call'),
      product,
      page: location.pathname,
      campaign: (query.get('utm_campaign') || query.get('utm_source') || '').slice(0, 80),
      hp_ref: String(data.get('hp_ref') || ''),
    };
    button.disabled = true;
    button.textContent = 'Sending';
    const line = new AbortController();
    const patience = window.setTimeout(() => line.abort(), 15000);
    try {
      const reply = await fetch('/api/website/enquiry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(enquiry), signal: line.signal,
      });
      const body = await reply.json().catch(() => ({}));
      if (reply.status === 400 && body.error) throw new Error(body.error);
      if (!reply.ok || !body.ok) throw new Error(reply.status === 429 ? 'We are getting many messages just now. Please try again in a few minutes.' : '');
      done.querySelector('b')!.textContent = enquiry.name.split(/\s+/)[0];
      done.querySelector('span')!.textContent = enquiry.prefer === 'whatsapp' ? 'message you on WhatsApp' : 'call you';
      form.hidden = true;
      done.hidden = false;
      done.focus({ preventScroll: true });
      done.scrollIntoView({ block: 'center' });
    } catch (failure) {
      const said = failure instanceof Error && failure.name === 'Error' ? failure.message : '';
      const text = [`Hello Marble Park, this is ${enquiry.name}${enquiry.city ? ` from ${enquiry.city}` : ''} (${enquiry.mobile}).`, needs.length ? `I am looking for: ${needs.join(', ')}.` : '', product ? `Product: ${product}.` : '', enquiry.note].filter(Boolean).join(' ');
      problem.querySelector('span')!.textContent = said || 'This could not be sent just now. Your details are still here.';
      problem.querySelector('a')!.setAttribute('href', `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(text)}`);
      problem.hidden = false;
      problem.focus();
    } finally {
      window.clearTimeout(patience);
      button.disabled = false;
      button.textContent = 'Send to the showroom';
    }
  });
}
