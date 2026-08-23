/**
 * Domain enums. These previously came from the generated Prisma client; with
 * Mongoose they are plain constant objects so that both the runtime values and
 * the union types stay available to schemas, validators and application code.
 */

export const Role = {
  ADMIN: 'ADMIN',
  EDITOR: 'EDITOR',
} as const;

export type Role = (typeof Role)[keyof typeof Role];

export const ROLE_VALUES = Object.values(Role);

export const BlogStatus = {
  DRAFT: 'DRAFT',
  PUBLISHED: 'PUBLISHED',
  ARCHIVED: 'ARCHIVED',
} as const;

export type BlogStatus = (typeof BlogStatus)[keyof typeof BlogStatus];

export const BLOG_STATUS_VALUES = Object.values(BlogStatus);
