import Link from 'next/link';
import { BarChart3, Building2, CreditCard, Home, Mail, Package, Server, Settings, Tag, Users, Wallet } from 'lucide-react';
import { AccountMenu } from '@/components/layout/AccountMenu';
import { PlatformMark } from '@/components/layout/PlatformMark';
import { SideNav } from '@/components/layout/SideNav';
import { officeLeaguesFor } from '@/lib/auth/office';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { platformName } from '@/lib/commerce/settings';

export const metadata = { title: { default: 'Platform console', template: '%s · Platform console' }, robots: { index: false } };

export default async function AdminLayout({ children }: LayoutProps<'/admin'>) {
  const viewer = await requirePlatformAdmin();
  const office = await officeLeaguesFor(viewer);
  const header = (
    <Link href="/admin" className="flex items-center gap-2.5">
      <PlatformMark size={28} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-bold text-slate-900">{await platformName()}</span>
        <span className="block text-xs text-slate-500">Platform console</span>
      </span>
    </Link>
  );
  return (
    <div className="min-h-dvh bg-slate-50 lg:flex">
      <SideNav
        header={header}
        groups={[
          { items: [{ href: '/admin', label: 'Dashboard', icon: <Home />, exact: true }] },
          { label: 'Leagues', items: [
            { href: '/admin/leagues', label: 'Leagues', icon: <Building2 /> },
            { href: '/admin/plans', label: 'League plans', icon: <Wallet /> },
            { href: '/admin/users', label: 'People & roles', icon: <Users /> },
          ] },
          { label: 'Store', items: [
            { href: '/admin/packages', label: 'Packages', icon: <Package /> },
            { href: '/admin/promo-codes', label: 'Promo codes', icon: <Tag /> },
            { href: '/admin/sales', label: 'Sales & subscribers', icon: <CreditCard /> },
            { href: '/admin/revenue', label: 'Revenue share', icon: <BarChart3 /> },
          ] },
          { label: 'Platform', items: [
            { href: '/admin/email', label: 'Email', icon: <Mail /> },
            { href: '/admin/system', label: 'System', icon: <Server /> },
            { href: '/admin/settings', label: 'Settings', icon: <Settings /> },
          ] },
        ]}
        footer={<Link href="/" className="block rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100">← Back to the site</Link>}
      />
      <div className="min-w-0 flex-1">
        <div className="hidden h-16 items-center justify-end border-b border-slate-200 bg-white px-6 lg:flex">
          <AccountMenu viewer={viewer} officeLeagues={office} tone="light" />
        </div>
        <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8">{children}</div>
      </div>
    </div>
  );
}
