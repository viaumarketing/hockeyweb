// The zip writer behind the league's data download, its CSV cells, and the two-step rule's pieces.
import { describe, expect, it } from 'vitest';
import { LEAGUE_TWO_STEP, leagueTwoStep, ruleCovers } from '@/lib/accounts/twostep-rule';
import { twoStepOffList } from '@/lib/accounts/lockout';
import { csvCell, partWhere } from '@/lib/office/league-export';
import { crc32, zipStream } from '@/lib/office/zip';
import { unzip } from '../helpers/unzip';

const collect = async (it: AsyncIterable<Buffer>) => {
  const parts: Buffer[] = [];
  for await (const b of it) parts.push(b);
  return Buffer.concat(parts);
};

describe('zipStream', () => {
  it('writes files piece by piece that read back whole', async () => {
    async function* rows() {
      for (let i = 0; i < 200; i++) yield `${i},Équipe ${i},"a, b"\r\n`.repeat(40);
    }
    const zip = await collect(zipStream([
      { name: 'teams.csv', data: rows() },
      { name: 'empty.csv', data: [] },
      { name: 'notes/ünïcode.txt', data: ['one ', new TextEncoder().encode('two')] },
    ], new Date('2026-12-13T10:20:30Z')));
    const files = unzip(zip);
    expect([...files.keys()]).toEqual(['teams.csv', 'empty.csv', 'notes/ünïcode.txt']);
    expect(files.get('teams.csv')!.toString('utf8')).toBe(Array.from({ length: 200 }, (_, i) => `${i},Équipe ${i},"a, b"\r\n`.repeat(40)).join(''));
    expect(files.get('empty.csv')!.length).toBe(0);
    expect(files.get('notes/ünïcode.txt')!.toString('utf8')).toBe('one two');
    expect(zip.length).toBeLessThan(files.get('teams.csv')!.length / 4);
  });

  it('computes CRC-32 like everyone else', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(crc32(Buffer.from('6789'), crc32(Buffer.from('12345')))).toBe(0xcbf43926);
  });
});

describe('league data copy', () => {
  it('writes cells spreadsheets read safely, keeping numbers', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell('-3')).toBe('-3');
    expect(csvCell('=SUM(A1)')).toBe('\'=SUM(A1)');
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell(new Date('2026-01-02T03:04:05Z'))).toBe('2026-01-02T03:04:05.000Z');
    expect(csvCell({ a: [1, 2] })).toBe('"{""a"":[1,2]}"');
    expect(csvCell(true)).toBe('true');
  });

  it('finds a table’s rows by the league’s id or through its parent', () => {
    expect(partWhere({ table: 'games' })).toBe('"league_id" = $1');
    expect(partWhere({ table: 'packages', key: 'owner_league_id' })).toBe('"owner_league_id" = $1');
    expect(partWhere({ table: 'trade_items', fk: 'trade_id', parent: 'trades' })).toBe('"trade_id" in (select id from "trades" where "league_id" = $1)');
  });
});

describe('two-step rules', () => {
  it('reads a league’s rule and who it covers', () => {
    expect(leagueTwoStep({ twoStepRequired: 'admin' })).toBe('admin');
    expect(leagueTwoStep({ twoStepRequired: 'all' })).toBe('all');
    expect(leagueTwoStep({ twoStepRequired: 'yes' })).toBeNull();
    expect(leagueTwoStep(null)).toBeNull();
    expect(ruleCovers('admin', ['team', 'admin'])).toBe(true);
    expect(ruleCovers('admin', ['scorekeeper'])).toBe(false);
    expect(ruleCovers('all', ['editor'])).toBe(true);
    expect(ruleCovers('all', [])).toBe(false);
    expect(ruleCovers(null, ['admin'])).toBe(false);
    expect(Object.keys(LEAGUE_TWO_STEP)).toEqual(['off', 'admin', 'all']);
  });

  it('reads TWO_STEP_OFF as one address or a list', () => {
    expect(twoStepOffList(undefined)).toEqual([]);
    expect(twoStepOffList('  Owner@Example.com ')).toEqual(['owner@example.com']);
    expect(twoStepOffList('b@example.com, a@example.com;a@example.com nonsense')).toEqual(['a@example.com', 'b@example.com']);
  });
});
