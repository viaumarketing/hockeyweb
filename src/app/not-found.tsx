import { ButtonLink } from '@/components/ui/Button';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70dvh] max-w-lg flex-col items-center justify-center px-6 text-center">
      <p className="score text-7xl text-slate-300">404</p>
      <h1 className="mt-4 font-display text-3xl font-extrabold uppercase">Off the ice</h1>
      <p className="mt-2 text-slate-600">This page doesn&apos;t exist, or it has moved.</p>
      <ButtonLink href="/" className="mt-6">Go to the home page</ButtonLink>
    </main>
  );
}
