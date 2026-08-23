import { Types } from 'mongoose';

import { BlogStatus, Role } from '../../constants/enums.js';
import { AppError } from '../../utils/AppError.js';
import { escapeRegex } from '../../utils/regex.js';
import { buildPaginationMeta, type PaginationMeta } from '../../utils/response.js';
import { estimateReadMinutes, uniqueSlug } from '../../utils/slug.js';
import {
  blogRepository,
  type BlogFilter,
  type BlogSort,
  type BlogUpdate,
  type BlogWithAuthor,
} from './blog.repository.js';
import type { CreateBlogInput, ListBlogsQuery, UpdateBlogInput } from './blog.schema.js';

export interface Caller {
  id: string;
  role: Role;
}

const visibilityFilter = (caller?: Caller): BlogFilter => {
  if (!caller) {
    return { status: BlogStatus.PUBLISHED };
  }

  if (caller.role === Role.ADMIN) {
    return {};
  }

  return {
    $or: [{ status: BlogStatus.PUBLISHED }, { author: new Types.ObjectId(caller.id) }],
  };
};

const buildSearchFilter = (search: string | undefined): BlogFilter => {
  if (!search) return {};

  const pattern = { $regex: escapeRegex(search), $options: 'i' };

  return {
    $or: [{ title: pattern }, { excerpt: pattern }, { content: pattern }],
  };
};

const isEmpty = (filter: BlogFilter): boolean => Object.keys(filter).length === 0;

const assertCanModify = (blog: BlogWithAuthor, caller: Caller): void => {
  if (caller.role === Role.ADMIN) return;
  if (blog.authorId === caller.id) return;

  throw AppError.forbidden('You may only modify posts you authored');
};

const assertVisible = (blog: BlogWithAuthor, caller?: Caller): void => {
  if (blog.status === BlogStatus.PUBLISHED) return;

  const canView = caller && (caller.role === Role.ADMIN || caller.id === blog.authorId);
  if (!canView) throw AppError.notFound('Blog post not found');
};

export const blogService = {
  async list(
    query: ListBlogsQuery,
    caller?: Caller,
  ): Promise<{ blogs: BlogWithAuthor[]; meta: PaginationMeta }> {
    const { page, limit, status, category, tag, search, sortBy, sortOrder } = query;

    const clauses: BlogFilter[] = [
      visibilityFilter(caller),
      status ? { status } : {},
      category ? { category: { $regex: `^${escapeRegex(category)}$`, $options: 'i' } } : {},
      tag ? { tags: tag } : {},
      buildSearchFilter(search),
    ].filter((clause) => !isEmpty(clause));

    const filter: BlogFilter = clauses.length > 0 ? { $and: clauses } : {};

    // _id breaks ties so pagination stays stable across pages.
    const sort: BlogSort = { [sortBy]: sortOrder, _id: -1 };
    const skip = (page - 1) * limit;

    const [blogs, total] = await Promise.all([
      blogRepository.findMany(filter, sort, skip, limit),
      blogRepository.count(filter),
    ]);

    return { blogs, meta: buildPaginationMeta(page, limit, total) };
  },

  async getById(id: string, caller?: Caller): Promise<BlogWithAuthor> {
    const blog = await blogRepository.findById(id);

    if (!blog) {
      throw AppError.notFound('Blog post not found');
    }

    assertVisible(blog, caller);

    return blog;
  },

  async getBySlug(slug: string, caller?: Caller): Promise<BlogWithAuthor> {
    const blog = await blogRepository.findBySlug(slug);

    if (!blog) {
      throw AppError.notFound('Blog post not found');
    }

    assertVisible(blog, caller);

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
      viewCount: 0,
      publishedAt: input.status === BlogStatus.PUBLISHED ? new Date() : null,
      author: new Types.ObjectId(caller.id),
    });
  },

  async update(id: string, input: UpdateBlogInput, caller: Caller): Promise<BlogWithAuthor> {
    const existing = await blogRepository.findById(id);

    if (!existing) {
      throw AppError.notFound('Blog post not found');
    }

    assertCanModify(existing, caller);

    const data: BlogUpdate = {};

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

    const updated = await blogRepository.update(id, data);

    if (!updated) {
      throw AppError.notFound('Blog post not found');
    }

    return updated;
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
