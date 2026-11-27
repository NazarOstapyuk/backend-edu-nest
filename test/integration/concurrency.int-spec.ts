/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  type Harness,
  type World,
  addChild,
  api,
  createHarness,
  misfits,
  moneySnapshot,
  rawPackage,
  rawUsage,
  remainingMap,
  resetDb,
  seedWorld,
  mark,
} from './harness';

const ROUNDS = 12;

const dateOf = (i: number) => {
  const d = new Date(Date.UTC(2026, 8, 1 + i));
  return d.toISOString().slice(0, 10);
};

describe('concurrent marks and repair (real DB)', () => {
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
    w = await seedWorld(h, undefined, null);
  });

  const bigPackages = async (child: string) => {
    for (const g of ['LEGO (3-6)', 'Майнкрафт'] as const)
      await rawPackage(w, child, {
        tariffId: w.groups[g].tariffId,
        sessionsTotal: 500,
        purchaseDate: '2026-01-01',
      });
  };

  it('marks of the same children in two groups never fail with a 500', async () => {
    const kids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const c = await addChild(w, ['LEGO (3-6)', 'Майнкрафт']);
      await bigPackages(c);
      kids.push(c);
    }
    const statuses: number[] = [];
    for (let i = 0; i < ROUNDS; i += 1) {
      const date = dateOf(i);
      const res = await Promise.all([
        mark(
          w,
          'LEGO (3-6)',
          date,
          kids.map((childId) => ({ childId })),
        ),
        mark(
          w,
          'Майнкрафт',
          date,
          [...kids].reverse().map((childId) => ({ childId })),
        ),
      ]);
      statuses.push(...res.map((r) => r.status));
    }
    expect(statuses.filter((s) => s !== 200)).toEqual([]);
    expect(await misfits(w)).toEqual([]);
  });

  it('mark and repair fix in parallel: no 500, invariants hold', async () => {
    const kids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const c = await addChild(w, ['LEGO (3-6)', 'Майнкрафт']);
      await bigPackages(c);
      kids.push(c);
    }
    const pkgs = await h.prisma.package.findMany();
    const mcOf = (c: string) =>
      pkgs.find(
        (p) => p.childId === c && p.tariffId === w.groups['Майнкрафт'].tariffId,
      )!.id;
    for (let i = 0; i < ROUNDS; i += 1)
      for (const c of kids)
        await rawUsage(w, 'LEGO (3-6)', dateOf(100 + i), c, mcOf(c));
    const money = await moneySnapshot(w);
    const before = await remainingMap(w);

    const statuses: number[] = [];
    for (let i = 0; i < ROUNDS; i += 1) {
      const items = (await api(w).get('/packages/tariff-mismatches')).body
        .items as { usageId: string; target: { packageId: string } | null }[];
      const moves = items
        .filter((x) => x.target)
        .slice(0, 3)
        .map((x) => ({ usageId: x.usageId, packageId: x.target!.packageId }));
      const res = await Promise.all([
        moves.length
          ? api(w).post('/packages/tariff-mismatches/fix', {
              moves,
              reason: 'паралельно',
            })
          : Promise.resolve({ status: 200 }),
        mark(
          w,
          'Майнкрафт',
          dateOf(i),
          [...kids].reverse().map((childId) => ({ childId })),
        ),
        mark(
          w,
          'LEGO (3-6)',
          dateOf(i),
          kids.map((childId) => ({ childId })),
        ),
      ]);
      statuses.push(...res.map((r) => r.status));
    }
    expect(statuses.filter((s) => s !== 200)).toEqual([]);
    const after = await remainingMap(w);
    for (const [id, r] of after)
      if (before.has(id))
        expect(r).toBeGreaterThanOrEqual(Math.min(0, before.get(id)!));
    expect(await moneySnapshot(w)).toBe(money);
    expect((await misfits(w)).length).toBe(0);
  });
});
