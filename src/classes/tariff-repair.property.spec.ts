import {
  type GroupPackageScope,
  isValidOn,
  packageFitsGroup,
} from './consumption';
import {
  type ReplayPackage,
  type ReplayUsage,
  replayUsages,
} from './tariff-repair';

const mulberry32 = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const BASE = Date.UTC(2026, 8, 1);
const DAY = 86_400_000;
const at = (n: number) => new Date(BASE + n * DAY);

const GROUPS: { id: string; tariff: string | null }[] = [
  { id: 'g1', tariff: 't1' },
  { id: 'g2', tariff: 't2' },
  { id: 'g3', tariff: 't3' },
  { id: 'g4', tariff: null },
];
const scopes = new Map<string, GroupPackageScope>(
  GROUPS.map((g) => [
    g.id,
    {
      groupId: g.id,
      packageTariffId: g.tariff,
      otherTariffIds: GROUPS.filter((o) => o.id !== g.id && o.tariff)
        .map((o) => o.tariff!)
        .filter((t) => t !== g.tariff),
    },
  ]),
);
const TARIFFS = [null, 't1', 't2', 't3', 'orphan'];

interface Case {
  packages: ReplayPackage[];
  usages: ReplayUsage[];
}

function generate(seed: number): Case {
  const rnd = mulberry32(seed);
  const int = (lo: number, hi: number) =>
    lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(xs: T[]) => xs[int(0, xs.length - 1)];
  const packages: ReplayPackage[] = [];
  const count = int(1, 6);
  for (let i = 0; i < count; i += 1) {
    const purchase = int(0, 40);
    const expiry = rnd() < 0.3 ? null : purchase + int(0, 60);
    packages.push({
      id: `p${i}`,
      tariffId: pick(TARIFFS),
      sessionsTotal: int(1, 8),
      usedBefore: int(0, 2),
      purchaseDate: at(purchase),
      expiresAt: expiry === null ? null : at(expiry),
      createdAt: new Date(BASE + i * 1000),
      voidedAt: rnd() < 0.1 ? new Date(BASE) : null,
      needsReconciliation: false,
      extensions:
        rnd() < 0.2
          ? [
              {
                newExpiresAt: rnd() < 0.5 ? null : at(purchase + int(0, 90)),
                createdAt: new Date(BASE + i * 1000),
              },
            ]
          : [],
    });
  }
  const usages: ReplayUsage[] = [];
  const total = int(0, 25);
  for (let k = 0; k < total; k += 1)
    usages.push({
      id: `u${String(k).padStart(3, '0')}`,
      packageId: pick(packages).id,
      groupId: pick(GROUPS).id,
      date: at(int(0, 70)),
      createdAt: new Date(BASE + k * 1000),
    });
  return { packages, usages };
}

const counts = (usages: ReplayUsage[], target?: Map<string, string>) => {
  const m = new Map<string, number>();
  for (const u of usages) {
    const id = target?.get(u.id) ?? u.packageId;
    m.set(id, (m.get(id) ?? 0) + 1);
  }
  return m;
};

const usedBy = (usages: ReplayUsage[], packageId: string) =>
  usages.filter((u) => u.packageId === packageId).map((u) => u.groupId);

const SEEDS = Array.from({ length: 4000 }, (_, i) => i + 1);

describe('replayUsages (randomized properties)', () => {
  it.each([0, 1, 2, 3])(
    'chunk %i: never overfills, moved usages fit, second pass is a no-op',
    (chunk) => {
      for (const seed of SEEDS.filter((s) => s % 4 === chunk)) {
        const c = generate(seed);
        const r = replayUsages(c.packages, c.usages, scopes);
        expect(r.target.size).toBe(c.usages.length);
        const before = counts(c.usages);
        const after = counts(c.usages, r.target);
        for (const p of c.packages) {
          const cap = p.sessionsTotal - p.usedBefore;
          if ((after.get(p.id) ?? 0) > Math.max(cap, before.get(p.id) ?? 0))
            throw new Error(`seed ${seed}: ${p.id} overfilled`);
        }
        for (const u of c.usages) {
          const t = r.target.get(u.id)!;
          if (t === u.packageId) continue;
          if (r.unplaced.has(u.id))
            throw new Error(`seed ${seed}: unplaced ${u.id} moved`);
          const target = c.packages.find((p) => p.id === t)!;
          if (
            !isValidOn(target, u.date) ||
            !packageFitsGroup(
              target.tariffId,
              scopes.get(u.groupId)!,
              usedBy(c.usages, t),
            )
          )
            throw new Error(
              `seed ${seed}: ${u.id} moved onto an unfit package`,
            );
        }
        const moved = c.usages.map((u) => ({
          ...u,
          packageId: r.target.get(u.id)!,
        }));
        const second = replayUsages(c.packages, moved, scopes);
        const extra = moved.filter(
          (u) => second.target.get(u.id) !== u.packageId,
        );
        if (extra.length)
          throw new Error(
            `seed ${seed}: second pass moves ${extra.length} more`,
          );
      }
    },
  );

  it('resolves swaps between full packages', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const rnd = mulberry32(seed);
      const n = 1 + Math.floor(rnd() * 6);
      const base: ReplayPackage = {
        id: 'pa',
        tariffId: 't1',
        sessionsTotal: n,
        usedBefore: 0,
        purchaseDate: at(0),
        expiresAt: null,
        createdAt: new Date(BASE),
        voidedAt: null,
        needsReconciliation: false,
        extensions: [],
      };
      const usages: ReplayUsage[] = [];
      for (let i = 0; i < n; i += 1)
        usages.push(
          {
            id: `x${i}`,
            packageId: 'pa',
            groupId: 'g2',
            date: at(1 + Math.floor(rnd() * 30)),
            createdAt: new Date(BASE + i),
          },
          {
            id: `y${i}`,
            packageId: 'pb',
            groupId: 'g1',
            date: at(1 + Math.floor(rnd() * 30)),
            createdAt: new Date(BASE + n + i),
          },
        );
      const r = replayUsages(
        [base, { ...base, id: 'pb', tariffId: 't2' }],
        usages,
        scopes,
      );
      for (const u of usages)
        expect(r.target.get(u.id)).toBe(u.packageId === 'pa' ? 'pb' : 'pa');
      expect(r.unplaced.size).toBe(0);
    }
  });
});
