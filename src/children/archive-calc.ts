import { BadRequestException } from '@nestjs/common';
import {
  ChargeLike,
  activeAllocated,
  formatMoney,
  sumMoney,
} from '../finance/finance-calc';
import { isoDay } from '../tariffs/dates';

export type ArchiveBlocker =
  | { type: 'debt'; amount: string }
  | {
      type: 'enrollment';
      enrollmentId: string;
      tariff: { id: string; name: string };
      startDate: string;
      endDate: string | null;
    }
  | { type: 'meal_orders'; dates: string[] };

export interface ArchiveBlockerInput {
  charges: ChargeLike[];
  enrollments: {
    id: string;
    startDate: Date;
    endDate: Date | null;
    tariff: { id: string; name: string };
  }[];
  mealOrders: { date: Date; cancelledAt: Date | null }[];
  today: Date;
}

export function archiveBlockers(input: ArchiveBlockerInput): ArchiveBlocker[] {
  const blockers: ArchiveBlocker[] = [];
  const todayIso = isoDay(input.today);

  const debt = sumMoney(
    input.charges
      .filter((c) => !c.voidedAt)
      .map((c) => c.amount.minus(activeAllocated(c.allocations))),
  );
  if (debt.greaterThan(0)) {
    blockers.push({ type: 'debt', amount: formatMoney(debt) });
  }

  for (const e of input.enrollments) {
    if (e.endDate && isoDay(e.endDate) <= todayIso) continue;
    blockers.push({
      type: 'enrollment',
      enrollmentId: e.id,
      tariff: { id: e.tariff.id, name: e.tariff.name },
      startDate: isoDay(e.startDate),
      endDate: e.endDate ? isoDay(e.endDate) : null,
    });
  }

  const dates = input.mealOrders
    .filter((o) => !o.cancelledAt && isoDay(o.date) >= todayIso)
    .map((o) => isoDay(o.date))
    .sort();
  if (dates.length > 0) {
    blockers.push({ type: 'meal_orders', dates });
  }

  return blockers;
}

export function normalizeArchiveReason(
  value: string | null | undefined,
): string | null {
  const trimmed = (value ?? '').trim();
  if (trimmed.length > 500) {
    throw new BadRequestException('Invalid archive reason');
  }
  return trimmed === '' ? null : trimmed;
}
