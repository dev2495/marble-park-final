import type { Metadata } from 'next';
import './globals.css';
import './kit.css';
import './theme-status.css';
import { Providers } from './providers';
import { AskHost } from '@/components/ui/ask';

export const metadata: Metadata = {
  // Server pages can export `metadata.title = 'Quotes'` and get
  // "Quotes | Marble Park". Dashboard pages are client pages: the dashboard
  // layout sets document.title from the menu entry (useDocumentTitle).
  title: {
    default: 'Marble Park | Premium Bath Solutions',
    template: '%s | Marble Park',
  },
  description: 'Marble Park - Premium Bath Solutions CRM & Inventory Management',
  icons: {
    icon: '/brand/marble-park-logo-square.png',
    shortcut: '/brand/marble-park-logo-square.png',
  },
};

/**
 * Inline theme bootstrap. Runs *before* the body renders so the saved
 * preference is applied without a flash of light-content on dark-mode page
 * loads. Reads `mp_theme` from localStorage (`light` | `dark` | `system`)
 * and adds `.dark` to <html> when appropriate.
 */
const THEME_INIT = `
(function(){
  try {
    var html = document.documentElement;
    html.classList.add('preload');
    var m = localStorage.getItem('mp_theme') || 'system';
    var dark = m === 'dark' || (m === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) html.classList.add('dark');
    // Strip 'preload' on the next animation frame — it disables the global
    // color/border transition just long enough for the initial paint to
    // finish with the right tokens, so the page never animates *in* from
    // light to dark on first load.
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { html.classList.remove('preload'); });
    });
  } catch (e) {}
})();
`.trim();

/** Loaded from the page head: inside globals.css it would sit after Tailwind's rules, where browsers ignore it. */
const FONTS = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Fraunces:opsz,wght@9..144,500;9..144,700;9..144,900&family=JetBrains+Mono:wght@400;500;600&display=swap';

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={FONTS} />
      </head>
      <body className="font-sans antialiased">
        <Providers>{children}<AskHost /></Providers>
      </body>
    </html>
  );
}
