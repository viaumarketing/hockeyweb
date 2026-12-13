'use client';
import { Button } from '@/components/ui/Button';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto flex min-h-[70dvh] max-w-lg flex-col items-center justify-center px-6 text-center">
      <h1 className="font-display text-3xl font-extrabold uppercase">Something went wrong</h1>
      <p className="mt-2 text-slate-600">The page couldn&apos;t be shown. Try again in a moment.</p>
      {error.digest && <p className="mt-2 font-mono text-xs text-slate-400">Reference {error.digest}</p>}
      <Button className="mt-6" onClick={() => reset()}>Try again</Button>
    </main>
  );
}
