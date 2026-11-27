/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { AttendanceStatus, MissedLessonRule } from '@prisma/client';
import {
  GROUP_NAMES,
  type Harness,
  type World,
  activeUsageOf,
  addChild,
  api,
  buy,
  createHarness,
  day,
  mark,
  packagesOf,
  rawPackage,
  rawUsage,
  remainingOf,
  resetDb,
  roster,
  seedWorld,
} from './harness';

describe('package consumption scoped to the group tariff (real DB)', () => {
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
    w = await seedWorld(h);
  });

  it('consumes only the package of the lesson group tariff, in every group', async () => {
    const child = await addChild(w, [...GROUP_NAMES]);
    const pkgs: Record<string, string> = {};
    for (const g of GROUP_NAMES) pkgs[g] = await buy(w, child, g, '2026-09-01');
    let n = 1;
    for (const g of GROUP_NAMES) {
      const date = `2026-09-${String(n + 1).padStart(2, '0')}`;
      n += 1;
      const res = await mark(w, g, date, [{ childId: child }]);
      expect(res.status).toBe(200);
      const usage = await activeUsageOf(w, g, date, child);
      expect(usage?.packageId).toBe(pkgs[g]);
      const row = res.body.rows.find(
        (r: { child: { id: string } }) => r.child.id === child,
      );
      expect(row.packageInfo.packageId).toBe(pkgs[g]);
      expect(row.packageBlock).toBeNull();
    }
    for (const g of GROUP_NAMES)
      expect(await remainingOf(w, pkgs[g])).toBe(w.groups[g].size - 1);
  });

  it('blocks a child holding only packages of other tariffs and charges a single lesson', async () => {
    const child = await addChild(w, ['LEGO (3-6)', 'Майнкрафт']);
    const mine = await buy(w, child, 'Майнкрафт', '2026-09-01');
    const r = await roster(w, 'LEGO (3-6)', '2026-09-02');
    const row = r.body.rows.find(
      (x: { child: { id: string } }) => x.child.id === child,
    );
    expect(row.packageInfo).toBeNull();
    expect(row.packageBlock).toMatchObject({ reason: 'none' });
    const res = await mark(w, 'LEGO (3-6)', '2026-09-02', [{ childId: child }]);
    expect(res.status).toBe(200);
    const usage = await activeUsageOf(w, 'LEGO (3-6)', '2026-09-02', child);
    expect(usage?.packageId).toBeNull();
    expect(usage?.charge?.amount.toFixed(2)).toBe('200.00');
    expect(await remainingOf(w, mine)).toBe(8);
  });

  it('refuses «Присутній» with 400 when there is no package and no single tariff', async () => {
    await h.prisma.classGroup.update({
      where: { id: w.groups['Малювання'].id },
      data: { singleTariffId: null },
    });
    const child = await addChild(w, ['Малювання']);
    await buy(w, child, 'LEGO (1-3)', '2026-09-01');
    const res = await mark(w, 'Малювання', '2026-09-03', [{ childId: child }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('No price for this date');
    expect(res.body.childId).toBe(child);
    expect(res.body.childName).toMatch(/^Прізвище\d+ Дитина\d+$/);
    expect(
      await h.prisma.lessonAttendance.count({ where: { childId: child } }),
    ).toBe(0);
  });

  it('roster reasons: expired, used_up, starts_later', async () => {
    const a = await addChild(w, ['Майнкрафт']);
    await buy(w, a, 'Майнкрафт', '2026-08-01', '2026-08-31');
    const b = await addChild(w, ['Майнкрафт']);
    await rawPackage(w, b, {
      tariffId: w.groups['Майнкрафт'].tariffId,
      sessionsTotal: 8,
      usedBefore: 8,
      purchaseDate: '2026-08-01',
    });
    const c = await addChild(w, ['Майнкрафт']);
    const later = await buy(w, c, 'Майнкрафт', '2026-09-20');
    const r = await roster(w, 'Майнкрафт', '2026-09-10');
    const reason = (id: string) =>
      r.body.rows.find((x: { child: { id: string } }) => x.child.id === id)
        .packageBlock;
    expect(reason(a)).toMatchObject({
      reason: 'expired',
      date: '2026-08-31T00:00:00.000Z',
    });
    expect(reason(b)).toMatchObject({ reason: 'used_up' });
    expect(reason(c)).toMatchObject({
      reason: 'starts_later',
      packageId: later,
    });
  });

  it('open-ended and extended packages stay usable', async () => {
    const child = await addChild(w, ['Малювання']);
    const pkg = await buy(w, child, 'Малювання', '2026-08-01', null);
    expect((await packagesOf(w, child))[0].expiresAt).toBeNull();
    expect(
      (await mark(w, 'Малювання', '2026-11-20', [{ childId: child }])).status,
    ).toBe(200);
    expect(
      (await activeUsageOf(w, 'Малювання', '2026-11-20', child))?.packageId,
    ).toBe(pkg);

    const other = await addChild(w, ['Малювання']);
    const short = await buy(w, other, 'Малювання', '2026-08-01', '2026-08-10');
    await api(w).post(`/packages/${short}/extend`, {
      newExpiresAt: '2026-12-31',
      reason: 'хвороба',
    });
    await mark(w, 'Малювання', '2026-09-15', [{ childId: other }]);
    expect(
      (await activeUsageOf(w, 'Малювання', '2026-09-15', other))?.packageId,
    ).toBe(short);
  });

  it('voided packages are never consumed', async () => {
    const child = await addChild(w, ['Малювання']);
    await rawPackage(w, child, {
      tariffId: w.groups['Малювання'].tariffId,
      sessionsTotal: 4,
      purchaseDate: '2026-09-01',
      voided: true,
    });
    await mark(w, 'Малювання', '2026-09-02', [{ childId: child }]);
    const usage = await activeUsageOf(w, 'Малювання', '2026-09-02', child);
    expect(usage?.packageId).toBeNull();
    expect(usage?.chargeId).not.toBeNull();
  });

  it('legacy null-tariff packages fit every group', async () => {
    const child = await addChild(w, ['LEGO (3-6)', 'Майнкрафт']);
    const legacy = await rawPackage(w, child, {
      tariffId: null,
      sessionsTotal: 10,
      purchaseDate: '2026-08-01',
    });
    await mark(w, 'LEGO (3-6)', '2026-09-02', [{ childId: child }]);
    await mark(w, 'Майнкрафт', '2026-09-03', [{ childId: child }]);
    expect(await remainingOf(w, legacy)).toBe(8);
  });

  it('orphan-tariff packages fit only groups with prior usages; tariff change mid-life', async () => {
    const child = await addChild(w, ['LEGO (3-6)', 'Майнкрафт']);
    const old = await buy(w, child, 'LEGO (3-6)', '2026-09-01');
    await mark(w, 'LEGO (3-6)', '2026-09-02', [{ childId: child }]);
    const tariff = await h.prisma.tariff.create({
      data: {
        name: 'LEGO нова',
        category: 'extra_classes',
        unit: 'package',
        packageSize: 4,
        validityDays: 60,
        prices: {
          create: {
            price: '500.00',
            effectiveFrom: day('2026-01-01'),
            createdById: w.rootId,
          },
        },
      },
    });
    await h.prisma.classGroup.update({
      where: { id: w.groups['LEGO (3-6)'].id },
      data: { packageTariffId: tariff.id },
    });
    await mark(w, 'LEGO (3-6)', '2026-09-03', [{ childId: child }]);
    expect(
      (await activeUsageOf(w, 'LEGO (3-6)', '2026-09-03', child))?.packageId,
    ).toBe(old);
    await mark(w, 'Майнкрафт', '2026-09-04', [{ childId: child }]);
    const mc = await activeUsageOf(w, 'Майнкрафт', '2026-09-04', child);
    expect(mc?.packageId).toBeNull();
    expect(await remainingOf(w, old)).toBe(6);
  });

  it('absences follow the missed-lesson rule', async () => {
    for (const rule of [
      MissedLessonRule.no_charge,
      MissedLessonRule.always,
      MissedLessonRule.unexcused_only,
    ]) {
      await h.prisma.direction.update({
        where: { id: w.directionId },
        data: { missedRule: rule },
      });
      const child = await addChild(w, ['Малювання']);
      const pkg = await buy(w, child, 'Малювання', '2026-09-01');
      await mark(w, 'Малювання', '2026-09-05', [
        { childId: child, status: AttendanceStatus.absent_excused },
      ]);
      await mark(w, 'Малювання', '2026-09-06', [
        { childId: child, status: AttendanceStatus.absent_unexcused },
      ]);
      const expected = {
        no_charge: 4,
        always: 2,
        unexcused_only: 3,
      }[rule];
      expect(await remainingOf(w, pkg)).toBe(expected);
    }
  });

  it('guests consume their group-tariff package; non-members are refused without isGuest', async () => {
    const child = await addChild(w, ['LEGO (1-3)']);
    const own = await buy(w, child, 'LEGO (1-3)', '2026-09-01');
    const refused = await mark(w, 'LEGO (3-6)', '2026-09-02', [
      { childId: child },
    ]);
    expect(refused.status).toBe(400);
    const ok = await mark(w, 'LEGO (3-6)', '2026-09-02', [
      { childId: child, isGuest: true },
    ]);
    expect(ok.status).toBe(200);
    const usage = await activeUsageOf(w, 'LEGO (3-6)', '2026-09-02', child);
    expect(usage?.packageId).toBeNull();
    expect(usage?.chargeId).not.toBeNull();
    expect(await remainingOf(w, own)).toBe(4);
    const renewed = await h.prisma.package.count({
      where: { childId: child, renewedByAttendanceId: { not: null } },
    });
    expect(renewed).toBe(0);
  });

  it('corrections reverse the single charge and the usage', async () => {
    const child = await addChild(w, ['Майнкрафт']);
    await mark(w, 'Майнкрафт', '2026-09-02', [{ childId: child }]);
    const charged = await activeUsageOf(w, 'Майнкрафт', '2026-09-02', child);
    const res = await mark(
      w,
      'Майнкрафт',
      '2026-09-02',
      [{ childId: child, status: AttendanceStatus.absent_excused }],
      'помилка',
    );
    expect(res.status).toBe(200);
    const charge = await h.prisma.charge.findUniqueOrThrow({
      where: { id: charged!.chargeId! },
    });
    expect(charge.voidedAt).not.toBeNull();
    expect(await activeUsageOf(w, 'Майнкрафт', '2026-09-02', child)).toBeNull();
  });

  it('a package of another group tariff with a usage from this group (old bug) does not make it fit', async () => {
    const child = await addChild(w, ['LEGO (3-6)', 'Майнкрафт']);
    const mc = await buy(w, child, 'Майнкрафт', '2026-09-01');
    await rawUsage(w, 'LEGO (3-6)', '2026-09-02', child, mc);
    await mark(w, 'LEGO (3-6)', '2026-09-03', [{ childId: child }]);
    const usage = await activeUsageOf(w, 'LEGO (3-6)', '2026-09-03', child);
    expect(usage?.packageId).toBeNull();
  });

  it('the roster shows requested guests with a fitting package', async () => {
    const child = await addChild(w, ['LEGO (1-3)']);
    const own = await buy(w, child, 'LEGO (3-6)', '2026-09-01');
    const res = await api(w).get(
      `/class-groups/${w.groups['LEGO (3-6)'].id}/lessons/2026-09-02?guests=${child},not-a-uuid`,
    );
    expect(res.status).toBe(200);
    const row = res.body.rows.find(
      (r: { child: { id: string } }) => r.child.id === child,
    );
    expect(row).toMatchObject({
      isMember: false,
      packageInfo: { packageId: own },
      packageBlock: null,
    });
  });
});
