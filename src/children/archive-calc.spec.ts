import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { archiveBlockers, normalizeArchiveReason } from './archive-calc';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const today = d('2026-12-02');

const charge = (amount: string, allocated: string[] = [], voided = false) => ({
  id: 'c1',
  category: 'tuition' as never,
  amount: new Prisma.Decimal(amount),
  description: '',
  periodStart: null,
  createdAt: d('2026-12-01'),
  voidedAt: voided ? d('2026-12-01') : null,
  allocations: allocated.map((a) => ({
    amount: new Prisma.Decimal(a),
    voidedAt: null,
  })),
});

const enrollment = (endDate: Date | null) => ({
  id: 'e1',
  startDate: d('2026-09-01'),
  endDate,
  tariff: { id: 't1', name: 'Monthly' },
});

const base = { charges: [], enrollments: [], mealOrders: [], today };

describe('archiveBlockers', () => {
  it('returns nothing without records', () => {
    expect(archiveBlockers(base)).toEqual([]);
  });

  it('reports the unpaid rest of charges', () => {
    expect(
      archiveBlockers({ ...base, charges: [charge('100.00', ['40.00'])] }),
    ).toEqual([{ type: 'debt', amount: '60.00' }]);
  });

  it('ignores voided charges', () => {
    expect(
      archiveBlockers({ ...base, charges: [charge('100.00', [], true)] }),
    ).toEqual([]);
  });

  it('reports an open-ended enrollment', () => {
    expect(
      archiveBlockers({ ...base, enrollments: [enrollment(null)] }),
    ).toEqual([
      {
        type: 'enrollment',
        enrollmentId: 'e1',
        tariff: { id: 't1', name: 'Monthly' },
        startDate: '2026-09-01',
        endDate: null,
      },
    ]);
  });

  it('allows an enrollment ending today but not tomorrow', () => {
    expect(
      archiveBlockers({ ...base, enrollments: [enrollment(today)] }),
    ).toEqual([]);
    const result = archiveBlockers({
      ...base,
      enrollments: [enrollment(d('2026-12-03'))],
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ endDate: '2026-12-03' });
  });

  it('lists active meal orders from today on', () => {
    expect(
      archiveBlockers({
        ...base,
        mealOrders: [
          { date: d('2026-12-03'), cancelledAt: null },
          { date: d('2026-12-02'), cancelledAt: null },
          { date: d('2026-12-04'), cancelledAt: d('2026-12-01') },
          { date: d('2026-12-01'), cancelledAt: null },
        ],
      }),
    ).toEqual([{ type: 'meal_orders', dates: ['2026-12-02', '2026-12-03'] }]);
  });

  it('orders debt, enrollment, meal orders', () => {
    const result = archiveBlockers({
      charges: [charge('10.00')],
      enrollments: [enrollment(null)],
      mealOrders: [{ date: today, cancelledAt: null }],
      today,
    });
    expect(result.map((b) => b.type)).toEqual([
      'debt',
      'enrollment',
      'meal_orders',
    ]);
  });
});

describe('normalizeArchiveReason', () => {
  it('maps blank to null', () => {
    expect(normalizeArchiveReason('  ')).toBeNull();
    expect(normalizeArchiveReason(null)).toBeNull();
    expect(normalizeArchiveReason(undefined)).toBeNull();
  });

  it('trims', () => {
    expect(normalizeArchiveReason('  left ')).toBe('left');
  });

  it('rejects more than 500 characters', () => {
    expect(() => normalizeArchiveReason('a'.repeat(501))).toThrow(
      BadRequestException,
    );
    expect(normalizeArchiveReason('a'.repeat(500))).toHaveLength(500);
  });
});
