import { describe, expect, it } from 'vitest';
import { readInvite } from '@/lib/people/invites';

describe('readInvite', () => {
  it('reads a role invitation', () => {
    expect(readInvite({ leagueId: 3, role: 'editor', teamId: 9, invitedBy: '7', invitedByName: 'Dana' }))
      .toEqual({ leagueId: 3, role: 'editor', teamId: null, invitedBy: 7, invitedByName: 'Dana' });
    expect(readInvite({ leagueId: 3, role: 'team', teamId: '9' })).toMatchObject({ role: 'team', teamId: 9 });
  });

  it('refuses anything else', () => {
    expect(readInvite(null)).toBeNull();
    expect(readInvite('editor')).toBeNull();
    expect(readInvite({ leagueId: 0, role: 'editor' })).toBeNull();
    expect(readInvite({ leagueId: 3, role: 'owner' })).toBeNull();
    // a team manager needs a team
    expect(readInvite({ leagueId: 3, role: 'team' })).toBeNull();
    expect(readInvite({ leagueId: 3, role: 'team', teamId: -2 })).toBeNull();
  });
});
