import { Types, type FilterQuery, type SortOrder, type UpdateQuery } from 'mongoose';

import { BlogModel, UserModel, type BlogAttrs } from '../../models/index.js';

export interface BlogAuthor {
  id: string;
  name: string;
  email: string;
}

/** The wire shape returned to clients — mirrors the previous Prisma payload. */
export interface BlogWithAuthor {
  id: string;
  title: string;
  slug: string;
  excerpt: string;
  content: string;
  coverImage: string | null;
  category: string;
  tags: string[];
  status: BlogAttrs['status'];
  readMinutes: number;
  viewCount: number;
  publishedAt: Date | null;
  authorId: string;
  author: BlogAuthor | null;
  createdAt: Date;
  updatedAt: Date;
}

export type BlogFilter = FilterQuery<BlogAttrs>;
export type BlogSort = Record<string, SortOrder>;
export type BlogUpdate = UpdateQuery<BlogAttrs>;

type LeanBlog = BlogAttrs;

/** True when the string is a well-formed ObjectId, so a bad id never reaches Mongo. */
export const isValidObjectId = (value: string): boolean => Types.ObjectId.isValid(value);

const toBlog = (blog: LeanBlog, authors: Map<string, BlogAuthor>): BlogWithAuthor => {
  const authorId = blog.author.toString();

  return {
    id: blog._id.toString(),
    title: blog.title,
    slug: blog.slug,
    excerpt: blog.excerpt,
    content: blog.content,
    coverImage: blog.coverImage ?? null,
    category: blog.category,
    tags: blog.tags ?? [],
    status: blog.status,
    readMinutes: blog.readMinutes,
    viewCount: blog.viewCount,
    publishedAt: blog.publishedAt ?? null,
    authorId,
    author: authors.get(authorId) ?? null,
    createdAt: blog.createdAt,
    updatedAt: blog.updatedAt,
  };
};

/**
 * Resolves author documents for a batch of posts in a single query. Done by
 * hand rather than with populate() so that authorId survives even when the
 * referenced user is missing — MongoDB does not enforce the reference.
 */
const attachAuthors = async (blogs: LeanBlog[]): Promise<BlogWithAuthor[]> => {
  if (blogs.length === 0) return [];

  const authorIds = [...new Set(blogs.map((blog) => blog.author.toString()))];

  const users = await UserModel.find({ _id: { $in: authorIds } })
    .select({ name: 1, email: 1 })
    .lean()
    .exec();

  const authors = new Map<string, BlogAuthor>(
    users.map((user) => [
      user._id.toString(),
      { id: user._id.toString(), name: user.name, email: user.email },
    ]),
  );

  return blogs.map((blog) => toBlog(blog, authors));
};

const attachAuthor = async (blog: LeanBlog | null): Promise<BlogWithAuthor | null> => {
  if (!blog) return null;
  const [withAuthor] = await attachAuthors([blog]);
  return withAuthor ?? null;
};

export const blogRepository = {
  findMany: async (
    filter: BlogFilter,
    sort: BlogSort,
    skip: number,
    limit: number,
  ): Promise<BlogWithAuthor[]> => {
    const blogs = await BlogModel.find(filter).sort(sort).skip(skip).limit(limit).lean().exec();

    return attachAuthors(blogs as LeanBlog[]);
  },

  count: (filter: BlogFilter): Promise<number> => BlogModel.countDocuments(filter).exec(),

  findById: async (id: string): Promise<BlogWithAuthor | null> => {
    if (!isValidObjectId(id)) return null;

    const blog = await BlogModel.findById(id).lean().exec();
    return attachAuthor(blog as LeanBlog | null);
  },

  findBySlug: async (slug: string): Promise<BlogWithAuthor | null> => {
    const blog = await BlogModel.findOne({ slug }).lean().exec();
    return attachAuthor(blog as LeanBlog | null);
  },

  slugExists: async (slug: string, excludeId?: string): Promise<boolean> => {
    const filter: BlogFilter =
      excludeId && isValidObjectId(excludeId)
        ? { slug, _id: { $ne: new Types.ObjectId(excludeId) } }
        : { slug };

    const found = await BlogModel.exists(filter).exec();
    return found !== null;
  },

  create: async (data: Omit<BlogAttrs, '_id' | 'createdAt' | 'updatedAt'>): Promise<BlogWithAuthor> => {
    const created = await BlogModel.create(data);
    const blog = created.toObject() as LeanBlog;
    const withAuthor = await attachAuthor(blog);

    // create() always yields a document, so the null branch is unreachable.
    if (!withAuthor) throw new Error('Failed to load the newly created blog post');
    return withAuthor;
  },

  update: async (id: string, data: BlogUpdate): Promise<BlogWithAuthor | null> => {
    if (!isValidObjectId(id)) return null;

    const blog = await BlogModel.findByIdAndUpdate(id, data, {
      new: true,
      runValidators: true,
    })
      .lean()
      .exec();

    return attachAuthor(blog as LeanBlog | null);
  },

  delete: async (id: string): Promise<boolean> => {
    if (!isValidObjectId(id)) return false;

    const result = await BlogModel.findByIdAndDelete(id).lean().exec();
    return result !== null;
  },

  incrementViews: async (id: string): Promise<void> => {
    if (!isValidObjectId(id)) return;

    await BlogModel.updateOne({ _id: id }, { $inc: { viewCount: 1 } }).exec();
  },
};
