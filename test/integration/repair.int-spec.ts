/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call */
import { randomUUID } from 'crypto';
import {
  type Harness,
  type World,
  addChild,
  api,
  buy,
  createHarness,
  mark,
  misfits,
  moneySnapshot,
  pay,
  rawPackage,
  rawUsage,
  remainingMap,
  resetDb,
  seedWorld,
} from './harness';

interface Item {
  usageId: string;
  target: { packageId: string; remainingBefore: number } | null;
  reason: string | null;
  current: { packageId: string };
}

const preview = async (w: World) => {
  const res = await api(w).get('/packages/tariff-mismatches');
  expect(res.status).toBe(200);
  return res.body as { items: Item[]; renewals: { packageId: string }[] };
};

const fix = (w: World, moves: { usageId: string; packageId: string }[]) =>
  api(w).post('/packages/tariff-mismatches/fix', {
    moves,
    reason: 'виправлення тарифів',
  });

const proposed = (items: Item[]) =>
  items
    .filter((i) => i.target)
    .map((i) => ({ usageId: i.usageId, packageId: i.target!.packageId }));

async function messyHistory(w: World) {
  const t = (g: keyof World['groups']) => w.groups[g].tariffId;
  const swap = await addChild(
    w,
    ['LEGO (3-6)', 'Майнкрафт'],
    '2026-01-01',
    'А-обмін',
  );
  const L = await buy(w, swap, 'LEGO (3-6)', '2026-09-01');
  const M = await buy(w, swap, 'Майнкрафт', '2026-09-01');
  for (const d of ['2026-09-02', '2026-09-03', '2026-09-04'])
    await rawUsage(w, 'LEGO (3-6)', d, swap, M);
  for (const d of ['2026-09-05', '2026-09-06'])
    await rawUsage(w, 'Майнкрафт', d, swap, L);

  const full = await addChild(
    w,
    ['LEGO (1-3)', 'Майнкрафт'],
    '2026-01-01',
    'Б-повний',
  );
  const L4 = await buy(w, full, 'LEGO (1-3)', '2026-09-01');
  const M8 = await buy(w, full, 'Майнкрафт', '2026-09-01');
  for (const d of ['2026-09-02', '2026-09-03', '2026-09-04', '2026-09-07'])
    await rawUsage(w, 'Майнкрафт', d, full, L4);
  for (const d of ['2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11'])
    await rawUsage(w, 'LEGO (1-3)', d, full, M8);

  const expired = await addChild(
    w,
    ['Малювання', 'Майнкрафт'],
    '2026-01-01',
    'В-прострочений',
  );
  await rawPackage(w, expired, {
    tariffId: t('Малювання'),
    sessionsTotal: 4,
    purchaseDate: '2026-06-01',
    expiresAt: '2026-06-30',
  });
  const M2 = await buy(w, expired, 'Майнкрафт', '2026-09-01');
  const wrong = await rawUsage(w, 'Малювання', '2026-09-02', expired, M2);
  await rawPackage(w, expired, {
    tariffId: t('Майнкрафт'),
    sessionsTotal: 8,
    purchaseDate: '2026-09-02',
    renewedByAttendanceId: wrong.attendanceId,
  });

  const overfull = await addChild(
    w,
    ['Індивідуальні заняття з фортепіано', 'Малювання'],
    '2026-01-01',
    'Г-переповнений',
  );
  const P = await buy(
    w,
    overfull,
    'Індивідуальні заняття з фортепіано',
    '2026-09-01',
  );
  const D = await buy(w, overfull, 'Малювання', '2026-09-01');
  for (const d of [
    '2026-09-02',
    '2026-09-03',
    '2026-09-04',
    '2026-09-07',
    '2026-09-08',
  ])
    await rawUsage(w, 'Малювання', d, overfull, P);
  for (const d of ['2026-09-09', '2026-09-10'])
    await rawUsage(w, 'Індивідуальні заняття з фортепіано', d, overfull, D);

  await pay(w, swap, '500.00');
  await pay(w, full, '1200.00');
  return { swap, L, M, full, L4, M8, expired, M2, overfull, P, D };
}

describe('tariff mismatch repair (real DB)', () => {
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

  it('is root only', async () => {
    expect(
      (await api(w, 'admin').get('/packages/tariff-mismatches')).status,
    ).toBe(403);
  });

  it('previews, fixes all proposals and keeps money and invariants', async () => {
    const x = await messyHistory(w);
    const before = await remainingMap(w);
    const money = await moneySnapshot(w);
    const { items, renewals } = await preview(w);

    const of = (pkg: string) =>
      items.filter((i) => i.current.packageId === pkg);
    expect(of(x.M).every((i) => i.target?.packageId === x.L)).toBe(true);
    expect(of(x.L).every((i) => i.target?.packageId === x.M)).toBe(true);
    expect(of(x.L4).every((i) => i.target?.packageId === x.M8)).toBe(true);
    expect(of(x.M8).every((i) => i.target?.packageId === x.L4)).toBe(true);
    const exp = of(x.M2);
    expect(exp).toHaveLength(1);
    expect(exp[0].target).toBeNull();
    expect(exp[0].reason).toBe('expired');
    expect(renewals).toHaveLength(1);
    const pianoInD = of(x.D);
    expect(pianoInD.every((i) => i.target?.packageId === x.P)).toBe(true);
    const drawInP = of(x.P);
    expect(drawInP.filter((i) => i.target?.packageId === x.D)).toHaveLength(4);
    expect(drawInP.filter((i) => !i.target)).toHaveLength(1);

    const moves = proposed(items);
    const res = await fix(w, moves);
    expect(res.status).toBe(200);
    expect(res.body.skipped).toEqual([]);
    expect(res.body.moved).toBe(moves.length);

    expect(await moneySnapshot(w)).toBe(money);
    const after = await remainingMap(w);
    for (const [id, r] of after)
      expect(r).toBeGreaterThanOrEqual(Math.min(0, before.get(id)!));
    const left = await misfits(w);
    expect(left.map((u) => u.id).sort()).toEqual(
      items
        .filter((i) => !i.target)
        .map((i) => i.usageId)
        .sort(),
    );
    expect(
      await h.prisma.auditChange.count({
        where: { entityType: 'session-usages' },
      }),
    ).toBe(moves.length);
    const again = await preview(w);
    expect(proposed(again.items)).toEqual([]);
    const noop = await fix(w, moves);
    expect(noop.body.moved).toBe(0);
  });

  it('partial selection of a swap skips safely', async () => {
    const x = await messyHistory(w);
    const { items } = await preview(w);
    const legoOnM8 = items.filter((i) => i.current.packageId === x.M8);
    const money = await moneySnapshot(w);
    const res = await fix(w, [
      {
        usageId: legoOnM8[0].usageId,
        packageId: legoOnM8[0].target!.packageId,
      },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.moved).toBe(0);
    expect(res.body.skipped).toEqual([
      { usageId: legoOnM8[0].usageId, reason: 'no_target' },
    ]);
    expect(await moneySnapshot(w)).toBe(money);

    const legoOnM = items.filter((i) => i.current.packageId === x.M);
    const one = await fix(w, [{ usageId: legoOnM[0].usageId, packageId: x.L }]);
    expect(one.body.moved).toBe(1);
  });

  it('reports proposal_changed, not_found and not_mismatched', async () => {
    const x = await messyHistory(w);
    const { items } = await preview(w);
    const legoOnM = items.filter((i) => i.current.packageId === x.M);
    const earlier = await buy(
      w,
      x.swap,
      'LEGO (3-6)',
      '2026-08-15',
      '2026-09-30',
    );
    const ghost = randomUUID();
    const res = await fix(w, [
      { usageId: legoOnM[0].usageId, packageId: x.L },
      { usageId: ghost, packageId: x.L },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.moved).toBe(0);
    expect(res.body.skipped).toEqual(
      expect.arrayContaining([
        { usageId: legoOnM[0].usageId, reason: 'proposal_changed' },
        { usageId: ghost, reason: 'not_found' },
      ]),
    );
    const now = await preview(w);
    const target = now.items.find((i) => i.usageId === legoOnM[0].usageId);
    expect(target?.target?.packageId).toBe(earlier);
    await fix(w, proposed(now.items));
    const fine = await fix(w, [
      { usageId: legoOnM[0].usageId, packageId: earlier },
    ]);
    expect(fine.body.skipped).toEqual([
      { usageId: legoOnM[0].usageId, reason: 'not_mismatched' },
    ]);
  });

  it('marks after the repair use the repaired packages', async () => {
    const x = await messyHistory(w);
    await fix(w, proposed((await preview(w)).items));
    const res = await mark(w, 'LEGO (3-6)', '2026-09-20', [
      { childId: x.swap },
    ]);
    expect(res.status).toBe(200);
    const row = res.body.rows.find(
      (r: { child: { id: string } }) => r.child.id === x.swap,
    );
    expect(row.packageInfo).toMatchObject({ packageId: x.L, remaining: 4 });
  });
});
