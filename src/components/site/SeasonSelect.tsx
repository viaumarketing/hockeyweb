// The season picker of a page's filter row.
import type { SeasonRow } from '@/lib/leagues';
import { AutoSelect } from './AutoSelect';

export function SeasonSelect({ seasons, value }: { seasons: Pick<SeasonRow, 'id' | 'name'>[]; value: number | null | undefined }) {
  if (seasons.length < 2) return null;
  return (
    <AutoSelect key={value ?? 'none'} label="Season" name="season" defaultValue={value != null ? String(value) : ''}>
      {seasons.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
    </AutoSelect>
  );
}

/** Social links as labelled links (Facebook, Instagram...). */
export const SOCIAL_LABEL: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', x: 'X', youtube: 'YouTube', tiktok: 'TikTok' };
