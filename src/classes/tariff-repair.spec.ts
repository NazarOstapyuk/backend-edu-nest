import type { GroupPackageScope } from './consumption';
import {
  type ReplayPackage,
  type ReplayUsage,
  replayUsages,
} from './tariff-repair';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const pkg = (over: Partial<ReplayPackage> = {}): ReplayPackage => ({
  id: 'piano',
  tariffId: 'tp',
  sessionsTotal: 4,
  usedBefore: 0,
  purchaseDate: day('2026-10-01'),
  expiresAt: null,
  createdAt: new Date('2026-10-01T10:00:00Z'),
  voidedAt: null,
  needsReconciliation: false,
  extensions: [],
  ...over,
});

const usage = (over: Partial<ReplayUsage> = {}): ReplayUsage => ({
  id: 'u1',
  packageId: 'mine',
  groupId: 'gP',
  date: day('2026-10-10'),
  createdAt: new Date('2026-10-10T10:00:00Z'),
  ...over,
});

const scopes = new Map<string, GroupPackageScope>([
  ['gP', { groupId: 'gP', packageTariffId: 'tp', otherTariffIds: ['tm'] }],
  ['gM', { groupId: 'gM', packageTariffId: 'tm', otherTariffIds: ['tp'] }],
  ['gFree', { groupId: 'gFree', packageTariffId: null, otherTariffIds: [] }],
]);

const mine = (over: Partial<ReplayPackage> = {}) =>
  pkg({ id: 'mine', tariffId: 'tm', ...over });

describe('replayUsages', () => {
  it('moves a usage onto a package of the group tariff', () => {
    const r = replayUsages([mine(), pkg()], [usage()], scopes);
    expect(r.target.get('u1')).toBe('piano');
    expect(r.fitsCurrent.get('u1')).toBe(false);
    expect(r.unplaced.size).toBe(0);
  });

  it('replays every usage chronologically and frees room for the right group', () => {
    const r = replayUsages(
      [pkg({ sessionsTotal: 1 }), mine({ sessionsTotal: 1 })],
      [
        usage({ id: 'p1', packageId: 'mine', groupId: 'gP' }),
        usage({
          id: 'm1',
          packageId: 'piano',
          groupId: 'gM',
          date: day('2026-10-11'),
        }),
      ],
      scopes,
    );
    expect(r.target.get('p1')).toBe('piano');
    expect(r.target.get('m1')).toBe('mine');
  });

  it('reshuffles fitting usages when it places more lessons', () => {
    const r = replayUsages(
      [
        pkg({ id: 'a', sessionsTotal: 1, expiresAt: day('2026-10-12') }),
        pkg({ id: 'b', sessionsTotal: 1 }),
        mine(),
      ],
      [
        usage({ id: 'late', packageId: 'mine', date: day('2026-10-11') }),
        usage({ id: 'early', packageId: 'b', date: day('2026-10-05') }),
      ],
      scopes,
    );
    expect(r.target.get('early')).toBe('a');
    expect(r.target.get('late')).toBe('b');
  });

  it('keeps a usage without a fitting package where it is', () => {
    const r = replayUsages(
      [mine(), pkg({ expiresAt: day('2026-10-05') })],
      [usage()],
      scopes,
    );
    expect(r.target.get('u1')).toBe('mine');
    expect(r.unplaced.has('u1')).toBe(true);
  });

  it('a stuck usage keeps its room on the current package', () => {
    const r = replayUsages(
      [mine({ sessionsTotal: 1 }), pkg({ expiresAt: day('2026-10-05') })],
      [
        usage({ id: 'p1', packageId: 'mine', groupId: 'gP' }),
        usage({
          id: 'm1',
          packageId: 'mine',
          groupId: 'gM',
          date: day('2026-10-11'),
        }),
      ],
      scopes,
    );
    expect(r.target.get('p1')).toBe('mine');
    expect(r.target.get('m1')).toBe('mine');
    expect([...r.unplaced]).toEqual(['p1']);
  });

  it('legacy packages fit every group, groups without a tariff take any package', () => {
    const r = replayUsages(
      [pkg({ id: 'legacy', tariffId: null }), mine()],
      [
        usage({ id: 'u1', packageId: 'mine' }),
        usage({ id: 'u2', packageId: 'legacy', groupId: 'gFree' }),
      ],
      scopes,
    );
    expect(r.target.get('u1')).toBe('legacy');
    expect(r.fitsCurrent.get('u2')).toBe(true);
  });

  it('an orphan-tariff package fits only groups that used it', () => {
    const r = replayUsages(
      [pkg({ id: 'old', tariffId: 'orphan' }), pkg({ id: 'p2' })],
      [
        usage({ id: 'u1', packageId: 'old', groupId: 'gP' }),
        usage({ id: 'u2', packageId: 'p2', groupId: 'gM' }),
      ],
      scopes,
    );
    expect(r.fitsCurrent.get('u1')).toBe(true);
    expect(r.fitsCurrent.get('u2')).toBe(false);
    expect(r.unplaced.has('u2')).toBe(true);
  });

  it('ignores voided packages and counts usedBefore', () => {
    const r = replayUsages(
      [
        mine(),
        pkg({ id: 'void', voidedAt: new Date() }),
        pkg({ id: 'used', sessionsTotal: 2, usedBefore: 2 }),
      ],
      [usage()],
      scopes,
    );
    expect(r.unplaced.has('u1')).toBe(true);
  });

  it('a fitting usage that cannot be re-placed stays without being unplaced', () => {
    const r = replayUsages(
      [pkg({ sessionsTotal: 1 }), mine()],
      [
        usage({ id: 'mis', packageId: 'mine', date: day('2026-10-05') }),
        usage({ id: 'fit', packageId: 'piano', date: day('2026-10-10') }),
      ],
      scopes,
    );
    expect(r.fitsCurrent.get('fit')).toBe(true);
    expect(r.target.get('fit')).toBe('piano');
    expect(r.unplaced.has('fit')).toBe(false);
    expect([...r.unplaced]).toEqual(['mis']);
  });
});
