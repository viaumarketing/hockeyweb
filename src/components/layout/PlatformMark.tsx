import { BRAND } from '@/lib/brand';

/** The platform's mark: the Sportnex app icon (it brings its own black tile, so it sits on any background). */
export function PlatformMark({ size = 30, className, lazy = false }: { size?: number; className?: string; lazy?: boolean }) {
  return <img src={BRAND.icon} alt="" width={size} height={size} loading={lazy ? 'lazy' : undefined} className={className} />;
}
