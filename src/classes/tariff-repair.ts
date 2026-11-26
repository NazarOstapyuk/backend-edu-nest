import {
  type PackageBlockReason,
  type PackageLike,
  packageBlock,
  packageRemaining,
  pickPackage,
} from './consumption';

export interface RepairPackage extends PackageLike {
  directionId: string;
  tariffId: string | null;
  usages: { id: string; voidedAt: Date | null }[];
}

export interface RepairUsage {
  id: string;
  packageId: string;
  directionId: string;
  packageTariffId: string;
  date: Date;
  createdAt: Date;
}

export interface RepairProposal {
  targetId: string | null;
  remainingBefore: number | null;
  remainingAfter: number | null;
  reason: PackageBlockReason | null;
}

const byLesson = (a: RepairUsage, b: RepairUsage) =>
  a.date.getTime() - b.date.getTime() ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  a.id.localeCompare(b.id);

function assign(
  packages: RepairPackage[],
  usages: RepairUsage[],
  stuck: Set<string>,
) {
  const moving = new Set(
    usages.filter((u) => !stuck.has(u.id)).map((u) => u.id),
  );
  const sim = packages.map((p) => ({
    ...p,
    usages: p.usages.filter((x) => !moving.has(x.id)),
  }));
  const targets = new Map<string, { target: RepairPackage; before: number }>();
  const failed: RepairUsage[] = [];
  for (const u of usages) {
    if (!moving.has(u.id)) continue;
    const target = pickPackage(
      sim.filter(
        (p) =>
          p.directionId === u.directionId && p.tariffId === u.packageTariffId,
      ),
      u.date,
    );
    if (!target) {
      failed.push(u);
      continue;
    }
    targets.set(u.id, { target, before: packageRemaining(target) });
    target.usages.push({ id: u.id, voidedAt: null });
  }
  for (const u of failed)
    sim
      .find((p) => p.id === u.packageId)
      ?.usages.push({
        id: u.id,
        voidedAt: null,
      });
  return { sim, targets, failed };
}

export function planTariffMoves(
  packages: RepairPackage[],
  usages: RepairUsage[],
): Map<string, RepairProposal> {
  const ordered = [...usages].sort(byLesson);
  const floor = new Map(
    packages.map((p) => [p.id, Math.min(0, packageRemaining(p))]),
  );
  const stuck = new Set<string>();
  let round = assign(packages, ordered, stuck);
  for (;;) {
    const grown = stuck.size;
    round.failed.forEach((u) => stuck.add(u.id));
    for (const p of round.sim) {
      if (packageRemaining(p) >= (floor.get(p.id) ?? 0)) continue;
      const last = [...ordered]
        .reverse()
        .find((u) => round.targets.get(u.id)?.target.id === p.id);
      if (last) stuck.add(last.id);
    }
    if (stuck.size === grown) break;
    round = assign(packages, ordered, stuck);
  }

  const plan = new Map<string, RepairProposal>();
  for (const u of ordered) {
    const moved = round.targets.get(u.id);
    if (moved) {
      plan.set(u.id, {
        targetId: moved.target.id,
        remainingBefore: moved.before,
        remainingAfter: moved.before - 1,
        reason: null,
      });
      continue;
    }
    const own = round.sim.filter(
      (p) =>
        p.directionId === u.directionId && p.tariffId === u.packageTariffId,
    );
    plan.set(u.id, {
      targetId: null,
      remainingBefore: null,
      remainingAfter: null,
      reason: packageBlock(own, u.date)?.reason ?? 'used_up',
    });
  }
  return plan;
}
