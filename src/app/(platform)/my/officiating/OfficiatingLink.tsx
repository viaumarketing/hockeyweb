// On My Hockey, for someone whose account is linked to officials: their next game and the way to
// My officiating. Nothing for everyone else.
import { Whistle } from 'lucide-react';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { formatDay, formatTime } from '@/lib/dates';
import { roleName } from '@/lib/office/crews';
import { myOfficials, myUpcoming } from '@/lib/office/officials';
import { Section } from '../parts';

export async function OfficiatingLink({ userId }: { userId: number }) {
  const mine = await myOfficials(userId);
  if (!mine.length) return null;
  const [next] = await myUpcoming(mine, 1);
  return (
    <Section id="officiating" title="Officiating" icon={<Whistle />}>
      <Card>
        <CardBody className="space-y-3 text-sm">
          {next ? (
            <p className="text-slate-600">
              Your next game: <span className="font-semibold text-slate-900">{next.away.name} at {next.home.name}</span>, {formatDay(next.date)} · {formatTime(next.time)}, {roleName(next.role).toLowerCase()}.
            </p>
          ) : (
            <p className="text-slate-600">No games assigned to you right now.</p>
          )}
          <ButtonLink href="/my/officiating" size="sm">Your games, days away and pay</ButtonLink>
        </CardBody>
      </Card>
    </Section>
  );
}
