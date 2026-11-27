import {
  type GroupPackageScope,
  type PackageLike,
  packageFitsGroup,
  pickPackage,
} from './consumption';

export interface ReplayPackage extends Omit<PackageLike, 'usages'> {
  tariffId: string | null;
}

export interface ReplayUsage {
  id: string;
  packageId: string;
  groupId: string;
  date: Date;
  createdAt: Date;
}

export interface ReplayResult {
  target: Map<string, string>;
  unplaced: Set<string>;
  fitsCurrent: Map<string, boolean>;
}

const byLesson = (a: ReplayUsage, b: ReplayUsage) =>
  a.date.getTime() - b.date.getTime() ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  a.id.localeCompare(b.id);

type SimPackage = ReplayPackage & { usages: { voidedAt: Date | null }[] };

export function replayUsages(
  packages: ReplayPackage[],
  usages: ReplayUsage[],
  scopes: Map<string, GroupPackageScope>,
): ReplayResult {
  const ordered = [...usages].sort(byLesson);
  const usedBy = new Map<string, string[]>();
  for (const u of usages)
    usedBy.set(u.packageId, [...(usedBy.get(u.packageId) ?? []), u.groupId]);
  const fits = (p: ReplayPackage, u: ReplayUsage) => {
    const scope = scopes.get(u.groupId);
    return (
      !scope || packageFitsGroup(p.tariffId, scope, usedBy.get(p.id) ?? [])
    );
  };

  const byId = new Map(packages.map((p) => [p.id, p]));
  const orphanFor = (p: ReplayPackage | undefined, u: ReplayUsage) => {
    const scope = scopes.get(u.groupId);
    return (
      !!p?.tariffId &&
      !!scope?.packageTariffId &&
      p.tariffId !== scope.packageTariffId &&
      !scope.otherTariffIds.includes(p.tariffId)
    );
  };
  const pinned = new Set(
    ordered.filter((u) => orphanFor(byId.get(u.packageId), u)).map((u) => u.id),
  );
  const kept = new Set(pinned);
  let target = new Map<string, string>();
  for (;;) {
    const sim = new Map<string, SimPackage>(
      packages.map((p) => [p.id, { ...p, usages: [] }]),
    );
    for (const u of ordered)
      if (pinned.has(u.id))
        sim.get(u.packageId)?.usages.push({ voidedAt: null });
    target = new Map();
    const fresh: string[] = [];
    for (const u of ordered) {
      if (pinned.has(u.id)) continue;
      const pick = pickPackage(
        [...sim.values()].filter((p) => fits(p, u) && !orphanFor(p, u)),
        u.date,
      );
      if (!pick) {
        fresh.push(u.id);
        continue;
      }
      pick.usages.push({ voidedAt: null });
      target.set(u.id, pick.id);
    }
    if (fresh.length === 0) break;
    fresh.forEach((id) => pinned.add(id));
  }

  const fitsCurrent = new Map<string, boolean>();
  for (const u of ordered) {
    if (pinned.has(u.id)) target.set(u.id, u.packageId);
    const current = byId.get(u.packageId);
    fitsCurrent.set(u.id, !!current && fits(current, u));
  }
  const unplaced = new Set(
    [...pinned].filter((id) => !kept.has(id) && !fitsCurrent.get(id)),
  );
  return { target, unplaced, fitsCurrent };
}
