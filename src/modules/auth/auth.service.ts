import { Types } from 'mongoose';

import { Role } from '../../constants/enums.js';
import { RefreshTokenModel, UserModel, type UserAttrs } from '../../models/index.js';
import { AppError } from '../../utils/AppError.js';
import { hashPassword, verifyPassword } from '../../utils/password.js';
import {
  generateRefreshToken,
  hashToken,
  refreshTokenExpiry,
  signAccessToken,
} from '../../utils/tokens.js';
import type { LoginInput, RegisterInput } from './auth.schema.js';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: Date;
}

export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

/** A user as loaded from Mongo, before it is narrowed to the public shape. */
type StoredUser = Pick<UserAttrs, '_id' | 'email' | 'name' | 'role' | 'isActive' | 'createdAt'>;

const toPublicUser = (user: StoredUser): PublicUser => ({
  id: user._id.toString(),
  email: user.email,
  name: user.name,
  role: user.role,
  createdAt: user.createdAt,
});

const issueTokens = async (user: StoredUser): Promise<AuthResult> => {
  const accessToken = await signAccessToken({
    sub: user._id.toString(),
    email: user.email,
    role: user.role,
  });

  const { token, tokenHash } = generateRefreshToken();

  await RefreshTokenModel.create({
    tokenHash,
    user: user._id,
    expiresAt: refreshTokenExpiry(),
  });

  return { user: toPublicUser(user), accessToken, refreshToken: token };
};

export const authService = {
  async register(input: RegisterInput): Promise<PublicUser> {
    const existing = await UserModel.exists({ email: input.email }).exec();

    if (existing) {
      throw AppError.conflict('An account with this email already exists');
    }

    const user = await UserModel.create({
      email: input.email,
      name: input.name,
      passwordHash: await hashPassword(input.password),
      role: input.role ?? Role.EDITOR,
    });

    return toPublicUser(user.toObject());
  },

  async login(input: LoginInput): Promise<AuthResult> {
    // passwordHash is select:false on the schema, so ask for it explicitly.
    const user = await UserModel.findOne({ email: input.email })
      .select('+passwordHash')
      .lean()
      .exec();

    if (!user) {
      // Burn a comparable amount of time so absent accounts are not
      // distinguishable from wrong passwords by response timing.
      await hashPassword(input.password);
      throw AppError.unauthorized('Invalid email or password');
    }

    const passwordMatches = await verifyPassword(user.passwordHash, input.password);

    if (!passwordMatches) {
      throw AppError.unauthorized('Invalid email or password');
    }

    if (!user.isActive) {
      throw AppError.forbidden('This account has been deactivated');
    }

    return issueTokens(user);
  },

  async refresh(presentedToken: string): Promise<AuthResult> {
    const tokenHash = hashToken(presentedToken);

    const stored = await RefreshTokenModel.findOne({ tokenHash }).lean().exec();

    if (!stored) {
      throw AppError.unauthorized('Invalid refresh token');
    }

    if (stored.revokedAt) {
      // Presenting an already-rotated token means it leaked; drop the whole
      // family so the attacker and the victim are both logged out.
      await RefreshTokenModel.updateMany(
        { user: stored.user, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      ).exec();

      throw AppError.unauthorized('Refresh token reuse detected. Please log in again.');
    }

    if (stored.expiresAt.getTime() < Date.now()) {
      throw AppError.unauthorized('Refresh token has expired');
    }

    const user = await UserModel.findById(stored.user).lean().exec();

    if (!user) {
      throw AppError.unauthorized('Invalid refresh token');
    }

    if (!user.isActive) {
      throw AppError.forbidden('This account has been deactivated');
    }

    await RefreshTokenModel.updateOne(
      { _id: stored._id },
      { $set: { revokedAt: new Date() } },
    ).exec();

    return issueTokens(user);
  },

  async logout(presentedToken: string | undefined): Promise<void> {
    if (!presentedToken) return;

    await RefreshTokenModel.updateMany(
      { tokenHash: hashToken(presentedToken), revokedAt: null },
      { $set: { revokedAt: new Date() } },
    ).exec();
  },

  async logoutAll(userId: string): Promise<void> {
    if (!Types.ObjectId.isValid(userId)) return;

    await RefreshTokenModel.updateMany(
      { user: new Types.ObjectId(userId), revokedAt: null },
      { $set: { revokedAt: new Date() } },
    ).exec();
  },

  async me(userId: string): Promise<PublicUser> {
    if (!Types.ObjectId.isValid(userId)) {
      throw AppError.notFound('User not found');
    }

    const user = await UserModel.findById(userId).lean().exec();

    if (!user) {
      throw AppError.notFound('User not found');
    }

    return toPublicUser(user);
  },
};
