'use client';
// "Score bar for your stream", in the office (a game's page and a camera's): the address of the
// overlay page to copy into OBS or vMix, with where the bar goes and whether it shows the shots.
import { ExternalLink } from 'lucide-react';
import { useId, useState } from 'react';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Checkbox, Field, Input, Select } from '@/components/ui/Field';
import { CopyButton } from '../CopyButton';
import { POSITION_LABEL, POSITIONS, readPosition, withOptions, type Position } from './logic';

export function ScoreBarBox({ address, subtitle }: { address: string; subtitle?: string }) {
  const id = useId();
  const [pos, setPos] = useState<Position>('top-left');
  const [shots, setShots] = useState(false);
  const url = withOptions(address, { pos, shots });
  return (
    <Card>
      <CardHeader title="Score bar for your stream" subtitle={subtitle} />
      <CardBody className="space-y-3">
        <Field label="Where it goes" htmlFor={`${id}-pos`}>
          <Select id={`${id}-pos`} value={pos} onChange={e => setPos(readPosition(e.target.value))}>
            {POSITIONS.map(p => <option key={p} value={p}>{POSITION_LABEL[p]}</option>)}
          </Select>
        </Field>
        <Checkbox label="Show shots on goal" checked={shots} onChange={e => setShots(e.target.checked)} />
        <Field label="Address" htmlFor={`${id}-url`}>
          <div className="flex items-center gap-2">
            <Input id={`${id}-url`} readOnly value={url} onFocus={e => e.currentTarget.select()} className="min-w-0 font-mono text-xs" />
            <CopyButton value={url} />
          </div>
        </Field>
        <p className="text-sm text-slate-600">In OBS or vMix, add a browser source with this address at 1920×1080: only the bar shows, the rest is transparent.</p>
        <a href={url} target="_blank" rel="noopener" className="link inline-flex items-center gap-1 text-sm">
          Preview the bar <ExternalLink className="size-3.5" aria-hidden /><span className="sr-only">(opens in a new tab)</span>
        </a>
      </CardBody>
    </Card>
  );
}
