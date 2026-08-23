import { Schema, model, type HydratedDocument, type Model, type Types } from 'mongoose';

export interface RefreshTokenAttrs {
  _id: Types.ObjectId;
  tokenHash: string;
  user: Types.ObjectId;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

const refreshTokenSchema = new Schema<RefreshTokenAttrs>(
  {
    tokenHash: { type: String, required: true, unique: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'refresh_tokens',
    versionKey: false,
  },
);

/**
 * TTL index — MongoDB reaps expired tokens itself, so the collection does not
 * grow without bound the way the Postgres table would have.
 */
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type RefreshTokenDocument = HydratedDocument<RefreshTokenAttrs>;

export const RefreshTokenModel: Model<RefreshTokenAttrs> = model<RefreshTokenAttrs>(
  'RefreshToken',
  refreshTokenSchema,
);
