import { PackageDiscountType, Prisma } from '@prisma/client';
import { formatMoney } from '../finance/finance-calc';

export interface DiscountLike {
  id: string;
  directionId: string | null;
  type: PackageDiscountType;
  value: Prisma.Decimal;
  validFrom: Date;
  validTo: Date | null;
  voidedAt: Date | null;
}

export const discountActiveOn = (discount: DiscountLike, date: Date) =>
  !discount.voidedAt &&
  discount.validFrom.getTime() <= date.getTime() &&
  (discount.validTo === null || discount.validTo.getTime() >= date.getTime());

export const discountCovers = (discount: DiscountLike, directionId: string) =>
  discount.directionId === null || discount.directionId === directionId;

export function pickDiscount<T extends DiscountLike>(
  discounts: T[],
  directionId: string,
  date: Date,
): T | null {
  const active = discounts.filter(
    (d) => discountCovers(d, directionId) && discountActiveOn(d, date),
  );
  const own = active.filter((d) => d.directionId === directionId);
  const pool = own.length ? own : active;
  if (!pool.length) return null;
  return pool.reduce((best, d) =>
    d.validFrom.getTime() > best.validFrom.getTime() ? d : best,
  );
}

export function discountedPrice(
  base: Prisma.Decimal,
  discount: Pick<DiscountLike, 'type' | 'value'> | null,
): Prisma.Decimal {
  if (!discount) return new Prisma.Decimal(base);
  let price: Prisma.Decimal;
  if (discount.type === PackageDiscountType.custom_price)
    price = new Prisma.Decimal(discount.value);
  else if (discount.type === PackageDiscountType.discount_percent)
    price = new Prisma.Decimal(base)
      .mul(new Prisma.Decimal(100).minus(discount.value))
      .div(100)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  else price = new Prisma.Decimal(base).minus(discount.value);
  return price.lt(0) ? new Prisma.Decimal(0) : price;
}

export const discountNote = (
  discount: Pick<DiscountLike, 'type' | 'value'>,
): string => {
  if (discount.type === PackageDiscountType.custom_price)
    return `ціна зі знижкою ${formatMoney(discount.value)} грн`;
  if (discount.type === PackageDiscountType.discount_percent)
    return `знижка ${new Prisma.Decimal(discount.value).toString()}%`;
  return `знижка ${formatMoney(discount.value)} грн`;
};

export const discountsForChildOn = (
  db: Pick<Prisma.TransactionClient, 'packageDiscount'>,
  childIds: string[],
  directionId: string,
  date: Date,
) =>
  db.packageDiscount.findMany({
    where: {
      childId: { in: childIds },
      voidedAt: null,
      validFrom: { lte: date },
      AND: [
        { OR: [{ validTo: null }, { validTo: { gte: date } }] },
        { OR: [{ directionId: null }, { directionId }] },
      ],
    },
  });

export async function packagePrice(
  db: Pick<Prisma.TransactionClient, 'packageDiscount'>,
  childId: string,
  directionId: string,
  date: Date,
  base: Prisma.Decimal,
) {
  const discounts = await discountsForChildOn(db, [childId], directionId, date);
  const discount = pickDiscount(discounts, directionId, date);
  return { price: discountedPrice(base, discount), discount };
}
