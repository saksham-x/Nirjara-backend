import type { Blog, Prisma } from '@prisma/client';

import { prisma } from '../../config/prisma.js';

const authorSelect = {
  id: true,
  name: true,
  email: true,
} satisfies Prisma.UserSelect;

const blogInclude = {
  author: { select: authorSelect },
} satisfies Prisma.BlogInclude;

export type BlogWithAuthor = Prisma.BlogGetPayload<{ include: typeof blogInclude }>;

export const blogRepository = {
  findMany: (
    where: Prisma.BlogWhereInput,
    orderBy: Prisma.BlogOrderByWithRelationInput,
    skip: number,
    take: number,
  ): Promise<BlogWithAuthor[]> =>
    prisma.blog.findMany({ where, orderBy, skip, take, include: blogInclude }),

  count: (where: Prisma.BlogWhereInput): Promise<number> => prisma.blog.count({ where }),

  findById: (id: string): Promise<BlogWithAuthor | null> =>
    prisma.blog.findUnique({ where: { id }, include: blogInclude }),

  findBySlug: (slug: string): Promise<BlogWithAuthor | null> =>
    prisma.blog.findUnique({ where: { slug }, include: blogInclude }),

  slugExists: async (slug: string, excludeId?: string): Promise<boolean> => {
    const found = await prisma.blog.findFirst({
      where: excludeId ? { slug, NOT: { id: excludeId } } : { slug },
      select: { id: true },
    });
    return found !== null;
  },

  create: (data: Prisma.BlogUncheckedCreateInput): Promise<BlogWithAuthor> =>
    prisma.blog.create({ data, include: blogInclude }),

  update: (id: string, data: Prisma.BlogUncheckedUpdateInput): Promise<BlogWithAuthor> =>
    prisma.blog.update({ where: { id }, data, include: blogInclude }),

  delete: (id: string): Promise<Blog> => prisma.blog.delete({ where: { id } }),

  incrementViews: (id: string): Promise<Blog> =>
    prisma.blog.update({ where: { id }, data: { viewCount: { increment: 1 } } }),
};
