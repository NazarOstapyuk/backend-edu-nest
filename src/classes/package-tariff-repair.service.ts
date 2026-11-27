import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuditAction, Prisma, Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { PrismaService } from '../prisma/prisma.service';
import { type GroupPackageScope, groupPackageScope } from './consumption';
import { FixTariffMismatchesDto } from './dto/fix-tariff-mismatches.dto';
import { type ReplayUsage, replayUsages } from './tariff-repair';

type Db = Prisma.TransactionClient | PrismaService;

const FIX_TRANSACTION = { timeout: 120_000, maxWait: 10_000 };

const personSelect = {
  select: { id: true, firstName: true, lastName: true },
} as const;
const tariffSelect = { select: { id: true, name: true } } as const;

const usageInclude = {
  attendance: {
    select: {
      id: true,
      childId: true,
      child: personSelect,
      lesson: { select: { date: true, classGroupId: true } },
    },
  },
} satisfies Prisma.SessionUsageInclude;

const packageInclude = {
  tariff: tariffSelect,
  extensions: { select: { newExpiresAt: true, createdAt: true } },
} satisfies Prisma.PackageInclude;

export type SkipReason =
  | 'not_found'
  | 'not_mismatched'
  | 'no_target'
  | 'proposal_changed'
  | 'would_overfill';

const assertRoot = (user: AuthenticatedUser) => {
  if (user.role !== Role.root)
    throw new ForbiddenException('Insufficient permissions');
};

const byName = (
  a: { lastName: string; firstName: string },
  b: { lastName: string; firstName: string },
) =>
  `${a.lastName} ${a.firstName}`.localeCompare(
    `${b.lastName} ${b.firstName}`,
    'uk',
  );

export interface Person {
  id: string;
  firstName: string;
  lastName: string;
}

export interface Named {
  id: string;
  name: string;
}

export interface RepairMove {
  usageId: string;
  attendanceId: string;
  child: Person;
  lessonDate: Date;
  group: Named;
  direction: Named;
  mismatched: boolean;
  current: {
    packageId: string;
    tariff: Named | null;
    purchaseDate: Date | null;
  };
  target: {
    packageId: string;
    tariff: Named | null;
    purchaseDate: Date;
    remainingBefore: number;
    remainingAfter: number;
  };
}

export interface RepairDeficit {
  child: Person;
  direction: Named;
  group: Named;
  tariff: Named | null;
  count: number;
  dates: Date[];
  usageIds: string[];
}

interface Planned {
  usageId: string;
  attendanceId: string;
  lessonDate: Date;
  packageId: string;
  target: string;
  unplaced: boolean;
  fits: boolean;
}

@Injectable()
export class PackageTariffRepairService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  private async load(db: Db, childIds?: string[]) {
    const groups = await db.classGroup.findMany({
      select: {
        id: true,
        name: true,
        directionId: true,
        packageTariffId: true,
        packageTariff: tariffSelect,
        direction: { select: { id: true, name: true } },
      },
    });
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const scopes = new Map<string, GroupPackageScope>(
      groups.map((g) => [
        g.id,
        groupPackageScope({
          id: g.id,
          packageTariffId: g.packageTariffId,
          direction: {
            groups: groups.filter((o) => o.directionId === g.directionId),
          },
        }),
      ]),
    );

    const usages = (
      await db.sessionUsage.findMany({
        where: {
          voidedAt: null,
          packageId: { not: null },
          ...(childIds ? { attendance: { childId: { in: childIds } } } : {}),
        },
        include: usageInclude,
      })
    ).filter((u) => groupById.has(u.attendance.lesson.classGroupId));
    const children = [...new Set(usages.map((u) => u.attendance.childId))];
    const packages = children.length
      ? await db.package.findMany({
          where: { childId: { in: children } },
          include: packageInclude,
        })
      : [];
    const packageById = new Map(packages.map((p) => [p.id, p]));
    const usedCount = new Map<string, number>();
    for (const u of usages)
      usedCount.set(u.packageId!, (usedCount.get(u.packageId!) ?? 0) + 1);
    const capacity = (id: string) => {
      const p = packageById.get(id);
      return p ? p.sessionsTotal - p.usedBefore : 0;
    };

    const sets = new Map<string, typeof usages>();
    for (const u of usages) {
      const group = groupById.get(u.attendance.lesson.classGroupId)!;
      const key = `${u.attendance.childId}|${group.directionId}`;
      sets.set(key, [...(sets.get(key) ?? []), u]);
    }

    const plan = new Map<string, Planned>();
    const usageById = new Map(usages.map((u) => [u.id, u]));
    for (const [key, list] of sets) {
      const [childId, directionId] = key.split('|');
      const replay: ReplayUsage[] = list.map((u) => ({
        id: u.id,
        packageId: u.packageId!,
        groupId: u.attendance.lesson.classGroupId,
        date: u.attendance.lesson.date,
        createdAt: u.createdAt,
      }));
      const result = replayUsages(
        packages.filter(
          (p) => p.childId === childId && p.directionId === directionId,
        ),
        replay,
        scopes,
      );
      if (![...result.fitsCurrent.values()].some((f) => !f)) continue;
      for (const u of list)
        plan.set(u.id, {
          usageId: u.id,
          attendanceId: u.attendance.id,
          lessonDate: u.attendance.lesson.date,
          packageId: u.packageId!,
          target: result.target.get(u.id) ?? u.packageId!,
          unplaced: result.unplaced.has(u.id),
          fits: result.fitsCurrent.get(u.id) ?? true,
        });
    }

    const finalCount = new Map(usedCount);
    for (const p of plan.values()) {
      if (p.target === p.packageId) continue;
      finalCount.set(p.packageId, (finalCount.get(p.packageId) ?? 0) - 1);
      finalCount.set(p.target, (finalCount.get(p.target) ?? 0) + 1);
    }

    const items: RepairMove[] = [...plan.values()]
      .filter((p) => p.target !== p.packageId)
      .map((p) => {
        const u = usageById.get(p.usageId)!;
        const group = groupById.get(u.attendance.lesson.classGroupId)!;
        const current = packageById.get(p.packageId);
        const target = packageById.get(p.target)!;
        return {
          usageId: p.usageId,
          attendanceId: p.attendanceId,
          child: u.attendance.child,
          lessonDate: p.lessonDate,
          group: { id: group.id, name: group.name },
          direction: group.direction,
          mismatched: !p.fits,
          current: {
            packageId: p.packageId,
            tariff: current?.tariff ?? null,
            purchaseDate: current?.purchaseDate ?? null,
          },
          target: {
            packageId: target.id,
            tariff: target.tariff,
            purchaseDate: target.purchaseDate,
            remainingBefore:
              capacity(target.id) - (usedCount.get(target.id) ?? 0),
            remainingAfter:
              capacity(target.id) - (finalCount.get(target.id) ?? 0),
          },
        };
      })
      .sort(
        (a, b) =>
          byName(a.child, b.child) ||
          a.lessonDate.getTime() - b.lessonDate.getTime(),
      );

    const deficitMap = new Map<string, RepairDeficit>();
    for (const p of plan.values()) {
      if (!p.unplaced || p.fits) continue;
      const u = usageById.get(p.usageId)!;
      const group = groupById.get(u.attendance.lesson.classGroupId)!;
      const key = `${u.attendance.childId}|${group.id}`;
      const row = deficitMap.get(key) ?? {
        child: u.attendance.child,
        direction: group.direction,
        group: { id: group.id, name: group.name },
        tariff: group.packageTariff,
        count: 0,
        dates: [],
        usageIds: [],
      };
      row.count += 1;
      row.dates.push(p.lessonDate);
      row.usageIds.push(p.usageId);
      deficitMap.set(key, row);
    }
    const deficits = [...deficitMap.values()]
      .map((d) => ({
        ...d,
        dates: [...d.dates].sort((a, b) => a.getTime() - b.getTime()),
      }))
      .sort(
        (a, b) =>
          byName(a.child, b.child) ||
          a.group.name.localeCompare(b.group.name, 'uk'),
      );

    const mismatched = [...plan.values()].filter((p) => !p.fits);
    return { items, deficits, plan, usedCount, capacity, mismatched };
  }

  async preview(user: AuthenticatedUser) {
    assertRoot(user);
    const { items, deficits, mismatched } = await this.load(this.prisma);
    const causes = new Map(mismatched.map((m) => [m.attendanceId, m]));
    const renewals = causes.size
      ? await this.prisma.package.findMany({
          where: {
            voidedAt: null,
            renewedByAttendanceId: { in: [...causes.keys()] },
          },
          include: {
            ...packageInclude,
            child: personSelect,
            usages: { select: { voidedAt: true } },
          },
        })
      : [];
    return {
      summary: {
        mismatched: mismatched.length,
        moves: items.length,
        unplaced: deficits.reduce((sum, d) => sum + d.count, 0),
      },
      items,
      deficits,
      renewals: renewals
        .map((p) => {
          const cause = causes.get(p.renewedByAttendanceId ?? '');
          const move = items.find((i) => i.usageId === cause?.usageId);
          return {
            packageId: p.id,
            child: p.child,
            tariff: p.tariff,
            purchaseDate: p.purchaseDate,
            sessionsTotal: p.sessionsTotal,
            remaining:
              p.sessionsTotal -
              p.usedBefore -
              p.usages.filter((u) => !u.voidedAt).length,
            usageId: cause?.usageId ?? null,
            lessonDate: cause?.lessonDate ?? null,
            group: move?.group ?? null,
          };
        })
        .sort((a, b) => byName(a.child, b.child)),
    };
  }

  async fix(dto: FixTariffMismatchesDto, user: AuthenticatedUser) {
    assertRoot(user);
    const expected = new Map(dto.moves.map((m) => [m.usageId, m.packageId]));
    const ids = [...expected.keys()].sort();
    const reason = dto.reason.trim();

    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.sessionUsage.findMany({
        where: { id: { in: ids } },
        select: { id: true, attendance: { select: { childId: true } } },
      });
      const childIds = [
        ...new Set(rows.map((r) => r.attendance.childId)),
      ].sort();
      if (childIds.length)
        await tx.$queryRaw`SELECT id FROM "Package" WHERE "childId" IN (${Prisma.join(childIds)}) ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "SessionUsage" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;

      const skipped: { usageId: string; reason: SkipReason }[] = [];
      const found = new Set(rows.map((r) => r.id));
      const loaded = childIds.length ? await this.load(tx, childIds) : null;
      const accepted: RepairMove[] = [];
      for (const id of ids) {
        if (!found.has(id) || !loaded) {
          skipped.push({ usageId: id, reason: 'not_found' });
          continue;
        }
        const item = loaded.items.find((i) => i.usageId === id);
        if (!item) {
          skipped.push({
            usageId: id,
            reason: loaded.plan.get(id)?.unplaced
              ? 'no_target'
              : 'not_mismatched',
          });
          continue;
        }
        if (item.target.packageId !== expected.get(id)) {
          skipped.push({ usageId: id, reason: 'proposal_changed' });
          continue;
        }
        accepted.push(item);
      }

      while (loaded && accepted.length) {
        const count = new Map(loaded.usedCount);
        for (const m of accepted) {
          const from = m.current.packageId;
          const to = m.target.packageId;
          count.set(from, (count.get(from) ?? 0) - 1);
          count.set(to, (count.get(to) ?? 0) + 1);
        }
        const over = [...count.entries()].find(
          ([id, n]) =>
            n > Math.max(loaded.capacity(id), loaded.usedCount.get(id) ?? 0),
        );
        if (!over) break;
        const drop = accepted
          .filter((m) => m.target.packageId === over[0])
          .sort((a, b) => b.lessonDate.getTime() - a.lessonDate.getTime())[0];
        accepted.splice(accepted.indexOf(drop), 1);
        skipped.push({ usageId: drop.usageId, reason: 'would_overfill' });
      }

      for (const item of accepted) {
        await tx.sessionUsage.update({
          where: { id: item.usageId },
          data: { packageId: item.target.packageId },
        });
        await this.audit.recordChange(tx, {
          actorId: user.id,
          entityType: 'session-usages',
          entityId: item.usageId,
          action: AuditAction.update,
          before: {
            packageId: item.current.packageId,
            tariff: item.current.tariff?.name ?? null,
            reason: null,
          },
          after: {
            packageId: item.target.packageId,
            tariff: item.target.tariff?.name ?? null,
            reason,
          },
          fields: ['packageId', 'tariff', 'reason'],
        });
      }
      return { moved: accepted.length, skipped };
    }, FIX_TRANSACTION);
  }
}
