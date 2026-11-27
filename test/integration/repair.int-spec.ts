/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call */
import { randomUUID } from 'crypto';
import {
  type GroupName,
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
  mismatched: boolean;
  target: {
    packageId: string;
    remainingBefore: number;
    remainingAfter: number;
  };
  current: { packageId: string };
}

interface Deficit {
  child: { id: string };
  tariff: { id: string } | null;
  count: number;
  dates: string[];
  usageIds: string[];
}

interface Preview {
  summary: { mismatched: number; moves: number; unplaced: number };
  items: Item[];
  deficits: Deficit[];
  renewals: { packageId: string }[];
}

const preview = async (w: World) => {
  const res = await api(w).get('/packages/tariff-mismatches');
  expect(res.status).toBe(200);
  return res.body as Preview;
};

const fix = (w: World, moves: { usageId: string; packageId: string }[]) =>
  api(w).post('/packages/tariff-mismatches/fix', {
    moves,
    reason: 'виправлення тарифів',
  });

const proposed = (items: Item[]) =>
  items.map((i) => ({ usageId: i.usageId, packageId: i.target.packageId }));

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

const GROUP_LIST: GroupName[] = [
  'LEGO (3-6)',
  'LEGO (1-3)',
  'Індивідуальні заняття з фортепіано',
  'Майнкрафт',
  'Малювання',
];

const mulberry32 = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const iso = (d: Date) => d.toISOString().slice(0, 10);

async function productionHistory(w: World, seed: number, kids: number) {
  const rnd = mulberry32(seed);
  const int = (lo: number, hi: number) =>
    lo + Math.floor(rnd() * (hi - lo + 1));
  for (let k = 0; k < kids; k += 1) {
    const groups = [...GROUP_LIST].sort(() => rnd() - 0.5).slice(0, int(1, 3));
    const child = await addChild(w, groups);
    const pkgs: {
      id: string;
      tariffId: string;
      total: number;
      used: number;
      buy: number;
      exp: number;
    }[] = [];
    const sellOn = async (g: GroupName, dayNo: number, renewedBy?: string) => {
      const date = new Date(Date.UTC(2026, 8, 1 + dayNo));
      const id = await rawPackage(w, child, {
        tariffId: w.groups[g].tariffId,
        sessionsTotal: w.groups[g].size,
        purchaseDate: iso(date),
        expiresAt: iso(new Date(Date.UTC(2026, 8, 1 + dayNo + 59))),
        renewedByAttendanceId: renewedBy,
      });
      pkgs.push({
        id,
        tariffId: w.groups[g].tariffId,
        total: w.groups[g].size,
        used: 0,
        buy: dayNo,
        exp: dayNo + 59,
      });
    };
    for (const g of groups) if (rnd() < 0.85) await sellOn(g, 0);
    const lessons: { g: GroupName; day: number }[] = [];
    for (const g of groups) {
      const offset = GROUP_LIST.indexOf(g);
      for (let d = offset; d < 85; d += 7)
        if (rnd() < 0.85) lessons.push({ g, day: d });
    }
    lessons.sort((a, b) => a.day - b.day);
    for (const l of lessons) {
      const usable = pkgs
        .filter((p) => p.buy <= l.day && l.day <= p.exp && p.used < p.total)
        .sort((a, b) => a.exp - b.exp || a.buy - b.buy);
      const pick = usable[0];
      if (!pick) {
        if (rnd() < 0.3) await sellOn(l.g, l.day);
        continue;
      }
      pick.used += 1;
      const date = iso(new Date(Date.UTC(2026, 8, 1 + l.day)));
      const { attendanceId } = await rawUsage(w, l.g, date, child, pick.id);
      if (pick.used === pick.total && usable.length === 1)
        await sellOn(l.g, l.day, attendanceId);
    }
  }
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
    const view = await preview(w);
    const { items, deficits, renewals } = view;

    const of = (pkg: string) =>
      items.filter((i) => i.current.packageId === pkg);
    expect(of(x.M).map((i) => i.target.packageId)).toEqual([x.L, x.L, x.L]);
    expect(of(x.L).map((i) => i.target.packageId)).toEqual([x.M, x.M]);
    expect(of(x.L4).every((i) => i.target.packageId === x.M8)).toBe(true);
    expect(of(x.L4)).toHaveLength(4);
    expect(of(x.M8).every((i) => i.target.packageId === x.L4)).toBe(true);
    expect(of(x.D).every((i) => i.target.packageId === x.P)).toBe(true);
    expect(of(x.D)).toHaveLength(2);
    expect(of(x.P).filter((i) => i.target.packageId === x.D)).toHaveLength(4);
    expect(of(x.M2)).toEqual([]);
    expect(renewals).toHaveLength(1);
    expect(
      deficits.map((d) => ({
        child: d.child.id,
        count: d.count,
        dates: d.dates,
      })),
    ).toEqual([
      { child: x.expired, count: 1, dates: ['2026-09-02T00:00:00.000Z'] },
      { child: x.overfull, count: 1, dates: ['2026-09-08T00:00:00.000Z'] },
    ]);
    expect(view.summary).toEqual({
      mismatched: 21,
      moves: items.length,
      unplaced: 2,
    });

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
      deficits.flatMap((d) => d.usageIds).sort(),
    );
    expect(
      await h.prisma.auditChange.count({
        where: { entityType: 'session-usages' },
      }),
    ).toBe(moves.length);
    const again = await preview(w);
    expect(again.items).toEqual([]);
    expect(again.summary.unplaced).toBe(2);
    const noop = await fix(w, moves);
    expect(noop.body.moved).toBe(0);
  });

  it('partial selection of a swap skips safely', async () => {
    const x = await messyHistory(w);
    const { items } = await preview(w);
    const legoOnM8 = items.filter((i) => i.current.packageId === x.M8);
    const money = await moneySnapshot(w);
    const res = await fix(w, [
      { usageId: legoOnM8[0].usageId, packageId: legoOnM8[0].target.packageId },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.moved).toBe(0);
    expect(res.body.skipped).toEqual([
      { usageId: legoOnM8[0].usageId, reason: 'would_overfill' },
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
    expect(target?.target.packageId).toBe(earlier);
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

  it('replays a production-like history written with the old rule', async () => {
    await productionHistory(w, 20261127, 25);
    const money = await moneySnapshot(w);
    const before = await remainingMap(w);
    const view = await preview(w);
    expect(view.summary.mismatched).toBeGreaterThan(0);
    const res = await fix(w, proposed(view.items));
    expect(res.body.skipped).toEqual([]);
    expect(res.body.moved).toBe(view.summary.moves);
    expect(await moneySnapshot(w)).toBe(money);
    for (const [id, r] of await remainingMap(w))
      expect(r).toBeGreaterThanOrEqual(Math.min(0, before.get(id)!));
    expect((await misfits(w)).length).toBe(view.summary.unplaced);
    const again = await preview(w);
    expect(again.items).toEqual([]);
    expect(again.summary.unplaced).toBe(view.summary.unplaced);
    console.log(
      `production-like fixture: ${JSON.stringify(view.summary)}, deficits in ${new Set(view.deficits.map((d) => d.child.id)).size} children`,
    );
  });
});
