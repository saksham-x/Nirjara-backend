import { BlogStatus } from '../../constants/enums.js';
import { z } from 'zod';

const title = z
  .string()
  .trim()
  .min(3, 'Title must be at least 3 characters')
  .max(180, 'Title must be at most 180 characters');

const excerpt = z
  .string()
  .trim()
  .min(10, 'Excerpt must be at least 10 characters')
  .max(400, 'Excerpt must be at most 400 characters');

const content = z.string().trim().min(20, 'Content must be at least 20 characters');

const category = z
  .string()
  .trim()
  .min(2, 'Category must be at least 2 characters')
  .max(60, 'Category must be at most 60 characters');

const tags = z
  .array(z.string().trim().min(1).max(40))
  .max(10, 'A post may carry at most 10 tags')
  .default([]);

const slug = z
  .string()
  .trim()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug may contain lowercase letters, numbers and hyphens')
  .max(80);

export const createBlogSchema = z
  .object({
    title,
    excerpt,
    content,
    category,
    tags,
    slug: slug.optional(),
    coverImage: z.string().url('Cover image must be a valid URL').max(500).optional(),
    status: z.nativeEnum(BlogStatus).default(BlogStatus.DRAFT),
  })
  .strict();

export const updateBlogSchema = z
  .object({
    title: title.optional(),
    excerpt: excerpt.optional(),
    content: content.optional(),
    category: category.optional(),
    tags: tags.optional(),
    slug: slug.optional(),
    coverImage: z.string().url('Cover image must be a valid URL').max(500).nullable().optional(),
    status: z.nativeEnum(BlogStatus).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export const listBlogsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
    status: z.nativeEnum(BlogStatus).optional(),
    category: z.string().trim().min(1).max(60).optional(),
    tag: z.string().trim().min(1).max(40).optional(),
    search: z.string().trim().min(1).max(120).optional(),
    sortBy: z.enum(['createdAt', 'publishedAt', 'title', 'viewCount']).default('publishedAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

export const slugParamSchema = z.object({
  slug: slug,
});

export type CreateBlogInput = z.infer<typeof createBlogSchema>;
export type UpdateBlogInput = z.infer<typeof updateBlogSchema>;
export type ListBlogsQuery = z.infer<typeof listBlogsQuerySchema>;
