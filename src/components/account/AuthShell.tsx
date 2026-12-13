// The frame of the sign-in pages: a title, a short line, the form in a card, links under it.
import type { ReactNode } from 'react';
import { Card, CardBody } from '@/components/ui/Card';

export function AuthShell({ title, subtitle, children, footer, wide = false }: {
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <main className={`mx-auto px-4 py-12 sm:py-20 ${wide ? 'max-w-xl' : 'max-w-md'}`}>
      <h1 className="text-center font-display text-4xl font-extrabold uppercase">{title}</h1>
      {subtitle && <p className="mt-2 text-center text-slate-600">{subtitle}</p>}
      <Card className="mt-8">
        <CardBody className="p-6 sm:p-8">{children}</CardBody>
      </Card>
      {footer && <div className="mt-6 text-center text-sm text-slate-600">{footer}</div>}
    </main>
  );
}

/** A finished step: what happened, and where to go next. */
export function AuthNotice({ icon, title, children, action }: { icon?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="text-center">
      {icon && <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-brand-soft text-brand [&_svg]:size-6">{icon}</div>}
      <h2 className="font-display text-2xl font-bold uppercase">{title}</h2>
      {children && <div className="mt-2 space-y-2 text-sm text-slate-600">{children}</div>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
