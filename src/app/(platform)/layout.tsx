import { PlatformFooter } from '@/components/layout/PlatformFooter';
import { PlatformHeader } from '@/components/layout/PlatformHeader';

export default function PlatformLayout({ children }: LayoutProps<'/'>) {
  return (
    <div className="flex min-h-dvh flex-col">
      <PlatformHeader />
      <div className="flex-1">{children}</div>
      <PlatformFooter />
    </div>
  );
}
