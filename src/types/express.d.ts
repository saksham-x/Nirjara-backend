import type { Role } from '../constants/enums.js';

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
