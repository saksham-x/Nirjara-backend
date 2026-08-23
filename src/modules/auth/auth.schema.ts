import { Role } from '../../constants/enums.js';
import { z } from 'zod';

const email = z
  .string()
  .trim()
  .toLowerCase()
  .email('Must be a valid email address')
  .max(254);

const password = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[a-z]/, 'Password must contain a lowercase letter')
  .regex(/[A-Z]/, 'Password must contain an uppercase letter')
  .regex(/[0-9]/, 'Password must contain a number');

export const registerSchema = z
  .object({
    email,
    password,
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(120),
    role: z.nativeEnum(Role).optional(),
  })
  .strict();

export const loginSchema = z
  .object({
    email,
    password: z.string().min(1, 'Password is required').max(128),
  })
  .strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
