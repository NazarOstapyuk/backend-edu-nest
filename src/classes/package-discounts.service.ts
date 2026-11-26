import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AuditAction,
  ChargeSource,
  PackageDiscountType,
  Prisma,
} from '@prisma/client';
import { scopeIds } from '../access/access-calc';
import { assertChildInScope } from '../access/scope';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { activeAllocated, formatMoney, money } from '../finance/finance-calc';
import { voidChargeInTx } from '../finance/void-charge';
import { PrismaService } from '../prisma/prisma.service';
import { priceOn } from '../tariffs/billing-engine';
import { isoDay, overlaps, toDay, uaDay } from '../tariffs/dates';
import { personSelect } from './class-views';
import { ApplyPackageDiscountDto } from './dto/apply-package-discount.dto';
import { CreatePackageDiscountDto } from './dto/create-package-discount.dto';
import { PackagePriceQueryDto } from './dto/package-price-query.dto';
import {
  discountCovers,
  discountNote,
  discountedPrice,
  packagePrice,
} from './package-discount';
import { PackagesService } from './packages.service';

const discountInclude = {
  direction: { select: { id: true, name: true } },
  tariff: { select: { id: true, name: true } },
  createdBy: personSelect,
  voidedBy: personSelect,
} satisfies Prisma.PackageDiscountInclude;

type LoadedDiscount = Prisma.PackageDiscountGetPayload<{
  include: typeof discountInclude;
}>;

const toDiscountView = (d: LoadedDiscount) => ({
  id: d.id,
  direction: d.direction,
  tariff: d.tariff,
  type: d.type,
  value: formatMoney(d.value),
  validFrom: d.validFrom,
  validTo: d.validTo,
  reason: d.reason,
  createdAt: d.createdAt,
  createdBy: d.createdBy,
  voidedAt: d.voidedAt,
  voidedBy: d.voidedBy,
  voidReason: d.voidReason,
});

const discountAudit = (d: {
  childId: string;
  directionId: string | null;
  tariffId: string | null;
  type: PackageDiscountType;
  value: Prisma.Decimal;
  validFrom: Date;
  validTo: Date | null;
  reason: string;
}) => ({
  childId: d.childId,
  directionId: d.directionId,
  tariffId: d.tariffId,
  type: d.type,
  value: formatMoney(d.value),
  validFrom: isoDay(d.validFrom),
  validTo: d.validTo ? isoDay(d.validTo) : null,
  reason: d.reason,
});

const DISCOUNT_FIELDS = [
  'childId',
  'directionId',
  'tariffId',
  'type',
  'value',
  'validFrom',
  'validTo',
  'reason',
] as const;

const validValue = (type: PackageDiscountType, value: Prisma.Decimal) => {
  if (type === PackageDiscountType.discount_percent)
    return value.gt(0) && value.lte(100);
  if (type === PackageDiscountType.custom_price) return value.gte(0);
  return value.gt(0);
};

type Db = Prisma.TransactionClient | PrismaService;

@Injectable()
export class PackageDiscountsService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private packages: PackagesService,
  ) {}

  private async assertChild(childId: string, user: AuthenticatedUser) {
    await assertChildInScope(this.prisma, scopeIds(user), childId);
    const child = await this.prisma.child.findUnique({
      where: { id: childId },
    });
    if (!child) throw new NotFoundException('Child not found');
  }

  async list(childId: string, user: AuthenticatedUser) {
    await this.assertChild(childId, user);
    const discounts = await this.prisma.packageDiscount.findMany({
      where: { childId },
      include: discountInclude,
      orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }],
    });
    return discounts.map(toDiscountView);
  }

  async create(
    childId: string,
    dto: CreatePackageDiscountDto,
    user: AuthenticatedUser,
  ) {
    await this.assertChild(childId, user);
    const directionId = dto.directionId ?? null;
    if (directionId) {
      const direction = await this.prisma.direction.findUnique({
        where: { id: directionId },
      });
      if (!direction) throw new NotFoundException('Direction not found');
    }
    const tariffId = dto.tariffId ?? null;
    if (tariffId) {
      if (!directionId)
        throw new BadRequestException(
          'Tariff is not a package of this direction',
        );
      const tariff = await this.assertOffered(directionId, tariffId, user);
      if (!tariff.isActive)
        throw new BadRequestException('Tariff is not active');
    }
    const value = money(dto.value);
    if (!validValue(dto.type, value))
      throw new BadRequestException('Invalid discount value');
    const validFrom = toDay(dto.validFrom);
    const validTo = dto.validTo ? toDay(dto.validTo) : null;
    if (validTo && validTo.getTime() < validFrom.getTime())
      throw new BadRequestException('End date must not be before start date');

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Child" WHERE id = ${childId} FOR UPDATE`;
      const existing = await tx.packageDiscount.findMany({
        where: { childId, directionId, tariffId, voidedAt: null },
      });
      if (
        existing.some((d) =>
          overlaps(validFrom, validTo, d.validFrom, d.validTo),
        )
      )
        throw new BadRequestException('Discount overlaps another discount');
      const created = await tx.packageDiscount.create({
        data: {
          childId,
          directionId,
          tariffId,
          type: dto.type,
          value,
          validFrom,
          validTo,
          reason: dto.reason.trim(),
          createdById: user.id,
        },
      });
      await this.audit.recordChange(tx, {
        actorId: user.id,
        entityType: 'package-discounts',
        entityId: created.id,
        action: AuditAction.create,
        before: null,
        after: discountAudit(created),
        fields: DISCOUNT_FIELDS,
      });
    });
    return this.list(childId, user);
  }

  async void(id: string, reason: string, user: AuthenticatedUser) {
    const discount = await this.prisma.packageDiscount.findUnique({
      where: { id },
    });
    if (!discount) throw new NotFoundException('Discount not found');
    await assertChildInScope(
      this.prisma,
      scopeIds(user),
      discount.childId,
      'Discount not found',
    );
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.packageDiscount.updateMany({
        where: { id, voidedAt: null },
        data: { voidedAt: new Date(), voidedById: user.id, voidReason: reason },
      });
      if (count === 0) throw new BadRequestException('Discount is voided');
      await this.audit.recordChange(tx, {
        actorId: user.id,
        entityType: 'package-discounts',
        entityId: id,
        action: AuditAction.void,
        before: discountAudit(discount),
        after: null,
        fields: DISCOUNT_FIELDS,
      });
    });
    return this.list(discount.childId, user);
  }

  async price(
    childId: string,
    query: PackagePriceQueryDto,
    user: AuthenticatedUser,
  ) {
    await this.assertChild(childId, user);
    const tariff = await this.assertOffered(
      query.directionId,
      query.tariffId,
      user,
    );
    const date = toDay(query.date);
    const base = priceOn(tariff.prices, date);
    if (!base) return { basePrice: null, price: null, discount: null };
    const { price, discount } = await packagePrice(
      this.prisma,
      childId,
      query.directionId,
      tariff.id,
      date,
      base,
    );
    return {
      basePrice: formatMoney(base),
      price: formatMoney(price),
      discount: discount
        ? {
            id: discount.id,
            type: discount.type,
            value: formatMoney(discount.value),
          }
        : null,
    };
  }

  private async assertOffered(
    directionId: string,
    tariffId: string,
    user: AuthenticatedUser,
  ) {
    const tariff = await this.prisma.tariff.findUnique({
      where: { id: tariffId },
      include: { prices: true },
    });
    if (!tariff) throw new NotFoundException('Tariff not found');
    const ids = scopeIds(user);
    if (tariff.institutionId && ids && !ids.includes(tariff.institutionId))
      throw new NotFoundException('Tariff not found');
    const offered = await this.prisma.classGroup.findFirst({
      where: { directionId, packageTariffId: tariff.id, isActive: true },
      select: { id: true },
    });
    if (!offered)
      throw new BadRequestException(
        'Tariff is not a package of this direction',
      );
    return tariff;
  }

  private async plan(
    db: Db,
    id: string,
    packageId: string,
    user: AuthenticatedUser,
  ) {
    const discount = await db.packageDiscount.findUnique({ where: { id } });
    if (!discount) throw new NotFoundException('Discount not found');
    await assertChildInScope(
      this.prisma,
      scopeIds(user),
      discount.childId,
      'Discount not found',
    );
    if (discount.voidedAt) throw new BadRequestException('Discount is voided');
    const pkg = await db.package.findUnique({
      where: { id: packageId },
      include: {
        direction: { select: { name: true } },
        tariff: { include: { prices: true } },
      },
    });
    if (!pkg || pkg.childId !== discount.childId)
      throw new NotFoundException('Package not found');
    if (pkg.voidedAt) throw new BadRequestException('Package is voided');
    if (!discountCovers(discount, pkg.directionId, pkg.tariffId))
      throw new BadRequestException('Discount does not apply to this package');
    if (!pkg.chargeId || !pkg.tariff)
      throw new BadRequestException('Package has no charge');
    const charge = await db.charge.findUnique({
      where: { id: pkg.chargeId },
      include: {
        allocations: {
          where: { voidedAt: null },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!charge) throw new NotFoundException('Charge not found');
    if (charge.voidedAt) throw new BadRequestException('Charge is voided');
    const base = priceOn(pkg.tariff.prices, pkg.purchaseDate);
    if (!base) throw new BadRequestException('No price for this date');
    const amount = discountedPrice(base, discount);
    if (amount.gte(charge.amount))
      throw new BadRequestException('Discount does not lower the price');
    return { discount, pkg, tariff: pkg.tariff, charge, amount };
  }

  async previewApply(
    id: string,
    dto: ApplyPackageDiscountDto,
    user: AuthenticatedUser,
  ) {
    const { charge, amount } = await this.plan(
      this.prisma,
      id,
      dto.packageId,
      user,
    );
    const paid = activeAllocated(charge.allocations);
    const kept = paid.gt(amount) ? amount : paid;
    return {
      packageId: dto.packageId,
      currentAmount: formatMoney(charge.amount),
      newAmount: formatMoney(amount),
      paid: formatMoney(paid),
      released: formatMoney(paid.minus(kept)),
    };
  }

  async apply(
    id: string,
    dto: ApplyPackageDiscountDto,
    user: AuthenticatedUser,
  ) {
    const childId = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Package" WHERE id = ${dto.packageId} FOR UPDATE`;
      const pkgRow = await tx.package.findUnique({
        where: { id: dto.packageId },
        select: { chargeId: true },
      });
      if (pkgRow?.chargeId) {
        const paid = await tx.allocation.findMany({
          where: { chargeId: pkgRow.chargeId, voidedAt: null },
          select: { paymentId: true },
        });
        const paymentIds = [...new Set(paid.map((a) => a.paymentId))];
        if (paymentIds.length)
          await tx.$queryRaw`SELECT id FROM "Payment" WHERE id IN (${Prisma.join(paymentIds)}) ORDER BY id FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "Charge" WHERE id = ${pkgRow.chargeId} FOR UPDATE`;
      }
      const { discount, pkg, tariff, charge, amount } = await this.plan(
        tx,
        id,
        dto.packageId,
        user,
      );

      await voidChargeInTx(
        tx,
        charge.id,
        `Перераховано зі знижкою: ${discount.reason}`,
        user.id,
      );
      const renewal = pkg.renewedByAttendanceId ? ': автопродовження' : '';
      const prefix = `${tariff.name} (${pkg.direction.name}), ${uaDay(pkg.purchaseDate)}${renewal}`;
      const previousNote = charge.description.startsWith(`${prefix}, `)
        ? charge.description.slice(prefix.length + 2)
        : null;
      const created = await tx.charge.create({
        data: {
          childId: charge.childId,
          category: charge.category,
          amount,
          description: `${prefix}, ${discountNote(discount)}`,
          periodStart: charge.periodStart,
          periodEnd: charge.periodEnd,
          sourceType: ChargeSource.extra_package,
          sourceId: pkg.id,
          createdById: user.id,
        },
      });
      await tx.package.update({
        where: { id: pkg.id },
        data: { chargeId: created.id },
      });
      let left = amount;
      for (const allocation of charge.allocations) {
        if (left.lte(0)) break;
        const part = allocation.amount.gt(left) ? left : allocation.amount;
        await tx.allocation.create({
          data: {
            paymentId: allocation.paymentId,
            chargeId: created.id,
            amount: part,
            createdById: user.id,
          },
        });
        left = left.minus(part);
      }
      await this.audit.recordChange(tx, {
        actorId: user.id,
        entityType: 'packages',
        entityId: pkg.id,
        action: AuditAction.update,
        before: { price: formatMoney(charge.amount), discount: previousNote },
        after: { price: formatMoney(amount), discount: discountNote(discount) },
        fields: ['price', 'discount'],
      });
      return pkg.childId;
    });
    return this.packages.listForChild(childId);
  }
}
