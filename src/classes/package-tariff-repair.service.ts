import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuditAction, Prisma, Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { PrismaService } from '../prisma/prisma.service';
import {
  groupPackageScope,
  packageFitsGroup,
  packageRemaining,
  usageGroupIds,
} from './consumption';
import { FixTariffMismatchesDto } from './dto/fix-tariff-mismatches.dto';
import { type RepairUsage, planTariffMoves } from './tariff-repair';

type Db = Prisma.TransactionClient | PrismaService;

const FIX_TRANSACTION = { timeout: 120_000, maxWait: 10_000 };

const personSelect = {
  select: { id: true, firstName: true, lastName: true },
} as const;
const tariffSelect = { select: { id: true, name: true } } as const;

const usageInclude = {
  package: {
    select: {
      id: true,
      tariffId: true,
      purchaseDate: true,
      tariff: tariffSelect,
      usages: {
        select: {
          voidedAt: true,
          attendance: {
            select: { lesson: { select: { classGroupId: true } } },
          },
        },
      },
    },
  },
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
  usages: { select: { id: true, voidedAt: true } },
} satisfies Prisma.PackageInclude;

export type SkipReason =
  | 'not_found'
  | 'not_mismatched'
  | 'no_target'
  | 'proposal_changed';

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

@Injectable()
export class PackageTariffRepairService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  private async load(db: Db, usageIds?: string[]) {
    const groups = await db.classGroup.findMany({
      select: {
        id: true,
        name: true,
        directionId: true,
        packageTariffId: true,
        direction: { select: { id: true, name: true } },
      },
    });
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const scopeOf = (g: (typeof groups)[number]) =>
      groupPackageScope({
        id: g.id,
        packageTariffId: g.packageTariffId,
        direction: {
          groups: groups.filter((o) => o.directionId === g.directionId),
        },
      });

    const usages = await db.sessionUsage.findMany({
      where: {
        voidedAt: null,
        package: { tariffId: { not: null } },
        ...(usageIds ? { id: { in: usageIds } } : {}),
      },
      include: usageInclude,
    });
    const mismatched = usages.flatMap((u) => {
      const group = groupById.get(u.attendance.lesson.classGroupId);
      if (!u.package || !group?.packageTariffId) return [];
      if (
        packageFitsGroup(
          u.package.tariffId,
          scopeOf(group),
          usageGroupIds(u.package.usages),
        )
      )
        return [];
      return [
        {
          usage: u,
          pkg: u.package,
          group,
          repair: {
            id: u.id,
            packageId: u.package.id,
            directionId: group.directionId,
            packageTariffId: group.packageTariffId,
            date: u.attendance.lesson.date,
            createdAt: u.createdAt,
          } satisfies RepairUsage,
        },
      ];
    });

    const childIds = [
      ...new Set(mismatched.map((m) => m.usage.attendance.childId)),
    ];
    const packages = childIds.length
      ? await db.package.findMany({
          where: { childId: { in: childIds } },
          include: packageInclude,
        })
      : [];
    const packageById = new Map(packages.map((p) => [p.id, p]));

    const items = childIds.flatMap((childId) => {
      const own = mismatched.filter(
        (m) => m.usage.attendance.childId === childId,
      );
      const plan = planTariffMoves(
        packages.filter((p) => p.childId === childId),
        own.map((m) => m.repair),
      );
      return own.map((m) => {
        const proposal = plan.get(m.usage.id);
        const target = proposal?.targetId
          ? packageById.get(proposal.targetId)
          : undefined;
        return {
          usageId: m.usage.id,
          attendanceId: m.usage.attendance.id,
          child: m.usage.attendance.child,
          lessonDate: m.repair.date,
          group: { id: m.group.id, name: m.group.name },
          direction: m.group.direction,
          current: {
            packageId: m.pkg.id,
            tariff: m.pkg.tariff,
            purchaseDate: m.pkg.purchaseDate,
          },
          target:
            target && proposal
              ? {
                  packageId: target.id,
                  tariff: target.tariff,
                  purchaseDate: target.purchaseDate,
                  remainingBefore: proposal.remainingBefore,
                  remainingAfter: proposal.remainingAfter,
                }
              : null,
          reason: target ? null : (proposal?.reason ?? 'none'),
        };
      });
    });
    items.sort(
      (a, b) =>
        byName(a.child, b.child) ||
        a.lessonDate.getTime() - b.lessonDate.getTime(),
    );
    return items;
  }

  async preview(user: AuthenticatedUser) {
    assertRoot(user);
    const items = await this.load(this.prisma);
    const byAttendance = new Map(items.map((i) => [i.attendanceId, i]));
    const renewals = byAttendance.size
      ? await this.prisma.package.findMany({
          where: {
            voidedAt: null,
            renewedByAttendanceId: { in: [...byAttendance.keys()] },
          },
          include: { ...packageInclude, child: personSelect },
        })
      : [];
    return {
      items,
      renewals: renewals
        .map((p) => {
          const cause = byAttendance.get(p.renewedByAttendanceId ?? '');
          return {
            packageId: p.id,
            child: p.child,
            tariff: p.tariff,
            purchaseDate: p.purchaseDate,
            sessionsTotal: p.sessionsTotal,
            remaining: packageRemaining(p),
            usageId: cause?.usageId ?? null,
            lessonDate: cause?.lessonDate ?? null,
            group: cause?.group ?? null,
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
      for (const id of ids)
        if (!found.has(id)) skipped.push({ usageId: id, reason: 'not_found' });
      const selected = new Set(ids.filter((id) => found.has(id)));

      let items = selected.size ? await this.load(tx, [...selected]) : [];
      for (;;) {
        const before = selected.size;
        for (const id of [...selected]) {
          const item = items.find((i) => i.usageId === id);
          const reasonOf: SkipReason | null = !item
            ? 'not_mismatched'
            : !item.target
              ? 'no_target'
              : item.target.packageId !== expected.get(id)
                ? 'proposal_changed'
                : null;
          if (!reasonOf) continue;
          skipped.push({ usageId: id, reason: reasonOf });
          selected.delete(id);
        }
        if (selected.size === before) break;
        items = selected.size ? await this.load(tx, [...selected]) : [];
      }

      let moved = 0;
      for (const item of items) {
        if (!selected.has(item.usageId) || !item.target) continue;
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
        moved += 1;
      }
      return { moved, skipped };
    }, FIX_TRANSACTION);
  }
}
