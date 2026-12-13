import { ButtonLink } from '@/components/ui/Button';

export default function Forbidden() {
  return (
    <main className="mx-auto flex min-h-[70dvh] max-w-lg flex-col items-center justify-center px-6 text-center">
      <p className="score text-7xl text-slate-300">403</p>
      <h1 className="mt-4 font-display text-3xl font-extrabold uppercase">Not your bench</h1>
      <p className="mt-2 text-slate-600">Your account doesn&apos;t have access to this page. If you think it should, ask the league&apos;s administrator to add you.</p>
      <div className="mt-6 flex gap-2">
        <ButtonLink href="/account" variant="secondary">Your account</ButtonLink>
        <ButtonLink href="/">Home</ButtonLink>
      </div>
    </main>
  );
}
