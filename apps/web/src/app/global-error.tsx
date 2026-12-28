'use client';

// Used only when the frame around every page fails, so it brings its own <html> and plain styles.
export default function GlobalError() {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', padding: '4rem 1.5rem', textAlign: 'center', color: '#2b2320', background: '#fff' }}>
        <h1 style={{ fontSize: 22 }}>Marble Park stopped working</h1>
        <p style={{ margin: '12px auto 24px', maxWidth: 420, lineHeight: 1.5 }}>What you saved before is safe. Try again, or close this page and open it once more.</p>
        <button type="button" onClick={() => window.location.reload()} style={{ minHeight: 44, padding: '0 20px', borderRadius: 10, border: 0, background: '#7a3b2e', color: '#fff', fontSize: 16 }}>Try again</button>
      </body>
    </html>
  );
}
