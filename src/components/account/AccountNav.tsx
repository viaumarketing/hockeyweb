'use client';
// The account pages' tabs. Packages & passes is the store's page (commerce module).
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { TabLinks } from '@/components/ui/Tabs';

const TABS = [
  { href: '/account', label: 'Profile', exact: true },
  { href: '/account/following', label: 'Following & alerts' },
  { href: '/account/purchases', label: 'Packages & passes' },
  { href: '/account/security', label: 'Sign-in & security' },
];

export function AccountNav() {
  const path = usePathname() || '';
  const box = useRef<HTMLDivElement>(null);

  // On a phone the tabs scroll sideways: bring the open one into view.
  useEffect(() => {
    const nav = box.current?.querySelector('nav');
    const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !tab || nav.scrollWidth <= nav.clientWidth) return;
    const n = nav.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    nav.scrollLeft += t.left - n.left - (n.width - t.width) / 2;
  }, [path]);

  return (
    <div ref={box}>
      <TabLinks
        items={TABS.map(t => ({ href: t.href, label: t.label, active: t.exact ? path === t.href : path === t.href || path.startsWith(`${t.href}/`) }))}
      />
    </div>
  );
}
