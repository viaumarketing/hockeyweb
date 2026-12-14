// The season picker of a page's filter row.
import type { Translator } from '@/lib/i18n';
import type { SeasonRow } from '@/lib/leagues';
import { siteText } from '@/lib/site/language';
import { AutoSelect } from './AutoSelect';

export async function SeasonSelect({ seasons, value, t: given }: { seasons: Pick<SeasonRow, 'id' | 'name'>[]; value: number | null | undefined; t?: Translator }) {
  if (seasons.length < 2) return null;
  const t = await siteText(given);
  return (
    <AutoSelect key={value ?? 'none'} label={t('Season')} name="season" defaultValue={value != null ? String(value) : ''}>
      {seasons.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
    </AutoSelect>
  );
}

/** Social links as labelled links (Facebook, Instagram...). */
export const SOCIAL_LABEL: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', x: 'X', youtube: 'YouTube', tiktok: 'TikTok' };
