import { Schema, model, type HydratedDocument, type Model, type Types } from 'mongoose';

import { BLOG_STATUS_VALUES, BlogStatus } from '../constants/enums.js';

export interface BlogAttrs {
  _id: Types.ObjectId;
  title: string;
  slug: string;
  excerpt: string;
  content: string;
  coverImage: string | null;
  category: string;
  tags: string[];
  status: BlogStatus;
  readMinutes: number;
  viewCount: number;
  publishedAt: Date | null;
  author: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const blogSchema = new Schema<BlogAttrs>(
  {
    title: { type: String, required: true, trim: true, maxlength: 180 },
    slug: { type: String, required: true, unique: true, trim: true, maxlength: 80 },
    excerpt: { type: String, required: true, trim: true, maxlength: 400 },
    content: { type: String, required: true },
    coverImage: { type: String, default: null },
    category: { type: String, required: true, trim: true, maxlength: 60 },
    tags: { type: [String], default: [] },
    status: {
      type: String,
      enum: BLOG_STATUS_VALUES,
      default: BlogStatus.DRAFT,
      required: true,
    },
    readMinutes: { type: Number, default: 5, min: 1 },
    viewCount: { type: Number, default: 0, min: 0 },
    publishedAt: { type: Date, default: null },
    author: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  {
    timestamps: true,
    collection: 'blogs',
    versionKey: false,
  },
);

// Mirrors the query patterns in blogService.list().
blogSchema.index({ status: 1, publishedAt: -1 });
blogSchema.index({ category: 1 });
blogSchema.index({ author: 1 });
blogSchema.index({ tags: 1 });

export type BlogDocument = HydratedDocument<BlogAttrs>;

export const BlogModel: Model<BlogAttrs> = model<BlogAttrs>('Blog', blogSchema);
