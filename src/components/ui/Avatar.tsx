import { mediaUrl } from '@/lib/storage-url';
import { cx } from '@/lib/cx';
import { initials } from '@/lib/text';

export function Avatar({ name, photoKey, size = 40, className }: { name: string; photoKey?: string | null; size?: number; className?: string }) {
  const url = mediaUrl(photoKey);
  const words = name.trim().split(/\s+/);
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" width={size} height={size} loading="lazy" className={cx('shrink-0 rounded-full bg-slate-200 object-cover', className)} style={{ width: size, height: size }} />
  ) : (
    <span
      aria-hidden
      className={cx('inline-flex shrink-0 items-center justify-center rounded-full bg-slate-200 font-semibold text-slate-600', className)}
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.38) }}
    >
      {initials(words[0], words.length > 1 ? words[words.length - 1] : '')}
    </span>
  );
}
