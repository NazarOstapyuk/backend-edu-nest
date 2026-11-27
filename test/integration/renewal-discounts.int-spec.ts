/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */
import { AttendanceStatus, MissedLessonRule } from '@prisma/client';
import {
  type Harness,
  type World,
  activeUsageOf,
  addChild,
  api,
  buy,
  createHarness,
  mark,
  packagesOf,
  pay,
  rawPackage,
  remainingOf,
  resetDb,
  seedWorld,
} from './harness';

const useUp = async (
  w: World,
  child: string,
  group: Parameters<typeof mark>[1],
  days: string[],
) => {
  for (const d of days) {
    const res = await mark(w, group, d, [{ childId: child }]);
    if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  }
};

const SEPT = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `2026-09-${String(i + 2).padStart(2, '0')}`,
  );

describe('auto-renewal and discounts (real DB)', () => {
  let h: Harness;
  let w: World;

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    await resetDb(h.prisma);
    w = await seedWorld(h, MissedLessonRule.always);
  });

  it('the last session renews the group tariff; other-tariff packages do not suppress it', async () => {
    const child = await addChild(w, ['LEGO (1-3)', 'Майнкрафт']);
    await buy(w, child, 'LEGO (1-3)', '2026-09-01');
    await buy(w, child, 'Майнкрафт', '2026-09-01');
    await useUp(w, child, 'LEGO (1-3)', SEPT(4));
    const pkgs = await packagesOf(w, child);
    const renewal = pkgs.find((p) => p.renewedByAttendanceId);
    expect(renewal?.tariffId).toBe(w.groups['LEGO (1-3)'].tariffId);
    expect(renewal?.sessionsTotal).toBe(4);
    expect(renewal?.purchaseDate.toISOString().slice(0, 10)).toBe('2026-09-05');
    expect(renewal?.charge?.amount.toFixed(2)).toBe('600.00');
    expect(renewal?.charge?.description).toContain('автопродовження');
    expect(pkgs).toHaveLength(3);
  });

  it('another usable package of the same tariff suppresses renewal', async () => {
    const child = await addChild(w, ['LEGO (1-3)']);
    await buy(w, child, 'LEGO (1-3)', '2026-09-01');
    await buy(w, child, 'LEGO (1-3)', '2026-09-01');
    await useUp(w, child, 'LEGO (1-3)', SEPT(4));
    expect(
      (await packagesOf(w, child)).filter((p) => p.renewedByAttendanceId),
    ).toHaveLength(0);
  });

  it('a legacy package in scope suppresses renewal, an orphan one without usages does not', async () => {
    const a = await addChild(w, ['LEGO (1-3)']);
    await buy(w, a, 'LEGO (1-3)', '2026-09-01');
    await rawPackage(w, a, {
      tariffId: null,
      sessionsTotal: 3,
      purchaseDate: '2026-08-01',
      expiresAt: '2026-12-31',
    });
    await useUp(w, a, 'LEGO (1-3)', SEPT(7));
    const renewals = (await packagesOf(w, a)).filter(
      (p) => p.renewedByAttendanceId,
    );
    expect(renewals).toHaveLength(1);
  });

  it('unmarking reverses the renewal and its charge; re-marking renews again', async () => {
    const child = await addChild(w, ['Малювання']);
    await buy(w, child, 'Малювання', '2026-09-01');
    await useUp(w, child, 'Малювання', SEPT(4));
    const first = (await packagesOf(w, child)).find(
      (p) => p.renewedByAttendanceId,
    )!;
    await h.prisma.direction.update({
      where: { id: w.directionId },
      data: { missedRule: MissedLessonRule.no_charge },
    });
    const off = await mark(
      w,
      'Малювання',
      '2026-09-05',
      [{ childId: child, status: AttendanceStatus.absent_excused }],
      'помилка',
    );
    expect(off.status).toBe(200);
    const voided = await h.prisma.package.findUniqueOrThrow({
      where: { id: first.id },
      include: { charge: true },
    });
    expect(voided.voidedAt).not.toBeNull();
    expect(voided.charge?.voidedAt).not.toBeNull();
    const on = await mark(
      w,
      'Малювання',
      '2026-09-05',
      [{ childId: child, status: AttendanceStatus.present }],
      'помилка',
    );
    expect(on.status).toBe(200);
    const live = (await packagesOf(w, child)).filter(
      (p) => p.renewedByAttendanceId && !p.voidedAt,
    );
    expect(live).toHaveLength(1);
    expect(live[0].id).not.toBe(first.id);
  });

  it('status change under rule always keeps exactly one live renewal', async () => {
    const child = await addChild(w, ['Малювання']);
    await buy(w, child, 'Малювання', '2026-09-01');
    await useUp(w, child, 'Малювання', SEPT(4));
    const res = await mark(
      w,
      'Малювання',
      '2026-09-05',
      [{ childId: child, status: AttendanceStatus.absent_unexcused }],
      'статус',
    );
    expect(res.status).toBe(200);
    const pkgs = await packagesOf(w, child);
    expect(
      pkgs.filter((p) => p.renewedByAttendanceId && !p.voidedAt),
    ).toHaveLength(1);
    expect(
      await h.prisma.charge.count({
        where: { childId: child, voidedAt: null, sourceType: 'extra_package' },
      }),
    ).toBe(2);
  });

  it('a used renewal survives the reversal of its cause', async () => {
    const child = await addChild(w, ['Малювання']);
    await buy(w, child, 'Малювання', '2026-09-01');
    await useUp(w, child, 'Малювання', SEPT(5));
    const renewal = (await packagesOf(w, child)).find(
      (p) => p.renewedByAttendanceId,
    )!;
    await mark(
      w,
      'Малювання',
      '2026-09-05',
      [{ childId: child, status: AttendanceStatus.absent_excused }],
      'x',
    );
    const after = await h.prisma.package.findUniqueOrThrow({
      where: { id: renewal.id },
    });
    expect(after.voidedAt).toBeNull();
    expect(await remainingOf(w, renewal.id)).toBe(3);
  });

  it('no renewal for an ended membership or a guest', async () => {
    const child = await addChild(w, ['Малювання']);
    await h.prisma.classGroupMember.updateMany({
      where: { childId: child },
      data: { endDate: new Date('2026-12-31T00:00:00Z') },
    });
    await buy(w, child, 'Малювання', '2026-09-01');
    await useUp(w, child, 'Малювання', SEPT(4));
    expect(
      (await packagesOf(w, child)).filter((p) => p.renewedByAttendanceId),
    ).toHaveLength(0);
  });

  it('discount precedence tariff > direction > all on purchase and auto-renewal', async () => {
    const child = await addChild(w, ['LEGO (1-3)', 'Майнкрафт']);
    const create = (body: object) =>
      api(w).post(`/children/${child}/package-discounts`, {
        type: 'discount_percent',
        validFrom: '2026-01-01',
        reason: 'пільга',
        ...body,
      });
    expect((await create({ value: '10' })).status).toBe(201);
    expect(
      (await create({ value: '20', directionId: w.directionId })).status,
    ).toBe(201);
    expect(
      (
        await create({
          value: '50',
          directionId: w.directionId,
          tariffId: w.groups['LEGO (1-3)'].tariffId,
        })
      ).status,
    ).toBe(201);
    const lego = await buy(w, child, 'LEGO (1-3)', '2026-09-01');
    const mc = await buy(w, child, 'Майнкрафт', '2026-09-01');
    const charges = await packagesOf(w, child);
    expect(charges.find((p) => p.id === lego)?.charge?.amount.toFixed(2)).toBe(
      '300.00',
    );
    expect(charges.find((p) => p.id === mc)?.charge?.amount.toFixed(2)).toBe(
      '960.00',
    );
    await useUp(w, child, 'LEGO (1-3)', SEPT(4));
    const renewal = (await packagesOf(w, child)).find(
      (p) => p.renewedByAttendanceId,
    );
    expect(renewal?.charge?.amount.toFixed(2)).toBe('300.00');
    expect(renewal?.charge?.description).toContain('знижка 50%');
  });

  it('refuses a discount for an inactive tariff or a tariff no group offers', async () => {
    const child = await addChild(w, ['LEGO (1-3)']);
    await h.prisma.tariff.update({
      where: { id: w.groups['Малювання'].tariffId },
      data: { isActive: false },
    });
    const res = await api(w).post(`/children/${child}/package-discounts`, {
      type: 'discount_percent',
      value: '10',
      validFrom: '2026-01-01',
      reason: 'x',
      directionId: w.directionId,
      tariffId: w.groups['Малювання'].tariffId,
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Tariff is not active');
    const noDir = await api(w).post(`/children/${child}/package-discounts`, {
      type: 'discount_percent',
      value: '10',
      validFrom: '2026-01-01',
      reason: 'x',
      tariffId: w.groups['LEGO (1-3)'].tariffId,
    });
    expect(noDir.status).toBe(400);
  });

  it('apply-to-current-package re-prices and moves allocations; other tariff refused', async () => {
    const child = await addChild(w, ['LEGO (1-3)', 'Майнкрафт']);
    const lego = await buy(w, child, 'LEGO (1-3)', '2026-09-01');
    const mc = await buy(w, child, 'Майнкрафт', '2026-09-01');
    const payment = await pay(w, child, '600.00');
    const created = await api(w).post(`/children/${child}/package-discounts`, {
      type: 'custom_price',
      value: '400',
      validFrom: '2026-10-01',
      reason: 'багатодітні',
      directionId: w.directionId,
      tariffId: w.groups['LEGO (1-3)'].tariffId,
    });
    const discountId = created.body[0].id;
    const wrong = await api(w).post(`/package-discounts/${discountId}/apply`, {
      packageId: mc,
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toBe('Discount does not apply to this package');
    const ok = await api(w).post(`/package-discounts/${discountId}/apply`, {
      packageId: lego,
    });
    expect(ok.status).toBe(200);
    const pkg = await h.prisma.package.findUniqueOrThrow({
      where: { id: lego },
      include: { charge: { include: { allocations: true } } },
    });
    expect(pkg.charge?.amount.toFixed(2)).toBe('400.00');
    expect(pkg.charge?.allocations).toHaveLength(1);
    expect(pkg.charge?.allocations[0].paymentId).toBe(payment);
    expect(pkg.charge?.allocations[0].amount.toFixed(2)).toBe('400.00');
    const again = await api(w).post(`/package-discounts/${discountId}/apply`, {
      packageId: lego,
    });
    expect(again.status).toBe(400);
  });

  it('marks with a renewal stay consistent for an absent-then-present sequence', async () => {
    const child = await addChild(w, ['Малювання']);
    await buy(w, child, 'Малювання', '2026-09-01');
    await useUp(w, child, 'Малювання', SEPT(3));
    for (let i = 0; i < 4; i += 1) {
      const status =
        i % 2 === 0
          ? AttendanceStatus.present
          : AttendanceStatus.absent_excused;
      await h.prisma.direction.update({
        where: { id: w.directionId },
        data: { missedRule: MissedLessonRule.no_charge },
      });
      const res = await mark(
        w,
        'Малювання',
        '2026-09-10',
        [{ childId: child, status }],
        'перемикання',
      );
      expect(res.status).toBe(200);
    }
    const live = (await packagesOf(w, child)).filter((p) => !p.voidedAt);
    expect(live).toHaveLength(1);
    expect(await activeUsageOf(w, 'Малювання', '2026-09-10', child)).toBeNull();
  });
});
