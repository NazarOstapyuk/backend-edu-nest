import { Test } from '@nestjs/testing';
import { AccessScope, AuditAction, Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { PrismaService } from '../prisma/prisma.service';
import { PackageTariffRepairService } from './package-tariff-repair.service';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const root: AuthenticatedUser = {
  id: 'root',
  role: Role.root,
  login: 'root',
  mustChangePassword: false,
  accessScope: AccessScope.all,
  positionId: null,
  institutionIds: [],
  scopeInstitutionIds: null,
  permissions: {},
};
const admin: AuthenticatedUser = {
  ...root,
  id: 'u1',
  role: Role.admin,
  positionId: 'pos',
};

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

const groups = [
  {
    id: 'g-piano',
    name: 'Фортепіано',
    directionId: 'd1',
    packageTariffId: 'tp',
    direction: { id: 'd1', name: 'Додаткові заняття' },
  },
  {
    id: 'g-mine',
    name: 'Майнкрафт',
    directionId: 'd1',
    packageTariffId: 'tm',
    direction: { id: 'd1', name: 'Додаткові заняття' },
  },
];

const child = { id: 'c1', firstName: 'Ann', lastName: 'Ant' };

const usage = (
  id: string,
  packageId: string,
  tariffId: string,
  groupId: string,
  date: string,
) => ({
  id,
  createdAt: new Date(`${date}T10:00:00Z`),
  package: {
    id: packageId,
    tariffId,
    purchaseDate: day('2026-10-01'),
    usages: [] as {
      voidedAt: Date | null;
      attendance: { lesson: { classGroupId: string } };
    }[],
    tariff: {
      id: tariffId,
      name: tariffId === 'tp' ? 'Фортепіано 4' : 'Майнкрафт 4',
    },
  },
  attendance: {
    id: `a-${id}`,
    childId: 'c1',
    child,
    lesson: { date: day(date), classGroupId: groupId },
  },
});

const pkg = (
  id: string,
  tariffId: string,
  usageIds: string[],
  over: Record<string, unknown> = {},
) => ({
  id,
  childId: 'c1',
  directionId: 'd1',
  tariffId,
  tariff: {
    id: tariffId,
    name: tariffId === 'tp' ? 'Фортепіано 4' : 'Майнкрафт 4',
  },
  sessionsTotal: 4,
  usedBefore: 0,
  purchaseDate: day('2026-10-01'),
  expiresAt: null,
  createdAt: new Date('2026-10-01T10:00:00Z'),
  voidedAt: null,
  needsReconciliation: false,
  renewedByAttendanceId: null,
  extensions: [],
  usages: usageIds.map((u) => ({ id: u, voidedAt: null })),
  child,
  ...over,
});

let usages: ReturnType<typeof usage>[] = [];
let packages: ReturnType<typeof pkg>[] = [];

const mockPrisma = {
  classGroup: { findMany: jest.fn() },
  sessionUsage: { findMany: jest.fn(), update: jest.fn() },
  package: { findMany: jest.fn() },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
};
const mockAudit = { recordChange: jest.fn() };

describe('PackageTariffRepairService', () => {
  let service: PackageTariffRepairService;

  beforeEach(async () => {
    jest.clearAllMocks();
    usages = [
      usage(U1, 'pm', 'tm', 'g-piano', '2026-10-10'),
      usage(U2, 'pp', 'tp', 'g-piano', '2026-10-11'),
    ];
    packages = [pkg('pm', 'tm', [U1]), pkg('pp', 'tp', [U2])];
    mockPrisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(mockPrisma),
    );
    mockPrisma.classGroup.findMany.mockResolvedValue(groups);
    mockPrisma.sessionUsage.findMany.mockImplementation(
      (args: { where: { id?: { in: string[] } }; select?: unknown }) => {
        const ids = args.where.id?.in;
        const list = ids ? usages.filter((u) => ids.includes(u.id)) : usages;
        return Promise.resolve(
          args.select
            ? list.map((u) => ({ id: u.id, attendance: { childId: 'c1' } }))
            : list,
        );
      },
    );
    mockPrisma.package.findMany.mockImplementation(
      (args: { where: { renewedByAttendanceId?: { in: string[] } } }) => {
        const by = args.where.renewedByAttendanceId?.in;
        return Promise.resolve(
          by
            ? packages.filter(
                (p) =>
                  p.renewedByAttendanceId &&
                  by.includes(p.renewedByAttendanceId),
              )
            : packages,
        );
      },
    );
    const module = await Test.createTestingModule({
      providers: [
        PackageTariffRepairService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditService, useValue: mockAudit },
      ],
    }).compile();
    service = module.get(PackageTariffRepairService);
  });

  describe('preview', () => {
    it('is for root only', async () => {
      await expect(service.preview(admin)).rejects.toThrow(
        'Insufficient permissions',
      );
    });

    it('lists only usages on a package of another group tariff', async () => {
      const result = await service.preview(root);

      expect(mockPrisma.sessionUsage.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { voidedAt: null, package: { tariffId: { not: null } } },
        }),
      );
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        usageId: U1,
        child,
        lessonDate: day('2026-10-10'),
        group: { id: 'g-piano', name: 'Фортепіано' },
        current: { packageId: 'pm', tariff: { name: 'Майнкрафт 4' } },
        target: {
          packageId: 'pp',
          tariff: { name: 'Фортепіано 4' },
          remainingBefore: 3,
          remainingAfter: 2,
        },
        reason: null,
      });
    });

    it('has no target without a package of the group tariff', async () => {
      packages = [pkg('pm', 'tm', [U1])];
      usages = [usages[0]];

      const result = await service.preview(root);

      expect(result.items[0]).toMatchObject({ target: null, reason: 'none' });
    });

    it('flags renewals triggered by a mismatched usage', async () => {
      packages.push(
        pkg('renew', 'tp', [], {
          renewedByAttendanceId: `a-${U1}`,
          purchaseDate: day('2026-10-10'),
        }),
      );

      const result = await service.preview(root);

      expect(result.renewals).toEqual([
        {
          packageId: 'renew',
          child,
          tariff: { id: 'tp', name: 'Фортепіано 4' },
          purchaseDate: day('2026-10-10'),
          sessionsTotal: 4,
          remaining: 4,
          usageId: U1,
          lessonDate: day('2026-10-10'),
          group: { id: 'g-piano', name: 'Фортепіано' },
        },
      ]);
    });

    it('keeps usages on an old-tariff package of the same group', async () => {
      const old = usage(U1, 'po', 't-old', 'g-piano', '2026-10-10');
      usages = [
        {
          ...old,
          package: {
            ...old.package,
            usages: [
              {
                voidedAt: null,
                attendance: { lesson: { classGroupId: 'g-piano' } },
              },
            ],
          },
        },
      ];
      const result = await service.preview(root);
      expect(result.items).toEqual([]);
    });

    it('flags an old-tariff package that another group used', async () => {
      const old = usage(U1, 'po', 't-old', 'g-piano', '2026-10-10');
      usages = [
        {
          ...old,
          package: {
            ...old.package,
            usages: [
              {
                voidedAt: null,
                attendance: { lesson: { classGroupId: 'g-mine' } },
              },
            ],
          },
        },
      ];
      const result = await service.preview(root);
      expect(result.items.map((i) => i.usageId)).toEqual([U1]);
    });

    it('returns nothing when every usage fits', async () => {
      usages = [usages[1]];
      const result = await service.preview(root);
      expect(result).toEqual({ items: [], renewals: [] });
    });
  });

  describe('fix', () => {
    const run = (moves = [{ usageId: U1, packageId: 'pp' }]) =>
      service.fix({ moves, reason: 'Виправлення тарифу' }, root);

    it('is for root only', async () => {
      await expect(
        service.fix(
          { moves: [{ usageId: U1, packageId: 'pp' }], reason: 'x' },
          admin,
        ),
      ).rejects.toThrow('Insufficient permissions');
    });

    it('moves the usage after locking usages and packages, with an audit record', async () => {
      await expect(run()).resolves.toEqual({ moved: 1, skipped: [] });

      expect(mockPrisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 120_000, maxWait: 10_000 },
      );
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);
      const sql = (call: number) =>
        (mockPrisma.$queryRaw.mock.calls[call] as [string[]])[0].join('?');
      expect(sql(0)).toContain('FROM "Package"');
      expect(sql(1)).toContain('FROM "SessionUsage"');
      expect(mockPrisma.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
        mockPrisma.package.findMany.mock.invocationCallOrder[0],
      );
      expect(mockPrisma.sessionUsage.update).toHaveBeenCalledWith({
        where: { id: U1 },
        data: { packageId: 'pp' },
      });
      expect(mockAudit.recordChange).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          entityType: 'session-usages',
          entityId: U1,
          action: AuditAction.update,
          before: { packageId: 'pm', tariff: 'Майнкрафт 4', reason: null },
          after: {
            packageId: 'pp',
            tariff: 'Фортепіано 4',
            reason: 'Виправлення тарифу',
          },
        }),
      );
    });

    it('is idempotent', async () => {
      usages[0] = usage(U1, 'pp', 'tp', 'g-piano', '2026-10-10');

      await expect(run()).resolves.toEqual({
        moved: 0,
        skipped: [{ usageId: U1, reason: 'not_mismatched' }],
      });
      expect(mockPrisma.sessionUsage.update).not.toHaveBeenCalled();
    });

    it('skips a move whose target changed', async () => {
      await expect(run([{ usageId: U1, packageId: 'other' }])).resolves.toEqual(
        {
          moved: 0,
          skipped: [{ usageId: U1, reason: 'proposal_changed' }],
        },
      );
      expect(mockPrisma.sessionUsage.update).not.toHaveBeenCalled();
    });

    it('skips a usage without a target and an unknown usage', async () => {
      packages = [
        pkg('pm', 'tm', [U1]),
        pkg('pp', 'tp', [U2], { sessionsTotal: 1 }),
      ];
      const unknown = '33333333-3333-4333-8333-333333333333';

      await expect(
        run([
          { usageId: U1, packageId: 'pp' },
          { usageId: unknown, packageId: 'pp' },
        ]),
      ).resolves.toEqual({
        moved: 0,
        skipped: [
          { usageId: unknown, reason: 'not_found' },
          { usageId: U1, reason: 'no_target' },
        ],
      });
      expect(mockPrisma.sessionUsage.update).not.toHaveBeenCalled();
    });
  });
});
