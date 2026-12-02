import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export async function assertNotArchived(
  client: Prisma.TransactionClient | PrismaService,
  childIds: string | string[],
): Promise<void> {
  const ids = Array.isArray(childIds) ? childIds : [childIds];
  if (ids.length === 0) return;
  const archived = await client.child.count({
    where: { id: { in: ids }, archivedAt: { not: null } },
  });
  if (archived > 0) throw new BadRequestException('Child is archived');
}
