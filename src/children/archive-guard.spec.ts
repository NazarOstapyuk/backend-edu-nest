import { BadRequestException } from '@nestjs/common';
import { assertNotArchived } from './archive-guard';

describe('assertNotArchived', () => {
  const client = (count: number) => ({
    child: { count: jest.fn().mockResolvedValue(count) },
  });

  it('throws when a child is archived', async () => {
    const c = client(1);
    await expect(assertNotArchived(c as never, ['c1', 'c2'])).rejects.toThrow(
      new BadRequestException('Child is archived'),
    );
    expect(c.child.count).toHaveBeenCalledWith({
      where: { id: { in: ['c1', 'c2'] }, archivedAt: { not: null } },
    });
  });

  it('accepts a single id and passes for active or unknown ids', async () => {
    const c = client(0);
    await expect(assertNotArchived(c as never, 'c1')).resolves.toBeUndefined();
    expect(c.child.count).toHaveBeenCalledWith({
      where: { id: { in: ['c1'] }, archivedAt: { not: null } },
    });
  });

  it('skips the query for an empty list', async () => {
    const c = client(0);
    await assertNotArchived(c as never, []);
    expect(c.child.count).not.toHaveBeenCalled();
  });
});
