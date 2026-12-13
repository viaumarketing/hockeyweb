// What a package unlocks, as a checklist. With `all`, the features it doesn't have are shown too
// (crossed out), so packages can be compared at a glance.
import { BarChart3, Check, Download, MonitorPlay, Radio, Sparkles, X } from 'lucide-react';
import type { PackageFeature } from '@/db/schema/types';
import { FEATURES } from '@/lib/commerce/catalog';
import { cx } from '@/lib/cx';

const ICONS: Record<PackageFeature, typeof Radio> = {
  live: Radio,
  replays: MonitorPlay,
  premium_stats: BarChart3,
  ad_free: Sparkles,
  downloads: Download,
};

export function FeatureList({ features, all = false, detail = false, tone = 'light', className }: {
  features: PackageFeature[];
  all?: boolean;
  detail?: boolean;
  tone?: 'light' | 'dark';
  className?: string;
}) {
  const list = all ? FEATURES : FEATURES.filter(f => features.includes(f.key));
  return (
    <ul className={cx('space-y-2.5', className)}>
      {list.map(f => {
        const has = features.includes(f.key);
        const Icon = ICONS[f.key] ?? Check;
        return (
          <li key={f.key} className={cx('flex items-start gap-2.5 text-sm', !has && 'opacity-50')}>
            <span
              className={cx(
                'mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full',
                has ? (tone === 'dark' ? 'bg-white/15 text-white' : 'bg-emerald-50 text-emerald-600') : 'bg-slate-100 text-slate-400',
              )}
            >
              {has ? <Icon className="size-3" aria-hidden /> : <X className="size-3" aria-hidden />}
            </span>
            <span>
              <span className={cx('font-medium', !has && 'line-through', tone === 'dark' ? 'text-white' : 'text-slate-800')}>
                {f.label}
                <span className="sr-only">{has ? ' (included)' : ' (not included)'}</span>
              </span>
              {detail && <span className={cx('block', tone === 'dark' ? 'text-white/65' : 'text-slate-500')}>{f.detail}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
