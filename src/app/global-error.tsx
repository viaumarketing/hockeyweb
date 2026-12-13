'use client';

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', display: 'grid', placeItems: 'center', minHeight: '100dvh', margin: 0 }}>
        <div style={{ textAlign: 'center', padding: 24 }}>
          <h1>Something went wrong</h1>
          <p>The site couldn&apos;t load. Try again in a moment.</p>
          <button type="button" onClick={() => reset()} style={{ padding: '8px 16px', marginTop: 12 }}>Try again</button>
        </div>
      </body>
    </html>
  );
}
