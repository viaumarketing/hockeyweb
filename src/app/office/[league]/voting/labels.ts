// How the office pages of fan voting show a ballot's state.
import type { Tone } from '@/components/ui/Badge';
import type { BallotState } from '@/lib/site/ballots';

export const STATE_TONE: Record<BallotState, Tone> = { draft: 'neutral', scheduled: 'blue', open: 'green', closed: 'amber' };
