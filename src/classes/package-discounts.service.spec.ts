import { Test } from '@nestjs/testing';
import {
  AccessScope,
  AuditAction,
  ChargeSource,
  FinanceCategory,
  PackageDiscountType,
  Prisma,
  Role,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { PrismaService } from '../prisma/prisma.service';
import { PackageDiscountsService } from './package-discounts.service';
import { PackagesService } from './packages.service';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const d = (value: string) => new Prisma.Decimal(value);

const actor: AuthenticatedUser = {
  id: 'u1',
  role: Role.admin,
  login: 'admin',
  mustChangePassword: false,
  accessScope: AccessScope.all,
  positionId: 'pos-1',
  institutionIds: [],
  scopeInstitutionIds: null,
  permissions: {},
};

const mockPrisma = {
  child: { findUnique: jest.fn(), findFirst: jest.fn() },
  direction: { findUnique: jest.fn() },
  tariff: { findUnique: jest.fn() },
  classGroup: { findFirst: jest.fn() },
  packageDiscount: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    updateMany: jest.fn(),
  },
  package: { findUnique: jest.fn(), update: jest.fn() },
  charge: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  allocation: { create: jest.fn(), updateMany: jest.fn(), findMany: jest.fn() },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
};
const mockAudit = { recordChange: jest.fn() };
const mockPackages = { listForChild: jest.fn() };

const firstArg = <T>(fn: jest.Mock, call = 0): T =>
  (fn.mock.calls[call] as [T])[0];

const discount = (over: Record<string, unknown> = {}) => ({
  id: 'disc',
  childId: 'child-1',
  directionId: 'd1',
  tariffId: null,
  type: PackageDiscountType.discount_amount,
  value: d('400'),
  validFrom: day('2026-11-26'),
  validTo: null,
  reason: 'Друга дитина',
  voidedAt: null,
  ...over,
});

const pkg = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  childId: 'child-1',
  directionId: 'd1',
  tariffId: 'tp',
  chargeId: 'c-old',
  purchaseDate: day('2026-11-03'),
  renewedByAttendanceId: null,
  voidedAt: null,
  direction: { name: 'Малювання' },
  tariff: {
    id: 'tp',
    name: 'Пакет 4',
    prices: [{ price: d('2100'), effectiveFrom: day('2026-01-01') }],
  },
  ...over,
});

const allocation = (id: string, paymentId: string, amount: string) => ({
  id,
  paymentId,
  amount: d(amount),
  voidedAt: null,
});

const charge = (allocations: ReturnType<typeof allocation>[] = []) => ({
  id: 'c-old',
  childId: 'child-1',
  category: FinanceCategory.extra_classes,
  amount: d('2100'),
  description: 'Пакет 4 (Малювання), 03.11.2026',
  periodStart: day('2026-11-03'),
  periodEnd: day('2026-11-03'),
  voidedAt: null,
  allocations,
});

describe('PackageDiscountsService', () => {
  let service: PackageDiscountsService;

  beforeEach(async () => {
    jest.resetAllMocks();
    mockPrisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(mockPrisma),
    );
    mockPrisma.child.findUnique.mockResolvedValue({ id: 'child-1' });
    mockPrisma.direction.findUnique.mockResolvedValue({ id: 'd1' });
    mockPrisma.packageDiscount.findMany.mockResolvedValue([]);
    mockPrisma.packageDiscount.findUnique.mockResolvedValue(discount());
    mockPrisma.packageDiscount.create.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) => ({ id: 'new', ...data }),
    );
    mockPrisma.packageDiscount.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.package.findUnique.mockResolvedValue(pkg());
    mockPrisma.classGroup.findFirst.mockResolvedValue({ id: 'g1' });
    mockPrisma.allocation.findMany.mockResolvedValue([]);
    mockPrisma.charge.findUnique.mockResolvedValue(charge());
    mockPrisma.charge.create.mockResolvedValue({ id: 'c-new' });
    mockPackages.listForChild.mockResolvedValue([]);
    const module = await Test.createTestingModule({
      providers: [
        PackageDiscountsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditService, useValue: mockAudit },
        { provide: PackagesService, useValue: mockPackages },
      ],
    }).compile();
    service = module.get(PackageDiscountsService);
  });

  describe('create', () => {
    const dto = {
      directionId: 'd1',
      type: PackageDiscountType.discount_amount,
      value: '400',
      validFrom: '2026-11-26',
      reason: 'Друга дитина',
    };

    it('creates a discount and records it in the audit', async () => {
      await service.create('child-1', dto, actor);

      const data = firstArg<{ data: Record<string, unknown> }>(
        mockPrisma.packageDiscount.create,
      ).data;
      expect(data).toMatchObject({
        childId: 'child-1',
        directionId: 'd1',
        type: PackageDiscountType.discount_amount,
        validFrom: day('2026-11-26'),
        validTo: null,
        createdById: 'u1',
      });
      expect((data.value as Prisma.Decimal).toFixed(2)).toBe('400.00');
      expect(mockAudit.recordChange).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          entityType: 'package-discounts',
          action: AuditAction.create,
        }),
      );
    });

    it('refuses a percent above 100', async () => {
      await expect(
        service.create(
          'child-1',
          {
            ...dto,
            type: PackageDiscountType.discount_percent,
            value: '120',
          },
          actor,
        ),
      ).rejects.toThrow('Invalid discount value');
    });

    it('refuses an end before the start', async () => {
      await expect(
        service.create('child-1', { ...dto, validTo: '2026-11-01' }, actor),
      ).rejects.toThrow('End date must not be before start date');
    });

    it('refuses an overlapping discount for the same direction', async () => {
      mockPrisma.packageDiscount.findMany.mockResolvedValue([
        discount({ validFrom: day('2026-10-01') }),
      ]);
      await expect(service.create('child-1', dto, actor)).rejects.toThrow(
        'Discount overlaps another discount',
      );
      expect(mockPrisma.packageDiscount.create).not.toHaveBeenCalled();
    });

    it('scopes a discount to a package tariff of the direction', async () => {
      mockPrisma.tariff.findUnique.mockResolvedValue({
        id: 'tp',
        institutionId: null,
        isActive: true,
      });
      await service.create('child-1', { ...dto, tariffId: 'tp' }, actor);

      expect(mockPrisma.classGroup.findFirst).toHaveBeenCalledWith({
        where: { directionId: 'd1', packageTariffId: 'tp', isActive: true },
        select: { id: true },
      });
      expect(mockPrisma.packageDiscount.findMany).toHaveBeenCalledWith({
        where: {
          childId: 'child-1',
          directionId: 'd1',
          tariffId: 'tp',
          voidedAt: null,
        },
      });
      expect(
        firstArg<{ data: Record<string, unknown> }>(
          mockPrisma.packageDiscount.create,
        ).data,
      ).toMatchObject({ directionId: 'd1', tariffId: 'tp' });
    });

    it('checks overlaps only within the same direction and tariff', async () => {
      await service.create('child-1', dto, actor);
      expect(mockPrisma.packageDiscount.findMany).toHaveBeenCalledWith({
        where: {
          childId: 'child-1',
          directionId: 'd1',
          tariffId: null,
          voidedAt: null,
        },
      });
    });

    it('refuses a tariff without a direction', async () => {
      await expect(
        service.create(
          'child-1',
          { ...dto, directionId: null, tariffId: 'tp' },
          actor,
        ),
      ).rejects.toThrow('Tariff is not a package of this direction');
    });

    it('refuses a tariff the direction does not offer', async () => {
      mockPrisma.tariff.findUnique.mockResolvedValue({
        id: 'tp',
        institutionId: null,
        isActive: true,
      });
      mockPrisma.classGroup.findFirst.mockResolvedValue(null);
      await expect(
        service.create('child-1', { ...dto, tariffId: 'tp' }, actor),
      ).rejects.toThrow('Tariff is not a package of this direction');
      expect(mockPrisma.packageDiscount.create).not.toHaveBeenCalled();
    });

    it('refuses an inactive tariff', async () => {
      mockPrisma.tariff.findUnique.mockResolvedValue({
        id: 'tp',
        institutionId: null,
        isActive: false,
      });
      await expect(
        service.create('child-1', { ...dto, tariffId: 'tp' }, actor),
      ).rejects.toThrow('Tariff is not active');
      expect(mockPrisma.packageDiscount.create).not.toHaveBeenCalled();
    });

    it('refuses an unknown tariff', async () => {
      mockPrisma.tariff.findUnique.mockResolvedValue(null);
      await expect(
        service.create('child-1', { ...dto, tariffId: 'tp' }, actor),
      ).rejects.toThrow('Tariff not found');
    });

    it('refuses an unknown direction', async () => {
      mockPrisma.direction.findUnique.mockResolvedValue(null);
      await expect(service.create('child-1', dto, actor)).rejects.toThrow(
        'Direction not found',
      );
    });
  });

  describe('void', () => {
    it('voids with a reason', async () => {
      await service.void('disc', 'Помилка', actor);
      expect(mockPrisma.packageDiscount.updateMany).toHaveBeenCalledWith({
        where: { id: 'disc', voidedAt: null },
        data: expect.objectContaining({
          voidedById: 'u1',
          voidReason: 'Помилка',
        }) as unknown,
      });
    });

    it('refuses a voided discount', async () => {
      mockPrisma.packageDiscount.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.void('disc', 'x', actor)).rejects.toThrow(
        'Discount is voided',
      );
    });
  });

  describe('price', () => {
    it('returns the base and the discounted price', async () => {
      mockPrisma.tariff.findUnique.mockResolvedValue(pkg().tariff);
      mockPrisma.packageDiscount.findMany.mockResolvedValue([discount()]);
      await expect(
        service.price(
          'child-1',
          { directionId: 'd1', tariffId: 'tp', date: '2026-11-26' },
          actor,
        ),
      ).resolves.toEqual({
        basePrice: '2100.00',
        price: '1700.00',
        discount: { id: 'disc', type: 'discount_amount', value: '400.00' },
      });
    });

    it('refuses a tariff the direction does not offer', async () => {
      mockPrisma.tariff.findUnique.mockResolvedValue(pkg().tariff);
      mockPrisma.classGroup.findFirst.mockResolvedValue(null);
      await expect(
        service.price(
          'child-1',
          { directionId: 'd1', tariffId: 'tp', date: '2026-11-26' },
          actor,
        ),
      ).rejects.toThrow('Tariff is not a package of this direction');
    });

    it('hides a tariff of an institution outside the scope', async () => {
      mockPrisma.child.findFirst.mockResolvedValue({ id: 'child-1' });
      mockPrisma.tariff.findUnique.mockResolvedValue({
        ...pkg().tariff,
        institutionId: 'inst-b',
      });
      await expect(
        service.price(
          'child-1',
          { directionId: 'd1', tariffId: 'tp', date: '2026-11-26' },
          {
            ...actor,
            accessScope: AccessScope.institutions,
            institutionIds: ['inst-a'],
            scopeInstitutionIds: ['inst-a'],
          },
        ),
      ).rejects.toThrow('Tariff not found');
    });

    it('ignores a discount for another tariff of the direction', async () => {
      mockPrisma.tariff.findUnique.mockResolvedValue(pkg().tariff);
      mockPrisma.packageDiscount.findMany.mockResolvedValue([
        discount({ tariffId: 'tm' }),
      ]);
      const result = await service.price(
        'child-1',
        { directionId: 'd1', tariffId: 'tp', date: '2026-11-26' },
        actor,
      );
      expect(result).toMatchObject({ price: '2100.00', discount: null });
    });

    it('returns the base price without a discount', async () => {
      mockPrisma.tariff.findUnique.mockResolvedValue(pkg().tariff);
      const result = await service.price(
        'child-1',
        { directionId: 'd1', tariffId: 'tp', date: '2026-11-26' },
        actor,
      );
      expect(result).toMatchObject({ price: '2100.00', discount: null });
    });
  });

  describe('apply to a sold package', () => {
    const run = () => service.apply('disc', { packageId: 'p1' }, actor);

    it('replaces an unpaid charge with the discounted one', async () => {
      await run();

      expect(mockPrisma.charge.update).toHaveBeenCalledWith({
        where: { id: 'c-old' },
        data: expect.objectContaining({
          voidReason: 'Перераховано зі знижкою: Друга дитина',
        }) as unknown,
      });
      const created = firstArg<{ data: Record<string, unknown> }>(
        mockPrisma.charge.create,
      ).data;
      expect(created).toMatchObject({
        childId: 'child-1',
        category: FinanceCategory.extra_classes,
        description: 'Пакет 4 (Малювання), 03.11.2026, знижка 400,00 грн',
        sourceType: ChargeSource.extra_package,
        sourceId: 'p1',
        periodStart: day('2026-11-03'),
      });
      expect((created.amount as Prisma.Decimal).toFixed(2)).toBe('1700.00');
      expect(mockPrisma.package.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { chargeId: 'c-new' },
      });
      expect(mockPrisma.allocation.create).not.toHaveBeenCalled();
      expect(mockPackages.listForChild).toHaveBeenCalledWith('child-1');
    });

    it('moves the paid part of a partly paid charge', async () => {
      mockPrisma.charge.findUnique.mockResolvedValue(
        charge([allocation('a1', 'pay-1', '1000')]),
      );
      await run();

      expect(mockPrisma.allocation.updateMany).toHaveBeenCalledWith({
        where: { chargeId: 'c-old', voidedAt: null },
        data: expect.anything() as unknown,
      });
      const moved = firstArg<{ data: Record<string, unknown> }>(
        mockPrisma.allocation.create,
      ).data;
      expect(moved).toMatchObject({
        paymentId: 'pay-1',
        chargeId: 'c-new',
        createdById: 'u1',
      });
      expect((moved.amount as Prisma.Decimal).toFixed(2)).toBe('1000.00');
    });

    it('caps a fully paid charge at the new price and frees the rest', async () => {
      mockPrisma.charge.findUnique.mockResolvedValue(
        charge([
          allocation('a1', 'pay-1', '1500'),
          allocation('a2', 'pay-2', '600'),
        ]),
      );

      const preview = await service.previewApply(
        'disc',
        { packageId: 'p1' },
        actor,
      );
      expect(preview).toEqual({
        packageId: 'p1',
        currentAmount: '2100.00',
        newAmount: '1700.00',
        paid: '2100.00',
        released: '400.00',
      });

      await run();
      expect(mockPrisma.allocation.create).toHaveBeenCalledTimes(2);
      const second = firstArg<{ data: Record<string, unknown> }>(
        mockPrisma.allocation.create,
        1,
      ).data;
      expect(second.paymentId).toBe('pay-2');
      expect((second.amount as Prisma.Decimal).toFixed(2)).toBe('200.00');
    });

    it('locks the payments of the charge before the charge', async () => {
      mockPrisma.allocation.findMany.mockResolvedValue([
        { paymentId: 'pay-2' },
        { paymentId: 'pay-1' },
        { paymentId: 'pay-2' },
      ]);
      await run();
      const sqls = (mockPrisma.$queryRaw.mock.calls as [string[]][]).map((c) =>
        c[0].join('?'),
      );
      const paymentLock = sqls.findIndex((s) => s.includes('"Payment"'));
      const chargeLock = sqls.findIndex((s) => s.includes('"Charge"'));
      expect(sqls[0]).toContain('"Package"');
      expect(paymentLock).toBeGreaterThan(0);
      expect(paymentLock).toBeLessThan(chargeLock);
      expect(sqls[paymentLock]).toContain('ORDER BY id FOR UPDATE');
    });

    it('records the previous discount in the audit', async () => {
      mockPrisma.charge.findUnique.mockResolvedValue({
        ...charge(),
        description: 'Пакет 4 (Малювання), 03.11.2026, знижка 10%',
      });
      await run();
      expect(mockAudit.recordChange).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          before: { price: '2100.00', discount: 'знижка 10%' },
          after: { price: '1700.00', discount: 'знижка 400,00 грн' },
        }),
      );
    });

    it('keeps the auto-renewal mark in the description', async () => {
      mockPrisma.package.findUnique.mockResolvedValue(
        pkg({ renewedByAttendanceId: 'att-1' }),
      );
      await run();
      expect(
        firstArg<{ data: { description: string } }>(mockPrisma.charge.create)
          .data.description,
      ).toBe(
        'Пакет 4 (Малювання), 03.11.2026: автопродовження, знижка 400,00 грн',
      );
    });

    it('refuses when the price is already discounted', async () => {
      mockPrisma.charge.findUnique.mockResolvedValue({
        ...charge(),
        amount: d('1700'),
      });
      await expect(run()).rejects.toThrow('Discount does not lower the price');
      expect(mockPrisma.charge.create).not.toHaveBeenCalled();
    });

    it('refuses a voided package', async () => {
      mockPrisma.package.findUnique.mockResolvedValue(
        pkg({ voidedAt: new Date() }),
      );
      await expect(run()).rejects.toThrow('Package is voided');
    });

    it('refuses a voided discount', async () => {
      mockPrisma.packageDiscount.findUnique.mockResolvedValue(
        discount({ voidedAt: new Date() }),
      );
      await expect(run()).rejects.toThrow('Discount is voided');
    });

    it('refuses a package of another direction', async () => {
      mockPrisma.package.findUnique.mockResolvedValue(
        pkg({ directionId: 'd2' }),
      );
      await expect(run()).rejects.toThrow(
        'Discount does not apply to this package',
      );
    });

    it('refuses a package of another tariff', async () => {
      mockPrisma.packageDiscount.findUnique.mockResolvedValue(
        discount({ tariffId: 'tm' }),
      );
      await expect(run()).rejects.toThrow(
        'Discount does not apply to this package',
      );
    });

    it('refuses a package of another child', async () => {
      mockPrisma.package.findUnique.mockResolvedValue(
        pkg({ childId: 'child-2' }),
      );
      await expect(run()).rejects.toThrow('Package not found');
    });

    it('refuses a legacy package without a charge', async () => {
      mockPrisma.package.findUnique.mockResolvedValue(pkg({ chargeId: null }));
      await expect(run()).rejects.toThrow('Package has no charge');
    });
  });
});
