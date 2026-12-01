import mongoose from 'mongoose';

/**
 * Schema for storing one-time verification codes (OTPs) persistently in MongoDB.
 * Uses a TTL index so expired tokens are automatically removed.
 */
const otpTokenSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    otp: {
      type: String,
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    verified: {
      type: Boolean,
      default: false,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 }, // Automatically purged by MongoDB after expiresAt
    },
  },
  {
    timestamps: true,
  }
);

export const OtpToken = mongoose.model('OtpToken', otpTokenSchema);
