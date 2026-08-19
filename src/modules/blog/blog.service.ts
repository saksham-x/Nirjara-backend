import { BlogStatus, Role, type Prisma } from '@prisma/client';

import { AppError } from '../../utils/AppError.js';
import { buildPaginationMeta, type PaginationMeta } from '../../utils/response.js';
import { estimateReadMinutes, uniqueSlug } from '../../utils/slug.js';
import { blogRepository, type BlogWithAuthor } from './blog.repository.js';
import type { CreateBlogInput, ListBlogsQuery, UpdateBlogInput } from './blog.schema.js';

export interface Caller {
  id: string;
  role: Role;
}

const visibilityFilter = (caller?: Caller): Prisma.BlogWhereInput => {
  if (!caller) {
    return { status: BlogStatus.PUBLISHED };
  }

  if (caller.role === Role.ADMIN) {
    return {};
  }

  return {
    OR: [{ status: BlogStatus.PUBLISHED }, { authorId: caller.id }],
  };
};

const buildSearchFilter = (search: string | undefined): Prisma.BlogWhereInput => {
  if (!search) return {};

  return {
    OR: [
      { title: { contains: search, mode: 'insensitive' } },
      { excerpt: { contains: search, mode: 'insensitive' } },
      { content: { contains: search, mode: 'insensitive' } },
    ],
  };
};

const assertCanModify = (blog: BlogWithAuthor, caller: Caller): void => {
  if (caller.role === Role.ADMIN) return;
  if (blog.authorId === caller.id) return;

  throw AppError.forbidden('You may only modify posts you authored');
};

export const blogService = {
  async list(
    query: ListBlogsQuery,
    caller?: Caller,
  ): Promise<{ blogs: BlogWithAuthor[]; meta: PaginationMeta }> {
    const { page, limit, status, category, tag, search, sortBy, sortOrder } = query;

    const where: Prisma.BlogWhereInput = {
      AND: [
        visibilityFilter(caller),
        status ? { status } : {},
        category ? { category: { equals: category, mode: 'insensitive' } } : {},
        tag ? { tags: { has: tag } } : {},
        buildSearchFilter(search),
      ],
    };

    const orderBy: Prisma.BlogOrderByWithRelationInput = { [sortBy]: sortOrder };
    const skip = (page - 1) * limit;

    const [blogs, total] = await Promise.all([
      blogRepository.findMany(where, orderBy, skip, limit),
      blogRepository.count(where),
    ]);

    return { blogs, meta: buildPaginationMeta(page, limit, total) };
  },

  async getById(id: string, caller?: Caller): Promise<BlogWithAuthor> {
    const blog = await blogRepository.findById(id);

    if (!blog) {
      throw AppError.notFound('Blog post not found');
    }

    if (blog.status !== BlogStatus.PUBLISHED) {
      const canView = caller && (caller.role === Role.ADMIN || caller.id === blog.authorId);
      if (!canView) throw AppError.notFound('Blog post not found');
    }

    return blog;
  },

  async getBySlug(slug: string, caller?: Caller): Promise<BlogWithAuthor> {
    const blog = await blogRepository.findBySlug(slug);

    if (!blog) {
      throw AppError.notFound('Blog post not found');
    }

    if (blog.status !== BlogStatus.PUBLISHED) {
      const canView = caller && (caller.role === Role.ADMIN || caller.id === blog.authorId);
      if (!canView) throw AppError.notFound('Blog post not found');
    }

    void blogRepository.incrementViews(blog.id).catch(() => undefined);

    return blog;
  },

  async create(input: CreateBlogInput, caller: Caller): Promise<BlogWithAuthor> {
    const slug = await uniqueSlug(input.slug ?? input.title, (candidate) =>
      blogRepository.slugExists(candidate),
    );

    return blogRepository.create({
      title: input.title,
      slug,
      excerpt: input.excerpt,
      content: input.content,
      category: input.category,
      tags: input.tags,
      coverImage: input.coverImage ?? null,
      status: input.status,
      readMinutes: estimateReadMinutes(input.content),
      publishedAt: input.status === BlogStatus.PUBLISHED ? new Date() : null,
      authorId: caller.id,
    });
  },

  async update(id: string, input: UpdateBlogInput, caller: Caller): Promise<BlogWithAuthor> {
    const existing = await blogRepository.findById(id);

    if (!existing) {
      throw AppError.notFound('Blog post not found');
    }

    assertCanModify(existing, caller);

    const data: Prisma.BlogUncheckedUpdateInput = {};

    if (input.title !== undefined) data.title = input.title;
    if (input.excerpt !== undefined) data.excerpt = input.excerpt;
    if (input.category !== undefined) data.category = input.category;
    if (input.tags !== undefined) data.tags = input.tags;
    if (input.coverImage !== undefined) data.coverImage = input.coverImage;

    if (input.content !== undefined) {
      data.content = input.content;
      data.readMinutes = estimateReadMinutes(input.content);
    }

    if (input.slug !== undefined && input.slug !== existing.slug) {
      data.slug = await uniqueSlug(input.slug, (candidate) =>
        blogRepository.slugExists(candidate, id),
      );
    }

    if (input.status !== undefined && input.status !== existing.status) {
      data.status = input.status;

      if (input.status === BlogStatus.PUBLISHED) {
        data.publishedAt = existing.publishedAt ?? new Date();
      }
    }

    return blogRepository.update(id, data);
  },

  async remove(id: string, caller: Caller): Promise<void> {
    const existing = await blogRepository.findById(id);

    if (!existing) {
      throw AppError.notFound('Blog post not found');
    }

    assertCanModify(existing, caller);

    await blogRepository.delete(id);
  },
};
