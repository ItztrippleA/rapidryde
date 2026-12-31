import type {
  EmailOutboxItem,
  EmailTemplate,
  EmailTheme,
} from '../mail/email.types';
import type { FareFactors } from '../pricing/fare.types';
import type { RideSession } from '../rides/ride.types';

/** NIN holder details returned by Dojah, kept for the admin desk. */
export type DojahIdentity = {
  found: boolean;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  gender?: string;
  birthdate?: string;
  checkedAt?: number;
  /** Result of Dojah document analysis on the uploaded NIN slip. */
  slipCheck?: {
    /** true = VALID, false = INVALID, null = Dojah could not tell. */
    valid: boolean | null;
    reason?: string;
    documentType?: string;
    documentNumberMasked?: string;
    error?: string;
    checkedAt: number;
  };
};

/** Masked NIN / KYC state for customers and drivers. Full NIN is never stored in plain text. */
export type UserIdentity = {
  maskedNin?: string;
  /** Encrypted full NIN (AES-256-GCM) for admin Dojah re-checks. Never sent to clients. */
  ninEnc?: string;
  /** Uploaded NIN slip / NIN photo URL, kept for manual review. */
  slipUrl?: string;
  slipAttached?: boolean;
  /** Last Dojah NIN lookup result, for the admin desk. */
  dojah?: DojahIdentity;
  status?: 'empty' | 'pending' | 'approved' | 'rejected';
  /** Admin unapproved this account. The next NIN submission goes to manual review. */
  needsAdminReview?: boolean;
  failureReason?: string;
  consented?: boolean;
  /** Dojah selfie match score 0–100 when provider is dojah. */
  matchConfidence?: number;
  provider?: 'dojah' | 'manual' | string;
  /** Dojah enrolled face id (1:N collection). */
  faceId?: string;
  verifiedAt?: number;
  updatedAt?: number;
};

/** Desk role for an admin account. Matches the admin console roles. */
export type AdminRole =
  | 'owner'
  | 'operations'
  | 'support'
  | 'finance'
  | 'viewer';

/** One-time link that lets a person create an admin console login. */
export type AdminInvite = {
  token: string;
  email: string;
  name?: string;
  role: AdminRole;
  invitedBy?: string;
  createdAt: number;
  expiresAt: number;
  acceptedAt?: number;
  acceptedUserId?: string;
};

export type StoredUser = {
  id: string;
  role: 'customer' | 'driver' | 'admin';
  /** Desk role when role is admin. */
  adminRole?: AdminRole;
  phone: string;
  email?: string;
  googleId?: string;
  passwordHash?: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  middleName?: string;
  referral?: string;
  /** Driver who referred this customer (resolved from the signup code). */
  referredByDriverId?: string;
  /** Driver commission discount active until this epoch ms. */
  referralDiscountUntil?: number | null;
  photoUrl?: string;
  dob?: string;
  gender?: string;
  address?: string;
  state?: string;
  city?: string;
  lga?: string;
  identity?: UserIdentity;
  /** SHA-256 of NIN + pepper. Unique across accounts when set. */
  ninHash?: string;
  /** Public account code: drivers RRD-3456, customers RR-2342. */
  publicCode?: string;
  /** How a driver pays for access: paid plan or 10% per trip. */
  payMode?: 'none' | 'commission' | 'subscription';
  commissionPercent?: number | null;
  status: 'active' | 'pending' | 'suspended' | 'closed' | 'under_review';
  createdAt: number;
  updatedAt?: number;
};

/** Full driver onboarding payload kept server-side for review. */
export type DriverApplication = {
  userId: string;
  profile: Record<string, unknown>;
  identity: Record<string, unknown>;
  licence: Record<string, unknown>;
  vehicle: Record<string, unknown>;
  inspection: Record<string, unknown>;
  bank: Record<string, unknown>;
  emergency: Record<string, unknown>;
  status: 'draft' | 'under_review' | 'approved' | 'rejected';
  submittedAt: number | null;
  updatedAt: number;
};

export type StoredOtp = {
  phone: string;
  code: string;
  purpose: string;
  expiresAt: number;
};

export type StoredRefresh = {
  token: string;
  userId: string;
  expiresAt: number;
};

export type OtpVerification = {
  token: string;
  phone: string;
  purpose: string;
  expiresAt: number;
};

/** Driver check-in when a trip dwells / crawls in one area. */
export type TripIssue = {
  id: string;
  rideId: string;
  driverId: string | null;
  customerId: string | null;
  reason:
    | 'traffic'
    | 'weather'
    | 'breakdown'
    | 'security'
    | 'all_ok'
    | 'no_response'
    | 'other';
  urgency: 'normal' | 'security';
  status: 'open' | 'following' | 'resolved';
  note: string;
  deskNote: string;
  latitude: number | null;
  longitude: number | null;
  radiusM: number | null;
  avgSpeedKmh: number | null;
  windowMs: number | null;
  city: string | null;
  payload: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
};

export type {
  EmailOutboxItem,
  EmailTemplate,
  EmailTheme,
  FareFactors,
  RideSession,
};
