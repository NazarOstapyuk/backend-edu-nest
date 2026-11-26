import {
  type RepairPackage,
  type RepairUsage,
  planTariffMoves,
} from './tariff-repair';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const pkg = (over: Partial<RepairPackage> = {}): RepairPackage => ({
  id: 'p1',
  directionId: 'd1',
  tariffId: 't-piano',
  sessionsTotal: 4,
  usedBefore: 0,
  purchaseDate: day('2026-10-01'),
  expiresAt: null,
  createdAt: new Date('2026-10-01T10:00:00Z'),
  voidedAt: null,
  needsReconciliation: false,
  extensions: [],
  usages: [],
  ...over,
});

const usage = (over: Partial<RepairUsage> = {}): RepairUsage => ({
  id: 'u1',
  packageId: 'mine',
  directionId: 'd1',
  packageTariffId: 't-piano',
  date: day('2026-10-10'),
  createdAt: new Date('2026-10-10T10:00:00Z'),
  ...over,
});

const minecraft = (ids: string[]) =>
  pkg({
    id: 'mine',
    tariffId: 't-mine',
    usages: ids.map((id) => ({ id, voidedAt: null })),
  });

describe('planTariffMoves', () => {
  it('moves a usage onto a package of the group tariff', () => {
    const plan = planTariffMoves(
      [minecraft(['u1']), pkg({ id: 'piano' })],
      [usage()],
    );
    expect(plan.get('u1')).toEqual({
      targetId: 'piano',
      remainingBefore: 4,
      remainingAfter: 3,
      reason: null,
    });
  });

  it('counts capacity after the moves already proposed', () => {
    const plan = planTariffMoves(
      [minecraft(['u1', 'u2', 'u3']), pkg({ id: 'piano', sessionsTotal: 2 })],
      [
        usage({ id: 'u3', date: day('2026-10-12') }),
        usage({ id: 'u1', date: day('2026-10-10') }),
        usage({ id: 'u2', date: day('2026-10-11') }),
      ],
    );
    expect(plan.get('u1')).toMatchObject({
      targetId: 'piano',
      remainingAfter: 1,
    });
    expect(plan.get('u2')).toMatchObject({
      targetId: 'piano',
      remainingAfter: 0,
    });
    expect(plan.get('u3')).toEqual({
      targetId: null,
      remainingBefore: null,
      remainingAfter: null,
      reason: 'used_up',
    });
  });

  it('only uses packages valid on the lesson date', () => {
    const plan = planTariffMoves(
      [
        minecraft(['u1', 'u2']),
        pkg({ id: 'late', purchaseDate: day('2026-10-15') }),
        pkg({ id: 'old', expiresAt: day('2026-10-05') }),
      ],
      [usage({ id: 'u1' }), usage({ id: 'u2', date: day('2026-10-20') })],
    );
    expect(plan.get('u1')).toMatchObject({
      targetId: null,
      reason: 'expired',
    });
    expect(plan.get('u2')).toMatchObject({ targetId: 'late' });
  });

  it('picks the earliest expiring package like marking does', () => {
    const plan = planTariffMoves(
      [
        minecraft(['u1']),
        pkg({ id: 'open' }),
        pkg({ id: 'soon', expiresAt: day('2026-10-30') }),
      ],
      [usage()],
    );
    expect(plan.get('u1')?.targetId).toBe('soon');
  });

  it('has no target without a package of the group tariff', () => {
    const plan = planTariffMoves(
      [minecraft(['u1']), pkg({ id: 'legacy', tariffId: null })],
      [usage()],
    );
    expect(plan.get('u1')).toMatchObject({ targetId: null, reason: 'none' });
  });

  it('ignores packages of another direction and voided ones', () => {
    const plan = planTariffMoves(
      [
        minecraft(['u1']),
        pkg({ id: 'other', directionId: 'd2' }),
        pkg({ id: 'void', voidedAt: new Date() }),
      ],
      [usage()],
    );
    expect(plan.get('u1')?.targetId).toBeNull();
  });

  it('resolves swapped usages that free each other', () => {
    const plan = planTariffMoves(
      [
        pkg({
          id: 'piano',
          sessionsTotal: 1,
          usages: [{ id: 'm1', voidedAt: null }],
        }),
        pkg({
          id: 'mine',
          tariffId: 't-mine',
          sessionsTotal: 1,
          usages: [{ id: 'p1', voidedAt: null }],
        }),
      ],
      [
        usage({ id: 'p1', packageId: 'mine' }),
        usage({
          id: 'm1',
          packageId: 'piano',
          packageTariffId: 't-mine',
          date: day('2026-10-11'),
        }),
      ],
    );
    expect(plan.get('p1')?.targetId).toBe('piano');
    expect(plan.get('m1')?.targetId).toBe('mine');
  });

  it('never overfills a package whose usage cannot leave', () => {
    const plan = planTariffMoves(
      [
        pkg({
          id: 'piano',
          sessionsTotal: 1,
          usages: [{ id: 'm1', voidedAt: null }],
        }),
        pkg({
          id: 'mine',
          tariffId: 't-mine',
          sessionsTotal: 2,
          expiresAt: day('2026-10-10'),
          usages: [{ id: 'p1', voidedAt: null }],
        }),
      ],
      [
        usage({ id: 'p1', packageId: 'mine' }),
        usage({
          id: 'm1',
          packageId: 'piano',
          packageTariffId: 't-mine',
          date: day('2026-10-11'),
        }),
      ],
    );
    expect(plan.get('m1')).toMatchObject({ targetId: null, reason: 'expired' });
    expect(plan.get('p1')?.targetId).toBeNull();
  });
});
