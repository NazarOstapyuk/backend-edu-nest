import { Test } from '@nestjs/testing';
import {
  AccessScope,
  AttendanceStatus,
  ChargeSource,
  FinanceCategory,
  MissedLessonRule,
  PackageDiscountType,
  PermissionLevel,
  Prisma,
  Role,
} from '@prisma/client';
import { allPermissions } from '../access/access-calc';
import { PrismaService } from '../prisma/prisma.service';
import { LessonsService } from './lessons.service';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const d = (value: string) => new Prisma.Decimal(value);
const TODAY = day('2026-10-11');

const admin = {
  id: 'u1',
  role: Role.admin,
  login: 'admin',
  mustChangePassword: false,
  accessScope: AccessScope.all,
  institutionIds: [] as string[],
  scopeInstitutionIds: null as string[] | null,
  permissions: allPermissions(PermissionLevel.edit),
};
const teacher = {
  id: 't1',
  role: Role.teacher,
  login: 'teacher',
  mustChangePassword: false,
  accessScope: AccessScope.all,
  institutionIds: [] as string[],
  scopeInstitutionIds: null as string[] | null,
  permissions: {},
};

const mockPrisma = {
  classGroup: { findUnique: jest.fn() },
  lesson: { upsert: jest.fn(), findUnique: jest.fn() },
  lessonAttendance: {
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  classGroupMember: { findMany: jest.fn(), findFirst: jest.fn() },
  child: { findMany: jest.fn(), count: jest.fn() },
  package: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  packageDiscount: { findMany: jest.fn().mockResolvedValue([]) },
  sessionUsage: { create: jest.fn(), update: jest.fn() },
  charge: { create: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  allocation: { updateMany: jest.fn() },
  $queryRaw: jest.fn(),
  $executeRaw: jest.fn(),
  $transaction: jest.fn(),
};

const firstArg = <T>(fn: jest.Mock): T => (fn.mock.calls[0] as [T])[0];

const group = (over: Record<string, unknown> = {}) => ({
  id: 'g1',
  name: 'LEGO 1',
  directionId: 'd1',
  direction: {
    id: 'd1',
    name: 'LEGO',
    missedRule: MissedLessonRule.unexcused_only,
    groups: [],
  },
  teachers: [{ id: 't1' }],
  singleTariff: {
    id: 'ts',
    name: 'LEGO разове',
    category: FinanceCategory.extra_classes,
    prices: [{ price: d('300'), effectiveFrom: day('2026-01-01') }],
  },
  ...over,
});

const packageRow = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  sessionsTotal: 4,
  usedBefore: 0,
  purchaseDate: day('2026-10-01'),
  expiresAt: null,
  createdAt: new Date('2026-10-01T10:00:00Z'),
  voidedAt: null,
  needsReconciliation: false,
  extensions: [],
  usages: [],
  ...over,
});

const mark = (status: AttendanceStatus, childId = 'c1') => ({
  marks: [{ childId, status }],
});

describe('LessonsService.mark', () => {
  let service: LessonsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrisma.child.count.mockResolvedValue(0);
    mockPrisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(mockPrisma),
    );
    mockPrisma.classGroup.findUnique.mockResolvedValue(group());
    mockPrisma.child.findMany.mockImplementation(
      ({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          where.id.in.map((id) => ({ id, firstName: 'Ім', lastName: 'Пр' })),
        ),
    );
    mockPrisma.$executeRaw.mockResolvedValue(1);
    mockPrisma.$queryRaw.mockResolvedValue([{ id: 'l1' }]);
    mockPrisma.lessonAttendance.findMany.mockResolvedValue([]);
    mockPrisma.lessonAttendance.create.mockResolvedValue({ id: 'a-new' });
    mockPrisma.classGroupMember.findMany.mockResolvedValue([{ childId: 'c1' }]);
    mockPrisma.package.findMany.mockResolvedValue([packageRow()]);
    mockPrisma.charge.create.mockResolvedValue({ id: 'ch-new' });
    const module = await Test.createTestingModule({
      providers: [
        LessonsService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
      ],
    }).compile();
    service = module.get(LessonsService);
  });

  it('forbids a teacher of another group', async () => {
    await expect(
      service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.present),
        { ...teacher, id: 't2' },
        TODAY,
      ),
    ).rejects.toThrow('Not your class group');
  });

  it('forbids marking another group with only classes view', async () => {
    await expect(
      service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.present),
        {
          ...teacher,
          id: 't2',
          permissions: { classes: PermissionLevel.view },
        },
        TODAY,
      ),
    ).rejects.toThrow('Not your class group');
  });

  it('rejects a future date and an invalid date', async () => {
    await expect(
      service.mark(
        'g1',
        '2026-10-12',
        mark(AttendanceStatus.present),
        admin,
        TODAY,
      ),
    ).rejects.toThrow('Lesson date must not be in the future');
    await expect(
      service.mark(
        'g1',
        '2026-13-01',
        mark(AttendanceStatus.present),
        admin,
        TODAY,
      ),
    ).rejects.toThrow('Invalid date');
  });

  it('rejects an archived child', async () => {
    mockPrisma.child.count.mockResolvedValue(1);

    await expect(
      service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.present),
        admin,
        TODAY,
      ),
    ).rejects.toThrow('Child is archived');
    expect(mockPrisma.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
      mockPrisma.child.count.mock.invocationCallOrder[0],
    );
    expect(mockPrisma.lessonAttendance.create).not.toHaveBeenCalled();
  });

  it('rejects duplicate children', async () => {
    const dto = {
      marks: [
        { childId: 'c1', status: AttendanceStatus.present },
        { childId: 'c1', status: AttendanceStatus.present },
      ],
    };

    await expect(
      service.mark('g1', '2026-10-11', dto, admin, TODAY),
    ).rejects.toThrow('Duplicate child in marks');
  });

  it('rejects an unknown child', async () => {
    mockPrisma.child.findMany.mockResolvedValue([]);

    await expect(
      service.mark(
        'g1',
        '2026-10-11',
        { marks: [{ childId: 'ghost', status: AttendanceStatus.present }] },
        admin,
        TODAY,
      ),
    ).rejects.toThrow('Child not found');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a non-member who is not marked as guest', async () => {
    await expect(
      service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.present, 'c9'),
        admin,
        TODAY,
      ),
    ).rejects.toThrow('Child is not a member of this group on this date');
  });

  it('consumes a package session for a present member after locking', async () => {
    await service.mark(
      'g1',
      '2026-10-11',
      mark(AttendanceStatus.present),
      teacher,
      TODAY,
    );

    expect(
      firstArg<{ data: Record<string, unknown> }>(
        mockPrisma.lessonAttendance.create,
      ).data,
    ).toMatchObject({
      lessonId: 'l1',
      childId: 'c1',
      status: AttendanceStatus.present,
      isGuest: false,
      markedById: 't1',
    });
    expect(mockPrisma.sessionUsage.create).toHaveBeenCalledWith({
      data: { attendanceId: 'a-new', packageId: 'p1' },
    });
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(4);
    expect(mockPrisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mockPrisma.lessonAttendance.findMany.mock.invocationCallOrder[0],
    );
    expect(mockPrisma.$queryRaw.mock.invocationCallOrder[2]).toBeLessThan(
      mockPrisma.lessonAttendance.create.mock.invocationCallOrder[0],
    );
    expect(mockPrisma.$queryRaw.mock.invocationCallOrder[3]).toBeLessThan(
      mockPrisma.package.findMany.mock.invocationCallOrder[0],
    );
  });

  it('locks the packages of all marked children in one ordered query before any mark', async () => {
    mockPrisma.classGroupMember.findMany.mockResolvedValue([
      { childId: 'c1' },
      { childId: 'c2' },
    ]);
    await service.mark(
      'g1',
      '2026-10-11',
      {
        marks: [
          { childId: 'c2', status: AttendanceStatus.present },
          { childId: 'c1', status: AttendanceStatus.present },
        ],
      },
      teacher,
      TODAY,
    );

    const share = mockPrisma.$queryRaw.mock.calls[1] as [
      string[],
      ...unknown[],
    ];
    expect(share[0].join('?')).toContain('FROM "Child" WHERE id IN (');
    expect(share[0].join('?')).toContain('ORDER BY id FOR SHARE');
    const call = mockPrisma.$queryRaw.mock.calls[2] as [string[], ...unknown[]];
    expect(call[0].join('?')).toContain('"childId" IN (');
    expect(call[0].join('?')).toContain('ORDER BY id FOR UPDATE');
    expect(call[2]).toBe('d1');
    expect(mockPrisma.$queryRaw.mock.invocationCallOrder[2]).toBeLessThan(
      mockPrisma.lessonAttendance.create.mock.invocationCallOrder[0],
    );
  });

  it('charges a single lesson when no package is usable', async () => {
    mockPrisma.package.findMany.mockResolvedValue([]);

    await service.mark(
      'g1',
      '2026-10-11',
      mark(AttendanceStatus.present),
      admin,
      TODAY,
    );

    const charge = firstArg<{
      data: Record<string, unknown> & { amount: Prisma.Decimal };
    }>(mockPrisma.charge.create);
    expect(charge.data).toMatchObject({
      childId: 'c1',
      category: FinanceCategory.extra_classes,
      description: 'LEGO 1, 11.10.2026: разове заняття',
      periodStart: TODAY,
      periodEnd: TODAY,
      sourceType: ChargeSource.extra_session,
      sourceId: 'a-new',
      createdById: 'u1',
    });
    expect(charge.data.amount.toFixed(2)).toBe('300.00');
    expect(mockPrisma.sessionUsage.create).toHaveBeenCalledWith({
      data: { attendanceId: 'a-new', chargeId: 'ch-new' },
    });
  });

  it('does not consume an excused absence under unexcused_only', async () => {
    await service.mark(
      'g1',
      '2026-10-11',
      mark(AttendanceStatus.absent_excused),
      admin,
      TODAY,
    );

    expect(mockPrisma.lessonAttendance.create).toHaveBeenCalled();
    expect(mockPrisma.sessionUsage.create).not.toHaveBeenCalled();
  });

  it('fails without a single-lesson price', async () => {
    mockPrisma.package.findMany.mockResolvedValue([]);
    mockPrisma.classGroup.findUnique.mockResolvedValue(
      group({ singleTariff: null }),
    );

    await expect(
      service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.present),
        admin,
        TODAY,
      ),
    ).rejects.toThrow('No price for this date');
  });

  it('names the child that has neither a package nor a price', async () => {
    mockPrisma.package.findMany.mockResolvedValue([]);
    mockPrisma.classGroup.findUnique.mockResolvedValue(
      group({ singleTariff: null }),
    );
    mockPrisma.child.findMany.mockResolvedValue([
      { id: 'c1', firstName: 'Ольга', lastName: 'Коваль' },
    ]);

    const error = await service
      .mark('g1', '2026-10-11', mark(AttendanceStatus.present), admin, TODAY)
      .catch((e: { getResponse: () => unknown }) => e.getResponse());
    expect(error).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: 'No price for this date',
      childId: 'c1',
      childName: 'Коваль Ольга',
    });
  });

  describe('corrections', () => {
    const existing = (over: Record<string, unknown> = {}) => ({
      id: 'a-old',
      childId: 'c1',
      status: AttendanceStatus.present,
      isGuest: false,
      usage: { id: 'u-old', packageId: 'p1', chargeId: null, voidedAt: null },
      ...over,
    });

    it('skips an unchanged status', async () => {
      mockPrisma.lessonAttendance.findMany.mockResolvedValue([existing()]);

      await service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.present),
        admin,
        TODAY,
      );

      expect(mockPrisma.lessonAttendance.create).not.toHaveBeenCalled();
    });

    it('returns the session to the package when corrected to excused', async () => {
      mockPrisma.lessonAttendance.findMany.mockResolvedValue([existing()]);

      await service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.absent_excused),
        teacher,
        TODAY,
      );

      const voided = {
        voidedAt: expect.any(Date) as Date,
        voidedById: 't1',
        voidReason: 'Виправлення відмітки',
      };
      expect(mockPrisma.sessionUsage.update).toHaveBeenCalledWith({
        where: { id: 'u-old' },
        data: voided,
      });
      expect(mockPrisma.lessonAttendance.update).toHaveBeenCalledWith({
        where: { id: 'a-old' },
        data: voided,
      });
      expect(mockPrisma.sessionUsage.create).not.toHaveBeenCalled();
      const packageLock = mockPrisma.$queryRaw.mock.calls.findIndex(
        (c: unknown[]) =>
          (c[0] as string[]).join('?').includes('FROM "Package"'),
      );
      expect(packageLock).toBeGreaterThan(0);
      expect(
        mockPrisma.$queryRaw.mock.invocationCallOrder[packageLock],
      ).toBeLessThan(
        mockPrisma.sessionUsage.update.mock.invocationCallOrder[0],
      );
    });

    it('voids a single-lesson charge on correction', async () => {
      mockPrisma.lessonAttendance.findMany.mockResolvedValue([
        existing({
          usage: {
            id: 'u-old',
            packageId: null,
            chargeId: 'ch-old',
            voidedAt: null,
          },
        }),
      ]);
      mockPrisma.charge.findUnique.mockResolvedValue({
        id: 'ch-old',
        voidedAt: null,
      });

      await service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.absent_excused),
        admin,
        TODAY,
      );

      expect(mockPrisma.charge.update).toHaveBeenCalledWith({
        where: { id: 'ch-old' },
        data: {
          voidedAt: expect.any(Date) as Date,
          voidedById: 'u1',
          voidReason: 'Виправлення відмітки',
        },
      });
    });

    it('forbids a teacher from correcting a past lesson', async () => {
      mockPrisma.lessonAttendance.findMany.mockResolvedValue([existing()]);

      await expect(
        service.mark(
          'g1',
          '2026-10-10',
          mark(AttendanceStatus.absent_excused),
          teacher,
          TODAY,
        ),
      ).rejects.toThrow('Only the lesson day can be corrected by a teacher');
    });

    it('requires a reason for a late admin correction', async () => {
      mockPrisma.lessonAttendance.findMany.mockResolvedValue([existing()]);

      await expect(
        service.mark(
          'g1',
          '2026-10-10',
          mark(AttendanceStatus.absent_excused),
          admin,
          TODAY,
        ),
      ).rejects.toThrow('Reason is required for a late correction');
      await expect(
        service.mark(
          'g1',
          '2026-10-10',
          { ...mark(AttendanceStatus.absent_excused), reason: 'mistake' },
          admin,
          TODAY,
        ),
      ).resolves.toEqual({ lessonId: 'l1' });
    });
  });

  describe('packages of other tariffs in the same direction', () => {
    const pianoTariff = {
      id: 'tp',
      name: 'Фортепіано пакет',
      category: FinanceCategory.extra_classes,
      unit: 'package',
      isActive: true,
      packageSize: 4,
      validityDays: null,
      prices: [{ price: d('1000'), effectiveFrom: day('2026-01-01') }],
    };
    const piano = () =>
      group({
        name: 'Фортепіано',
        packageTariffId: 'tp',
        packageTariff: pianoTariff,
        direction: {
          id: 'd1',
          name: 'Додаткові заняття',
          missedRule: MissedLessonRule.unexcused_only,
          groups: [
            { id: 'g1', packageTariffId: 'tp' },
            { id: 'g2', packageTariffId: 'tm' },
          ],
        },
      });
    const minecraft = (over: Record<string, unknown> = {}) =>
      packageRow({
        id: 'pm',
        tariffId: 'tm',
        expiresAt: day('2026-10-20'),
        ...over,
      });
    const markPresent = () =>
      service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.present),
        admin,
        TODAY,
      );

    beforeEach(() => {
      mockPrisma.classGroup.findUnique.mockResolvedValue(piano());
      mockPrisma.classGroupMember.findFirst.mockResolvedValue({ id: 'm1' });
    });

    it('never writes a piano lesson off the Minecraft package', async () => {
      mockPrisma.package.findMany.mockResolvedValue([
        minecraft(),
        packageRow({ id: 'pp', tariffId: 'tp' }),
      ]);

      await markPresent();

      expect(mockPrisma.sessionUsage.create).toHaveBeenCalledWith({
        data: { attendanceId: 'a-new', packageId: 'pp' },
      });
    });

    it('charges a single lesson when only another tariff package is left', async () => {
      mockPrisma.package.findMany.mockResolvedValue([minecraft()]);

      await markPresent();

      expect(mockPrisma.sessionUsage.create).toHaveBeenCalledWith({
        data: { attendanceId: 'a-new', chargeId: 'ch-new' },
      });
    });

    it('still uses a legacy package without a tariff', async () => {
      mockPrisma.package.findMany.mockResolvedValue([
        minecraft(),
        packageRow({ id: 'legacy', tariffId: null }),
      ]);

      await markPresent();

      expect(mockPrisma.sessionUsage.create).toHaveBeenCalledWith({
        data: { attendanceId: 'a-new', packageId: 'legacy' },
      });
    });

    it('keeps using an old-tariff package this group already used', async () => {
      mockPrisma.package.findMany.mockResolvedValue([
        packageRow({
          id: 'old',
          tariffId: 't-old',
          usages: [
            { voidedAt: null, attendance: { lesson: { classGroupId: 'g1' } } },
          ],
        }),
      ]);

      await markPresent();

      expect(mockPrisma.sessionUsage.create).toHaveBeenCalledWith({
        data: { attendanceId: 'a-new', packageId: 'old' },
      });
    });

    it('never takes an old-tariff package used only by another group', async () => {
      mockPrisma.package.findMany.mockResolvedValue([
        packageRow({
          id: 'old',
          tariffId: 't-old',
          usages: [
            { voidedAt: null, attendance: { lesson: { classGroupId: 'g2' } } },
          ],
        }),
      ]);

      await markPresent();

      expect(mockPrisma.sessionUsage.create).toHaveBeenCalledWith({
        data: { attendanceId: 'a-new', chargeId: 'ch-new' },
      });
    });

    it('renews even when a package of another tariff is still usable', async () => {
      mockPrisma.package.findMany.mockResolvedValue([
        packageRow({ id: 'pp', tariffId: 'tp', usedBefore: 3 }),
        minecraft(),
      ]);
      mockPrisma.charge.create.mockResolvedValue({ id: 'ch-renew' });

      await markPresent();

      expect(mockPrisma.sessionUsage.create).toHaveBeenCalledWith({
        data: { attendanceId: 'a-new', packageId: 'pp' },
      });
      expect(
        firstArg<{ data: Record<string, unknown> }>(mockPrisma.package.create)
          .data,
      ).toMatchObject({ tariffId: 'tp', renewedByAttendanceId: 'a-new' });
    });

    it('does not renew while a legacy package is still usable', async () => {
      mockPrisma.package.findMany.mockResolvedValue([
        packageRow({ id: 'pp', tariffId: 'tp', usedBefore: 3 }),
        packageRow({
          id: 'legacy',
          tariffId: null,
          createdAt: new Date('2026-10-05T10:00:00Z'),
        }),
      ]);

      await markPresent();

      expect(mockPrisma.package.create).not.toHaveBeenCalled();
    });
  });

  describe('package renewal', () => {
    const packageTariff = {
      id: 'tp',
      name: 'LEGO пакет',
      category: FinanceCategory.extra_classes,
      unit: 'package',
      isActive: true,
      packageSize: 4,
      validityDays: null,
      prices: [{ price: d('1000'), effectiveFrom: day('2026-01-01') }],
    };

    const lastSession = () => packageRow({ usedBefore: 3 });

    beforeEach(() => {
      mockPrisma.classGroup.findUnique.mockResolvedValue(
        group({ packageTariffId: 'tp', packageTariff }),
      );
      mockPrisma.package.findMany.mockResolvedValue([lastSession()]);
      mockPrisma.classGroupMember.findFirst.mockResolvedValue({ id: 'm1' });
      mockPrisma.charge.create.mockResolvedValue({ id: 'ch-renew' });
    });

    const markPresent = () =>
      service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.present),
        admin,
        TODAY,
      );

    it('charges the next package when the last session is used', async () => {
      await markPresent();

      expect(mockPrisma.classGroupMember.findFirst).toHaveBeenCalledWith({
        where: {
          classGroupId: 'g1',
          childId: 'c1',
          startDate: { lte: day('2026-10-11') },
          endDate: null,
        },
      });
      const charge = firstArg<{ data: Record<string, unknown> }>(
        mockPrisma.charge.create,
      ).data;
      expect(charge).toMatchObject({
        childId: 'c1',
        category: FinanceCategory.extra_classes,
        amount: d('1000'),
        description: 'LEGO пакет (LEGO), 11.10.2026: автопродовження',
        sourceType: ChargeSource.extra_package,
        createdById: 'u1',
      });
      const created = firstArg<{ data: Record<string, unknown> }>(
        mockPrisma.package.create,
      ).data;
      expect(created).toMatchObject({
        id: charge.sourceId,
        childId: 'c1',
        directionId: 'd1',
        tariffId: 'tp',
        sessionsTotal: 4,
        purchaseDate: day('2026-10-11'),
        expiresAt: null,
        chargeId: 'ch-renew',
        createdById: 'u1',
        renewedByAttendanceId: 'a-new',
      });
    });

    it('renews at the discounted price', async () => {
      mockPrisma.packageDiscount.findMany.mockResolvedValueOnce([
        {
          id: 'disc',
          childId: 'c1',
          directionId: null,
          type: PackageDiscountType.discount_percent,
          value: d('20'),
          validFrom: day('2026-10-01'),
          validTo: day('2026-10-31'),
          voidedAt: null,
        },
      ]);

      await markPresent();

      expect(mockPrisma.packageDiscount.findMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          childId: { in: ['c1'] },
          voidedAt: null,
          validFrom: { lte: day('2026-10-11') },
        }) as unknown,
      });
      const charge = firstArg<{ data: Record<string, unknown> }>(
        mockPrisma.charge.create,
      ).data;
      expect(charge).toMatchObject({
        amount: d('800'),
        description:
          'LEGO пакет (LEGO), 11.10.2026: автопродовження, знижка 20%',
      });
    });

    it('does not renew while sessions are left', async () => {
      mockPrisma.package.findMany.mockResolvedValue([
        packageRow({ usedBefore: 2 }),
      ]);

      await markPresent();

      expect(mockPrisma.package.create).not.toHaveBeenCalled();
    });

    it('does not renew when another package is still usable', async () => {
      mockPrisma.package.findMany.mockResolvedValue([
        lastSession(),
        packageRow({ id: 'p2', createdAt: new Date('2026-10-05T10:00:00Z') }),
      ]);

      await markPresent();

      expect(mockPrisma.package.create).not.toHaveBeenCalled();
    });

    it('does not renew without a package tariff', async () => {
      mockPrisma.classGroup.findUnique.mockResolvedValue(group());

      await markPresent();

      expect(mockPrisma.package.create).not.toHaveBeenCalled();
    });

    it('does not renew for a child who left the group', async () => {
      mockPrisma.classGroupMember.findFirst.mockResolvedValue(null);

      await markPresent();

      expect(mockPrisma.package.create).not.toHaveBeenCalled();
      expect(mockPrisma.charge.create).not.toHaveBeenCalled();
    });

    it('does not renew when the package tariff has no price', async () => {
      mockPrisma.classGroup.findUnique.mockResolvedValue(
        group({
          packageTariffId: 'tp',
          packageTariff: { ...packageTariff, prices: [] },
        }),
      );

      await markPresent();

      expect(mockPrisma.package.create).not.toHaveBeenCalled();
    });

    it('voids an unused renewal when the lesson is corrected', async () => {
      mockPrisma.lessonAttendance.findMany.mockResolvedValue([
        {
          id: 'a-old',
          childId: 'c1',
          status: AttendanceStatus.present,
          isGuest: false,
          usage: {
            id: 'u-old',
            packageId: 'p1',
            chargeId: null,
            voidedAt: null,
          },
        },
      ]);
      mockPrisma.package.findFirst.mockResolvedValue({
        id: 'p-renew',
        chargeId: 'ch-renew',
        usages: [],
      });
      mockPrisma.charge.findUnique.mockResolvedValue({
        id: 'ch-renew',
        voidedAt: null,
      });

      await service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.absent_excused),
        admin,
        TODAY,
      );

      expect(mockPrisma.package.findFirst).toHaveBeenCalledWith({
        where: { renewedByAttendanceId: 'a-old', voidedAt: null },
        include: { usages: { where: { voidedAt: null } } },
      });
      const voided = {
        voidedAt: expect.any(Date) as Date,
        voidedById: 'u1',
        voidReason: 'Виправлення відмітки',
      };
      expect(mockPrisma.charge.update).toHaveBeenCalledWith({
        where: { id: 'ch-renew' },
        data: voided,
      });
      expect(mockPrisma.package.update).toHaveBeenCalledWith({
        where: { id: 'p-renew' },
        data: voided,
      });
    });

    it('keeps a renewal that is already in use', async () => {
      mockPrisma.lessonAttendance.findMany.mockResolvedValue([
        {
          id: 'a-old',
          childId: 'c1',
          status: AttendanceStatus.present,
          isGuest: false,
          usage: {
            id: 'u-old',
            packageId: 'p1',
            chargeId: null,
            voidedAt: null,
          },
        },
      ]);
      mockPrisma.package.findFirst.mockResolvedValue({
        id: 'p-renew',
        chargeId: 'ch-renew',
        usages: [{ id: 'u-next' }],
      });

      await service.mark(
        'g1',
        '2026-10-11',
        mark(AttendanceStatus.absent_excused),
        admin,
        TODAY,
      );

      expect(mockPrisma.package.update).not.toHaveBeenCalled();
      expect(mockPrisma.charge.update).not.toHaveBeenCalled();
    });
  });
});

describe('LessonsService.getRoster', () => {
  let service: LessonsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrisma.child.count.mockResolvedValue(0);
    const module = await Test.createTestingModule({
      providers: [
        LessonsService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
      ],
    }).compile();
    service = module.get(LessonsService);
  });

  it('reports a single tariff only when it has a price on the date', async () => {
    const group = {
      id: 'g1',
      name: 'LEGO 1',
      directionId: 'd1',
      direction: {
        id: 'd1',
        name: 'LEGO',
        missedRule: MissedLessonRule.no_charge,
        groups: [],
      },
      teachers: [{ id: 't1' }],
    };
    mockPrisma.lesson.findUnique.mockResolvedValue(null);
    mockPrisma.classGroupMember.findMany.mockResolvedValue([]);
    mockPrisma.package.findMany.mockResolvedValue([]);
    mockPrisma.classGroup.findUnique.mockResolvedValue({
      ...group,
      singleTariff: {
        prices: [{ effectiveFrom: new Date('2026-09-01'), price: '100.00' }],
      },
    });
    expect(
      (await service.getRoster('g1', '2026-10-11', admin)).hasSingleTariff,
    ).toBe(true);
    mockPrisma.classGroup.findUnique.mockResolvedValue({
      ...group,
      singleTariff: {
        prices: [{ effectiveFrom: new Date('2026-11-01'), price: '100.00' }],
      },
    });
    expect(
      (await service.getRoster('g1', '2026-10-11', admin)).hasSingleTariff,
    ).toBe(false);
  });

  it('lists members and guests with package info', async () => {
    mockPrisma.classGroup.findUnique.mockResolvedValue({
      id: 'g1',
      name: 'LEGO 1',
      directionId: 'd1',
      direction: {
        id: 'd1',
        name: 'LEGO',
        missedRule: MissedLessonRule.no_charge,
        groups: [],
      },
      teachers: [{ id: 't1' }],
    });
    mockPrisma.lesson.findUnique.mockResolvedValue({
      id: 'l1',
      conductedBy: { id: 't1', firstName: 'Olha', lastName: 'Teacher' },
      attendances: [
        {
          id: 'a2',
          childId: 'c2',
          status: AttendanceStatus.present,
          isGuest: true,
          child: { id: 'c2', firstName: 'Bob', lastName: 'Bee' },
        },
      ],
    });
    mockPrisma.classGroupMember.findMany.mockResolvedValue([
      { childId: 'c1', child: { id: 'c1', firstName: 'Ann', lastName: 'Ant' } },
    ]);
    mockPrisma.package.findMany.mockResolvedValue([
      { ...packageRow(), childId: 'c1', usages: [{ voidedAt: null }] },
    ]);

    const roster = await service.getRoster('g1', '2026-10-11', admin);

    expect(roster.lessonId).toBe('l1');
    expect(roster.hasSingleTariff).toBe(false);
    expect(roster.rows).toEqual([
      {
        child: { id: 'c1', firstName: 'Ann', lastName: 'Ant' },
        isMember: true,
        attendance: null,
        packageInfo: {
          packageId: 'p1',
          remaining: 3,
          total: 4,
          expiresAt: null,
        },
        packageBlock: null,
        packageDiscount: null,
      },
      {
        child: { id: 'c2', firstName: 'Bob', lastName: 'Bee' },
        isMember: false,
        attendance: {
          id: 'a2',
          status: AttendanceStatus.present,
          isGuest: true,
        },
        packageInfo: null,
        packageBlock: { reason: 'none', date: null, packageId: null },
        packageDiscount: null,
      },
    ]);
  });

  it('shows the discounted package price per child', async () => {
    mockPrisma.classGroup.findUnique.mockResolvedValue({
      ...group(),
      teachers: [{ id: 't1' }],
      packageTariff: {
        id: 'tp',
        name: 'LEGO пакет',
        isActive: true,
        packageSize: 4,
        validityDays: null,
        prices: [{ effectiveFrom: day('2026-01-01'), price: d('2100') }],
      },
    });
    mockPrisma.lesson.findUnique.mockResolvedValue(null);
    mockPrisma.classGroupMember.findMany.mockResolvedValue([
      { childId: 'c1', child: { id: 'c1', firstName: 'Ann', lastName: 'Ant' } },
      { childId: 'c2', child: { id: 'c2', firstName: 'Bob', lastName: 'Bee' } },
    ]);
    mockPrisma.package.findMany.mockResolvedValue([]);
    mockPrisma.packageDiscount.findMany.mockResolvedValueOnce([
      {
        id: 'disc',
        childId: 'c2',
        directionId: 'd1',
        type: PackageDiscountType.discount_amount,
        value: d('400'),
        validFrom: day('2026-10-01'),
        validTo: null,
        voidedAt: null,
      },
    ]);

    const roster = await service.getRoster('g1', '2026-10-11', admin);

    expect(roster.packageTariff?.price).toBe('2100.00');
    expect(roster.rows.map((r) => r.packageDiscount)).toEqual([
      null,
      {
        id: 'disc',
        type: 'discount_amount',
        value: '400.00',
        price: '1700.00',
      },
    ]);
  });

  it('ignores packages of another group tariff in the roster', async () => {
    mockPrisma.classGroup.findUnique.mockResolvedValue({
      ...group({
        packageTariffId: 'tp',
        direction: {
          id: 'd1',
          name: 'Додаткові заняття',
          missedRule: MissedLessonRule.no_charge,
          groups: [
            { id: 'g1', packageTariffId: 'tp' },
            { id: 'g2', packageTariffId: 'tm' },
          ],
        },
      }),
    });
    mockPrisma.lesson.findUnique.mockResolvedValue(null);
    mockPrisma.classGroupMember.findMany.mockResolvedValue([
      { childId: 'c1', child: { id: 'c1', firstName: 'Ann', lastName: 'Ant' } },
    ]);
    mockPrisma.package.findMany.mockResolvedValue([
      { ...packageRow({ id: 'pm', tariffId: 'tm' }), childId: 'c1' },
    ]);

    const roster = await service.getRoster('g1', '2026-10-11', admin);

    expect(roster.rows[0].packageInfo).toBeNull();
    expect(roster.rows[0].packageBlock).toEqual({
      reason: 'none',
      date: null,
      packageId: null,
    });
  });

  it('adds requested guests with their package info', async () => {
    mockPrisma.classGroup.findUnique.mockResolvedValue(group());
    mockPrisma.lesson.findUnique.mockResolvedValue(null);
    mockPrisma.classGroupMember.findMany.mockResolvedValue([]);
    mockPrisma.child.findMany.mockResolvedValue([
      { id: 'c9', firstName: 'Guest', lastName: 'Gee' },
    ]);
    mockPrisma.package.findMany.mockResolvedValue([
      { ...packageRow({ id: 'pg' }), childId: 'c9' },
    ]);

    const roster = await service.getRoster('g1', '2026-10-11', admin, ['c9']);

    expect(mockPrisma.child.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['c9'] }, archivedAt: null },
      select: { id: true, firstName: true, lastName: true },
    });
    expect(roster.rows).toHaveLength(1);
    expect(roster.rows[0]).toMatchObject({
      child: { id: 'c9' },
      isMember: false,
      attendance: null,
      packageInfo: { packageId: 'pg', remaining: 4 },
      packageBlock: null,
    });
  });
});
