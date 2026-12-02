import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { assertOwnChild } from './ownership';

describe('assertOwnChild', () => {
  const findFirst = jest.fn();
  const prisma = { child: { findFirst } } as unknown as PrismaService;

  beforeEach(() => findFirst.mockReset());

  it('requires a non-archived child of the parent', async () => {
    findFirst.mockResolvedValue({ id: 'c1' });
    await expect(assertOwnChild(prisma, 'p1', 'c1')).resolves.toBeUndefined();
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'c1', archivedAt: null, parents: { some: { id: 'p1' } } },
      select: { id: true },
    });
  });

  it('treats an archived or foreign child as not found', async () => {
    findFirst.mockResolvedValue(null);
    await expect(assertOwnChild(prisma, 'p1', 'c1')).rejects.toThrow(
      new NotFoundException('Child not found'),
    );
  });
});
