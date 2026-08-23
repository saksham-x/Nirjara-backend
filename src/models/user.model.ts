import { Schema, model, type HydratedDocument, type Model, type Types } from 'mongoose';

import { ROLE_VALUES, Role } from '../constants/enums.js';

export interface UserAttrs {
  _id: Types.ObjectId;
  email: string;
  passwordHash: string;
  name: string;
  role: Role;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserAttrs>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    // Never travels with a plain find(); callers that need it ask for it
    // explicitly with .select('+passwordHash').
    passwordHash: { type: String, required: true, select: false },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    role: { type: String, enum: ROLE_VALUES, default: Role.EDITOR, required: true },
    isActive: { type: Boolean, default: true, required: true },
  },
  {
    timestamps: true,
    collection: 'users',
    versionKey: false,
  },
);

export type UserDocument = HydratedDocument<UserAttrs>;

export const UserModel: Model<UserAttrs> = model<UserAttrs>('User', userSchema);
