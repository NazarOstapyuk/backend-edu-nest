import { PackageDiscountType, Prisma } from '@prisma/client';
import {
  discountNote,
  discountedPrice,
  pickDiscount,
  type DiscountLike,
} from './package-discount';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const dec = (v: string) => new Prisma.Decimal(v);

const discount = (over: Partial<DiscountLike> = {}): DiscountLike => ({
  id: 'd1',
  directionId: 'dir-1',
  type: PackageDiscountType.discount_amount,
  value: dec('400'),
  validFrom: day('2026-11-01'),
  validTo: null,
  voidedAt: null,
  ...over,
});

describe('discountedPrice', () => {
  it('subtracts an amount', () => {
    expect(discountedPrice(dec('2100'), discount()).toFixed(2)).toBe('1700.00');
  });

  it('applies a percent with rounding', () => {
    const d = discount({
      type: PackageDiscountType.discount_percent,
      value: dec('15'),
    });
    expect(discountedPrice(dec('333.33'), d).toFixed(2)).toBe('283.33');
  });

  it('uses a custom price', () => {
    const d = discount({
      type: PackageDiscountType.custom_price,
      value: dec('1700'),
    });
    expect(discountedPrice(dec('2100'), d).toFixed(2)).toBe('1700.00');
  });

  it('never goes below zero', () => {
    expect(
      discountedPrice(dec('300'), discount({ value: dec('500') })).toFixed(2),
    ).toBe('0.00');
  });

  it('keeps the base without a discount', () => {
    expect(discountedPrice(dec('2100'), null).toFixed(2)).toBe('2100.00');
  });
});

describe('pickDiscount', () => {
  it('ignores discounts outside the validity window', () => {
    const d = discount({
      validFrom: day('2026-11-10'),
      validTo: day('2026-11-20'),
    });
    expect(pickDiscount([d], 'dir-1', day('2026-11-09'))).toBeNull();
    expect(pickDiscount([d], 'dir-1', day('2026-11-21'))).toBeNull();
    expect(pickDiscount([d], 'dir-1', day('2026-11-20'))).toBe(d);
  });

  it('ignores voided discounts and other directions', () => {
    const voided = discount({ voidedAt: new Date() });
    const other = discount({ id: 'd2', directionId: 'dir-2' });
    expect(pickDiscount([voided, other], 'dir-1', day('2026-11-15'))).toBe(
      null,
    );
  });

  it('prefers a direction discount over an all-directions one', () => {
    const all = discount({ id: 'all', directionId: null });
    const own = discount({ id: 'own', validFrom: day('2026-10-01') });
    expect(pickDiscount([all, own], 'dir-1', day('2026-11-15'))?.id).toBe(
      'own',
    );
    expect(pickDiscount([all], 'dir-9', day('2026-11-15'))?.id).toBe('all');
  });
});

describe('discountNote', () => {
  it('describes each type', () => {
    expect(discountNote(discount())).toBe('знижка 400.00 грн');
    expect(
      discountNote({
        type: PackageDiscountType.discount_percent,
        value: dec('10.00'),
      }),
    ).toBe('знижка 10%');
    expect(
      discountNote({
        type: PackageDiscountType.custom_price,
        value: dec('1700'),
      }),
    ).toBe('ціна зі знижкою 1700.00 грн');
  });
});
