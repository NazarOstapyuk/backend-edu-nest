import { randomUUID } from 'crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import {
  AccessScope,
  AttendanceStatus,
  ClassFormat,
  FinanceCategory,
  Gender,
  InstitutionType,
  MissedLessonRule,
  PaymentMethod,
  Prisma,
  Role,
  TariffUnit,
} from '@prisma/client';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuditModule } from '../../src/audit/audit.module';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard';
import { ClassesModule } from '../../src/classes/classes.module';
import {
  groupPackageScope,
  packageFitsGroup,
  packageRemaining,
  usageGroupIds,
} from '../../src/classes/consumption';
import type { AuthenticatedUser } from '../../src/common/types/authenticated-user.type';
import { PrismaModule } from '../../src/prisma/prisma.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { scratchUrls } from './scratch-db';

export const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

export interface Harness {
  app: INestApplication<App>;
  prisma: PrismaService;
  users: Map<string, AuthenticatedUser>;
  close: () => Promise<void>;
}

export async function createHarness(): Promise<Harness> {
  if (process.env.DATABASE_URL !== scratchUrls().scratch)
    throw new Error('Integration tests must run on the scratch database');
  const users = new Map<string, AuthenticatedUser>();
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true }),
      PrismaModule,
      AuditModule,
      ClassesModule,
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue({
      canActivate: (ctx: {
        switchToHttp: () => {
          getRequest: () => {
            headers: Record<string, string>;
            user?: AuthenticatedUser;
          };
        };
      }) => {
        const req = ctx.switchToHttp().getRequest();
        const user = users.get(req.headers['x-test-user'] ?? '');
        if (!user) return false;
        req.user = user;
        return true;
      },
    })
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
  await app.init();
  const prisma = app.get(PrismaService);
  return {
    app,
    prisma,
    users,
    close: async () => {
      await new Promise((r) => setTimeout(r, 200));
      await app.close();
      await prisma.$disconnect();
    },
  };
}

export async function resetDb(prisma: PrismaService) {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(
    `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`,
  );
}

const authUser = (
  id: string,
  role: Role,
  permissions: AuthenticatedUser['permissions'] = {},
): AuthenticatedUser => ({
  id,
  role,
  login: id,
  positionId: null,
  mustChangePassword: false,
  accessScope: AccessScope.all,
  institutionIds: [],
  scopeInstitutionIds: null,
  permissions,
});

export const GROUP_NAMES = [
  'LEGO (3-6)',
  'LEGO (1-3)',
  'Індивідуальні заняття з фортепіано',
  'Майнкрафт',
  'Малювання',
] as const;
export type GroupName = (typeof GROUP_NAMES)[number];

const SIZES: Record<GroupName, number> = {
  'LEGO (3-6)': 8,
  'LEGO (1-3)': 4,
  'Індивідуальні заняття з фортепіано': 4,
  Майнкрафт: 8,
  Малювання: 4,
};

export interface World {
  h: Harness;
  rootId: string;
  adminId: string;
  institutionId: string;
  schoolGroupId: string;
  directionId: string;
  singleTariffId: string;
  groups: Record<GroupName, { id: string; tariffId: string; size: number }>;
}

export async function seedWorld(
  h: Harness,
  missedRule: MissedLessonRule = MissedLessonRule.no_charge,
  validityDays: number | null = 60,
): Promise<World> {
  const p = h.prisma;
  const root = await p.user.create({
    data: {
      login: 'qa-root',
      password: 'x',
      role: Role.root,
      firstName: 'Root',
      lastName: 'QA',
    },
  });
  const admin = await p.user.create({
    data: {
      login: 'qa-admin',
      password: 'x',
      role: Role.admin,
      firstName: 'Admin',
      lastName: 'QA',
    },
  });
  h.users.set('root', authUser(root.id, Role.root));
  h.users.set(
    'admin',
    authUser(admin.id, Role.admin, { classes: 'edit', finance: 'edit' }),
  );
  const institution = await p.institution.create({
    data: { name: 'Центр', type: InstitutionType.kindergarten },
  });
  const schoolGroup = await p.group.create({
    data: { name: 'Сонечко', institutionId: institution.id },
  });
  const direction = await p.direction.create({
    data: { name: 'Додаткові заняття', missedRule },
  });
  const single = await p.tariff.create({
    data: {
      name: 'Разове заняття',
      category: FinanceCategory.extra_classes,
      unit: TariffUnit.session,
      prices: {
        create: {
          price: '200.00',
          effectiveFrom: day('2026-01-01'),
          createdById: root.id,
        },
      },
    },
  });
  const groups = {} as World['groups'];
  for (const name of GROUP_NAMES) {
    const size = SIZES[name];
    const tariff = await p.tariff.create({
      data: {
        name: `${name}: ${size} занять`,
        category: FinanceCategory.extra_classes,
        unit: TariffUnit.package,
        packageSize: size,
        validityDays,
        prices: {
          create: {
            price: `${size * 150}.00`,
            effectiveFrom: day('2026-01-01'),
            createdById: root.id,
          },
        },
      },
    });
    const group = await p.classGroup.create({
      data: {
        name,
        directionId: direction.id,
        format: name.startsWith('Індивідуальні')
          ? ClassFormat.individual
          : ClassFormat.group,
        singleTariffId: single.id,
        packageTariffId: tariff.id,
      },
    });
    groups[name] = { id: group.id, tariffId: tariff.id, size };
  }
  return {
    h,
    rootId: root.id,
    adminId: admin.id,
    institutionId: institution.id,
    schoolGroupId: schoolGroup.id,
    directionId: direction.id,
    singleTariffId: single.id,
    groups,
  };
}

let childSeq = 0;
export async function addChild(
  w: World,
  memberOf: GroupName[],
  start = '2026-01-01',
  lastName?: string,
) {
  childSeq += 1;
  const child = await w.h.prisma.child.create({
    data: {
      firstName: `Дитина${childSeq}`,
      lastName: lastName ?? `Прізвище${String(childSeq).padStart(4, '0')}`,
      birthDate: day('2019-05-01'),
      gender: Gender.male,
      groupId: w.schoolGroupId,
    },
  });
  for (const g of memberOf)
    await w.h.prisma.classGroupMember.create({
      data: {
        classGroupId: w.groups[g].id,
        childId: child.id,
        startDate: day(start),
        createdById: w.rootId,
      },
    });
  return child.id;
}

export const api = (w: World, as = 'root') => {
  const server = w.h.app.getHttpServer();
  return {
    get: (url: string) => request(server).get(url).set('x-test-user', as),
    post: (url: string, body: object) =>
      request(server).post(url).set('x-test-user', as).send(body),
    put: (url: string, body: object) =>
      request(server).put(url).set('x-test-user', as).send(body),
  };
};

export interface Mark {
  childId: string;
  status?: AttendanceStatus;
  isGuest?: boolean;
}

export const mark = (
  w: World,
  group: GroupName,
  date: string,
  marks: Mark[],
  reason?: string,
  as = 'root',
) =>
  api(w, as).put(`/class-groups/${w.groups[group].id}/lessons/${date}`, {
    marks: marks.map((m) => ({
      childId: m.childId,
      status: m.status ?? AttendanceStatus.present,
      ...(m.isGuest !== undefined ? { isGuest: m.isGuest } : {}),
    })),
    ...(reason ? { reason } : {}),
  });

export const roster = (w: World, group: GroupName, date: string) =>
  api(w).get(`/class-groups/${w.groups[group].id}/lessons/${date}`);

export async function buy(
  w: World,
  childId: string,
  group: GroupName,
  purchaseDate: string,
  expiresAt?: string | null,
): Promise<string> {
  const before = await w.h.prisma.package.findMany({
    where: { childId },
    select: { id: true },
  });
  const res = await api(w).post(`/children/${childId}/packages`, {
    directionId: w.directionId,
    tariffId: w.groups[group].tariffId,
    purchaseDate,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  });
  if (res.status !== 201)
    throw new Error(
      `purchase failed ${res.status} ${JSON.stringify(res.body)}`,
    );
  const after = await w.h.prisma.package.findMany({
    where: { childId, id: { notIn: before.map((b) => b.id) } },
  });
  return after[0].id;
}

export async function packagesOf(w: World, childId: string) {
  return w.h.prisma.package.findMany({
    where: { childId },
    include: {
      extensions: { select: { newExpiresAt: true, createdAt: true } },
      usages: { select: { id: true, voidedAt: true } },
      charge: true,
    },
    orderBy: [{ purchaseDate: 'asc' }, { createdAt: 'asc' }],
  });
}

export async function remainingOf(w: World, packageId: string) {
  const p = await w.h.prisma.package.findUniqueOrThrow({
    where: { id: packageId },
    include: { usages: { select: { voidedAt: true } }, extensions: true },
  });
  return packageRemaining({ ...p, extensions: p.extensions });
}

export async function activeUsageOf(
  w: World,
  group: GroupName,
  date: string,
  childId: string,
) {
  return w.h.prisma.sessionUsage.findFirst({
    where: {
      voidedAt: null,
      attendance: {
        childId,
        voidedAt: null,
        lesson: { classGroupId: w.groups[group].id, date: day(date) },
      },
    },
    include: { charge: true },
  });
}

export async function rawPackage(
  w: World,
  childId: string,
  data: {
    tariffId: string | null;
    sessionsTotal: number;
    purchaseDate: string;
    expiresAt?: string | null;
    usedBefore?: number;
    voided?: boolean;
    renewedByAttendanceId?: string;
  },
) {
  const pkg = await w.h.prisma.package.create({
    data: {
      childId,
      directionId: w.directionId,
      tariffId: data.tariffId,
      sessionsTotal: data.sessionsTotal,
      usedBefore: data.usedBefore ?? 0,
      purchaseDate: day(data.purchaseDate),
      expiresAt: data.expiresAt ? day(data.expiresAt) : null,
      createdById: w.rootId,
      renewedByAttendanceId: data.renewedByAttendanceId,
      ...(data.voided
        ? { voidedAt: new Date(), voidedById: w.rootId, voidReason: 'qa' }
        : {}),
    },
  });
  return pkg.id;
}

export async function rawUsage(
  w: World,
  group: GroupName,
  date: string,
  childId: string,
  packageId: string,
) {
  const p = w.h.prisma;
  const lesson = await p.lesson.upsert({
    where: {
      classGroupId_date: { classGroupId: w.groups[group].id, date: day(date) },
    },
    create: {
      classGroupId: w.groups[group].id,
      date: day(date),
      conductedById: w.rootId,
    },
    update: {},
  });
  const attendance = await p.lessonAttendance.create({
    data: {
      lessonId: lesson.id,
      childId,
      status: AttendanceStatus.present,
      markedById: w.rootId,
    },
  });
  const usage = await p.sessionUsage.create({
    data: { attendanceId: attendance.id, packageId },
  });
  return { usageId: usage.id, attendanceId: attendance.id };
}

export async function pay(w: World, childId: string, amount: string) {
  const p = w.h.prisma;
  const charge = await p.charge.findFirst({
    where: { childId, voidedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  const payment = await p.payment.create({
    data: {
      childId,
      amount,
      method: PaymentMethod.cash,
      reference: randomUUID(),
      receivedAt: new Date('2026-09-01T10:00:00Z'),
      createdById: w.rootId,
    },
  });
  if (charge)
    await p.allocation.create({
      data: {
        paymentId: payment.id,
        chargeId: charge.id,
        amount: Prisma.Decimal.min(charge.amount, amount),
        createdById: w.rootId,
      },
    });
  return payment.id;
}

export async function moneySnapshot(w: World) {
  const p = w.h.prisma;
  const [charges, payments, allocations] = await Promise.all([
    p.charge.findMany({ orderBy: { id: 'asc' } }),
    p.payment.findMany({ orderBy: { id: 'asc' } }),
    p.allocation.findMany({ orderBy: { id: 'asc' } }),
  ]);
  return JSON.stringify({ charges, payments, allocations });
}

export async function remainingMap(w: World) {
  const all = await w.h.prisma.package.findMany({
    include: { usages: { select: { voidedAt: true } }, extensions: true },
  });
  return new Map(all.map((p) => [p.id, packageRemaining(p)]));
}

export async function misfits(w: World) {
  const p = w.h.prisma;
  const groups = await p.classGroup.findMany({
    select: { id: true, directionId: true, packageTariffId: true },
  });
  const usages = await p.sessionUsage.findMany({
    where: { voidedAt: null, packageId: { not: null } },
    include: {
      attendance: { include: { lesson: true } },
      package: {
        include: {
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
    },
  });
  return usages.filter((u) => {
    const g = groups.find((x) => x.id === u.attendance.lesson.classGroupId)!;
    if (!g.packageTariffId) return false;
    const scope = groupPackageScope({
      id: g.id,
      packageTariffId: g.packageTariffId,
      direction: {
        groups: groups.filter((o) => o.directionId === g.directionId),
      },
    });
    return !packageFitsGroup(
      u.package!.tariffId,
      scope,
      usageGroupIds(u.package!.usages),
    );
  });
}
