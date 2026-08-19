import type { Role } from '@prisma/client';

declare global {
  namespace Express {
    interface AuthenticatedUser {
      id: string;
      email: string;
      role: Role;
    }

    interface Request {
      user?: AuthenticatedUser;
      id?: string;
    }
  }
}

export {};
