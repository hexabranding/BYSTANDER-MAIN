import mongoose from 'mongoose';
import crypto from 'crypto';
import { User, CustomerProfile, CaregiverProfile, Document, Service, Blacklist, Ambulance, OtpToken, PasswordResetToken } from '../models/index.js';
import { getPlatformPricingSettings } from './pricingService.js';
import { hashPassword, comparePassword, generateToken, sanitizeUser, formatAccountStatusMessage } from '../utils/auth.js';
import { generateNumericOtp } from '../utils/otpUtils.js';
import { sendOtpEmail, sendPasswordResetEmail } from './emailService.js';

/**
 * Register a new Customer.
 * Role is strictly locked to 'customer'.
 */
export const registerCustomer = async (data) => {
  const { fullName, email, phone, password, defaultAddress, emergencyContact, patientInfo } = data;

  // 1. Check for existing account by email or phone
  if (email) {
    const existingEmail = await User.findOne({ email });
    if (existingEmail) {
      const err = new Error('An account with this email address already exists');
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }
  }

  if (phone) {
    const existingPhone = await User.findOne({ phone });
    if (existingPhone) {
      const err = new Error('An account with this phone number already exists');
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }
  }

  // 2. Hash password
  const passwordHash = await hashPassword(password);

  // 3. Create User record (role hardcoded to 'customer', ignores any body.role)
  const user = await User.create({
    fullName,
    email: email || null,
    phone: phone || null,
    passwordHash,
    role: 'customer',
    status: 'active',
  });

  // 4. Create associated CustomerProfile with safe rollback
  let profile = null;
  try {
    const patients = patientInfo ? [patientInfo] : [];
    profile = await CustomerProfile.create({
      user: user._id,
      emergencyContact: emergencyContact || {},
      defaultAddress: defaultAddress || {},
      patients,
    });
  } catch (profileErr) {
    // Rollback user creation to prevent orphaned records
    await User.findByIdAndDelete(user._id);
    throw profileErr;
  }

  // 5. Generate token
  const token = generateToken({ id: user._id, role: user.role });

  return {
    user: sanitizeUser(user),
    profile,
    token,
  };
};

/**
 * Register a new Caregiver / Bystander / Nurse.
 * Role is strictly locked to 'caregiver' and verificationStatus to 'pending'.
 */
export const registerCaregiver = async (data) => {
  const {
    fullName,
    email,
    phone,
    password,
    gender,
    qualification,
    nursingRegNo,
    experienceYears,
    bio,
    languages,
    street,
    area,
    city,
    district,
    state,
    pincode,
    address,
    hourlyRate,
    services,
    careSettings,
    coordinates,
  } = data;

  // 1. Check for duplicate account
  if (email) {
    const existingEmail = await User.findOne({ email });
    if (existingEmail) {
      const err = new Error('An account with this email address already exists');
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }
  }

  if (phone) {
    const existingPhone = await User.findOne({ phone });
    if (existingPhone) {
      const err = new Error('An account with this phone number already exists');
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }
  }

  if (nursingRegNo) {
    const existingReg = await CaregiverProfile.findOne({ nursingRegNo });
    if (existingReg) {
      const err = new Error('This nursing registration number is already registered');
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }
  }

  // 2. Hash password
  const passwordHash = await hashPassword(password);

  // 3. Create User record (role hardcoded to 'caregiver')
  const user = await User.create({
    fullName,
    email: email || null,
    phone: phone || null,
    passwordHash,
    role: 'caregiver',
    status: 'pending_verification',
  });

  // 4. Create CaregiverProfile with safe rollback
  let profile = null;
  try {
    let initialServicesOffered = [];
    let initialServices = services && Array.isArray(services) ? services : [];
    if (initialServices.length === 0) {
      const activeCatalog = await Service.find({ isActive: true }).select('_id name');
      initialServicesOffered = activeCatalog.map((s) => s._id);
      initialServices = activeCatalog.map((s) => s.name);
    }

    const resolvedStreet = street || address?.street || data.addressLine1 || '';
    const resolvedArea = area || address?.area || data.locality || '';
    const resolvedDistrict = district || address?.district || 'Ernakulam';
    const resolvedCity = city || address?.city || resolvedArea || resolvedDistrict || 'Kochi, KL';
    const resolvedState = state || address?.state || 'Kerala';
    const resolvedPincode = pincode || address?.pincode || '';

    const resolvedCoords = coordinates || address?.coordinates || data.coordinates || null;
    let initialCoordinates = { latitude: null, longitude: null };
    if (resolvedCoords && typeof resolvedCoords === 'object') {
      const lat = parseFloat(resolvedCoords.latitude ?? resolvedCoords.lat);
      const lng = parseFloat(resolvedCoords.longitude ?? resolvedCoords.lng);
      if (!isNaN(lat) && !isNaN(lng)) {
        initialCoordinates = { latitude: lat, longitude: lng };
      }
    }

    profile = await CaregiverProfile.create({
      user: user._id,
      gender: gender && ['Male', 'Female', 'Other'].includes(gender) ? gender : 'Female',
      qualification,
      nursingRegNo: nursingRegNo || null,
      experienceYears: experienceYears || 0,
      bio: bio || '',
      languages: languages && Array.isArray(languages) ? languages : ['English'],
      street: resolvedStreet,
      area: resolvedArea,
      city: resolvedCity,
      district: resolvedDistrict,
      state: resolvedState,
      pincode: resolvedPincode,
      coordinates: initialCoordinates,
      address: {
        street: resolvedStreet,
        area: resolvedArea,
        city: resolvedCity,
        district: resolvedDistrict,
        state: resolvedState,
        pincode: resolvedPincode,
      },
      hourlyRate: hourlyRate !== undefined ? Number(hourlyRate) : ((await getPlatformPricingSettings())?.hourly?.initialRate || 200),
      bank: {
        holderName: data.bank?.holderName || data.bankHolder || data.holderName || '',
        accountNumber: data.bank?.accountNumber || data.accountNumber || '',
        ifsc: (data.bank?.ifsc || data.ifsc || '').toUpperCase(),
        upiId: data.bank?.upiId || data.upiId || '',
      },
      servicesOffered: initialServicesOffered,
      services: initialServices,
      careSettings:
        careSettings && Array.isArray(careSettings) && careSettings.length
          ? Array.from(
              new Set(
                careSettings
                  .map((s) => (s === 'Home' ? 'Home Care' : s === 'Hospital' ? 'Hospital Care' : s))
                  .filter((s) => ['Home Care', 'Hospital Care'].includes(s)),
              ),
            )
          : ['Home Care'],
      // Strict security defaults: never allow client to declare itself verified
      verificationStatus: 'pending',
      trustScore: 50,
      completedJobs: 0,
      rating: { average: 5.0, count: 0 },
      badges: [],
    });

    // 5. Create Document records if documents were uploaded during application
    const submittedDocs = data.documents || data.docs;

    if (submittedDocs) {
      const docKeyMap = {
        nursingCertificate: 'nursing_registration',
        nursingStudentId: 'college_id',
        identityDoc: 'identity',
        addressProof: 'address_proof',
        policeClearance: 'police_clearance',
        bankProof: 'bank_verification',
      };

      const docItems = Array.isArray(submittedDocs)
        ? submittedDocs
        : Object.entries(submittedDocs).map(([key, val]) => ({
            docId: key,
            type: docKeyMap[key] || key,
            file: val,
          }));

      let createdAny = false;
      for (const item of docItems) {
        if (!item || !item.file) continue;
        const docType = docKeyMap[item.docId] || docKeyMap[item.type] || item.type;
        const validTypes = [
          'identity',
          'address_proof',
          'nursing_registration',
          'college_id',
          'police_clearance',
          'bank_verification',
          'other',
        ];
        if (validTypes.includes(docType)) {
          const fObj = item.file || {};
          const fileName = fObj.name || fObj.fileName || (typeof fObj === 'string' ? fObj : `${docType}.pdf`);
          const fileData = fObj.fileData || item.fileData || null;
          const fileKey = fileData && typeof fileData === 'string' && fileData.startsWith('data:')
            ? fileData
            : `docs/${user._id}/${docType}_${Date.now()}`;

          await Document.create({
            user: user._id,
            caregiverProfile: profile._id,
            documentType: docType,
            fileName,
            fileSize: Number(fObj.size || fObj.fileSize) || 1024,
            mimeType: fObj.type || fObj.mimeType || 'application/pdf',
            fileKey,
            verificationStatus: 'under_review',
          });
          createdAny = true;
        }

      }

      if (createdAny) {
        profile.verificationStatus = 'under_review';
        await profile.save();
      }
    }
  } catch (profileErr) {
    // Rollback user creation
    await User.findByIdAndDelete(user._id);
    throw profileErr;
  }


  // 5. Generate token
  const token = generateToken({ id: user._id, role: user.role });

  return {
    user: sanitizeUser(user),
    profile,
    token,
  };
};

/**
 * Authenticate user by email or phone and password.
 */
export const login = async (identifier, password) => {
  const trimmed = identifier.trim();
  const isEmail = trimmed.includes('@');

  // Query by email (lowercase) or phone with passwordHash included
  const query = isEmail ? { email: trimmed.toLowerCase() } : { phone: trimmed };
  const user = await User.findOne(query).select('+passwordHash');

  // Generic credential error to prevent account enumeration
  if (!user) {
    const err = new Error('Invalid email/phone or password');
    err.statusCode = 401;
    err.name = 'AuthenticationError';
    throw err;
  }

  // Verify password
  const isMatch = await comparePassword(password, user.passwordHash);
  if (!isMatch) {
    const err = new Error('Invalid email/phone or password');
    err.statusCode = 401;
    err.name = 'AuthenticationError';
    throw err;
  }

  // Check account status and blacklist registry
  let activeBlacklist = null;
  if (mongoose.connection?.readyState === 1) {
    try {
      if (user.status === 'blocked' || user.status === 'suspended' || !user.status) {
        if (!user.statusReviewAfter) {
          activeBlacklist = await Blacklist.findOne({
            $or: [
              { user: user._id },
              ...(user.phone ? [{ phone: user.phone }] : []),
              ...(user.email ? [{ email: user.email.toLowerCase() }] : []),
            ],
            status: 'active',
          });
        }
      } else {
        // Check if user was blacklisted in Blacklist ledger
        activeBlacklist = await Blacklist.findOne({
          $or: [
            { user: user._id },
            ...(user.phone ? [{ phone: user.phone }] : []),
            ...(user.email ? [{ email: user.email.toLowerCase() }] : []),
          ],
          status: 'active',
        });
        if (activeBlacklist) {
          user.status = 'blocked';
          user.statusReason = activeBlacklist.reason;
          user.statusReviewAfter = activeBlacklist.reviewAfter;
          await user.save();
        }
      }
    } catch {
      activeBlacklist = null;
    }
  }

  if (user.status === 'blocked' || user.status === 'suspended' || activeBlacklist) {
    const message = formatAccountStatusMessage(user, activeBlacklist);
    const err = new Error(message);
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  // Update last login timestamp
  user.lastLoginAt = new Date();
  await user.save();

  // Load associated profile
  let profile = null;
  if (user.role === 'customer') {
    profile = await CustomerProfile.findOne({ user: user._id });
  } else if (user.role === 'caregiver') {
    profile = await CaregiverProfile.findOne({ user: user._id });
  } else if (user.role === 'ambulance') {
    profile = await Ambulance.findOne({ user: user._id });
  }

  // Generate token
  const token = generateToken({ id: user._id, role: user.role });

  return {
    user: sanitizeUser(user),
    profile,
    token,
  };
};

/**
 * Retrieve current user and profile.
 */
export const getCurrentUser = async (userId) => {
  const user = await User.findById(userId);
  if (!user) {
    const err = new Error('User not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  let profile = null;
  if (user.role === 'customer') {
    profile = await CustomerProfile.findOne({ user: user._id });
  } else if (user.role === 'caregiver') {
    profile = await CaregiverProfile.findOne({ user: user._id });
  } else if (user.role === 'ambulance') {
    profile = await Ambulance.findOne({ user: user._id });
  }

  return {
    user: sanitizeUser(user),
    profile,
  };
};

const GUEST_OTP_CACHE = new Map();

/**
 * Request an instant guest login OTP for urgent customer booking.
 */
export const requestGuestOtp = async (email, mode = 'any') => {
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    const err = new Error('Please provide a valid email address.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const cleanEmail = email.toLowerCase().trim();
  const existingUser = await User.findOne({ email: cleanEmail });

  if (mode === 'login') {
    if (!existingUser) {
      const err = new Error('No customer account found with this email. Please sign up first.');
      err.statusCode = 404;
      err.name = 'NotFoundError';
      throw err;
    }
    if (existingUser.role !== 'customer') {
      const err = new Error(
        `An account with this email exists with the ${existingUser.role} role. Please use the ${existingUser.role} sign-in tab.`
      );
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }
    if (existingUser.status === 'blocked' || existingUser.status === 'suspended') {
      const err = new Error(formatAccountStatusMessage(existingUser));
      err.statusCode = 403;
      err.name = 'ForbiddenError';
      throw err;
    }
  } else if (mode === 'signup') {
    if (existingUser) {
      const err = new Error('An account already exists with this email. Please sign in instead.');
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }
  } else {
    // Default / any mode (legacy fallback)
    if (existingUser && existingUser.role !== 'customer') {
      const err = new Error(
        `An account with this email already exists with the ${existingUser.role} role. Please use standard login.`
      );
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }
  }

  const otp = generateNumericOtp();
  const expiresAtMs = Date.now() + 10 * 60 * 1000; // 10 minutes
  const expiresAtDate = new Date(expiresAtMs);

  // Persist OTP in MongoDB so server restarts or nodemon file edits never invalidate the code
  if (mongoose.connection?.readyState === 1) {
    await OtpToken.findOneAndUpdate(
      { email: cleanEmail },
      { otp, expiresAt: expiresAtDate, attempts: 0, verified: false },
      { upsert: true, returnDocument: 'after' }
    ).catch((e) => console.warn('[OTP DB Sync Warn]', e.message));
  }

  // Sync with memory cache for lightning-fast reads
  GUEST_OTP_CACHE.set(cleanEmail, {
    otp,
    expiresAt: expiresAtMs,
    attempts: 0,
    verified: false,
  });

  console.log(`[Guest OTP Dispatch] Code for ${cleanEmail} (mode: ${mode}): ${otp}`);

  // Send real email via Resend
  let emailDelivery = { success: false };
  try {
    emailDelivery = await sendOtpEmail({
      to: cleanEmail,
      otp,
      mode,
    });
  } catch (err) {
    console.error(`[Guest OTP Dispatch Error] Failed to send email to ${cleanEmail}:`, err.message);
    emailDelivery = { success: false, error: err.message };
  }

  const deliveredTo = emailDelivery.deliveredTo || cleanEmail;
  const isSandboxFallback = Boolean(emailDelivery.isSandboxFallback);

  const message = isSandboxFallback
    ? `Verification code sent to registered test email ${deliveredTo} (for ${cleanEmail}). In Resend test mode, emails are routed to your registered developer account.`
    : `Verification code sent to ${cleanEmail}`;

  return {
    email: cleanEmail,
    deliveredTo,
    isSandboxFallback,
    message,
    emailSent: emailDelivery.success,
    devOtp: process.env.NODE_ENV === 'test' ? otp : undefined,
  };
};

/**
 * Validate guest/signup OTP without creating a User document in MongoDB
 * or removing the OTP from the cache.
 */
export const validateGuestOtp = async (email, otp) => {
  if (!email || !otp) {
    const err = new Error('Email address and 6-digit OTP code are required.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const cleanEmail = email.toLowerCase().trim();
  const cleanOtp = String(otp).trim();

  // Try in-memory cache first, fallback to MongoDB
  let record = GUEST_OTP_CACHE.get(cleanEmail);
  if (!record && mongoose.connection?.readyState === 1) {
    try {
      const dbDoc = await OtpToken.findOne({ email: cleanEmail });
      if (dbDoc) {
        record = {
          otp: dbDoc.otp,
          expiresAt: new Date(dbDoc.expiresAt).getTime(),
          attempts: dbDoc.attempts || 0,
          verified: dbDoc.verified || false,
        };
        GUEST_OTP_CACHE.set(cleanEmail, record);
      }
    } catch (e) {
      console.warn('[OTP DB Read Warn]', e.message);
    }
  }

  if (!record) {
    console.warn(`[Guest OTP Verification] No active OTP found in cache or DB for ${cleanEmail}.`);
    const err = new Error(
      'No active verification code found for this email, or the code has expired. Please request a new code.'
    );
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (Date.now() > record.expiresAt) {
    GUEST_OTP_CACHE.delete(cleanEmail);
    if (mongoose.connection?.readyState === 1) {
      await OtpToken.deleteOne({ email: cleanEmail }).catch(() => {});
    }
    const err = new Error('Verification code has expired. Please request a new code.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (record.attempts >= 5) {
    GUEST_OTP_CACHE.delete(cleanEmail);
    if (mongoose.connection?.readyState === 1) {
      await OtpToken.deleteOne({ email: cleanEmail }).catch(() => {});
    }
    const err = new Error('Too many failed verification attempts. Please request a new code.');
    err.statusCode = 429;
    err.name = 'RateLimitError';
    throw err;
  }

  if (record.otp !== cleanOtp) {
    record.attempts += 1;
    if (mongoose.connection?.readyState === 1) {
      await OtpToken.updateOne({ email: cleanEmail }, { $inc: { attempts: 1 } }).catch(() => {});
    }
    const err = new Error('Incorrect verification code. Please check your email and try again.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  // Mark as verified in cache and DB so subsequent steps confirm verification
  record.verified = true;
  if (mongoose.connection?.readyState === 1) {
    await OtpToken.updateOne({ email: cleanEmail }, { verified: true }).catch(() => {});
  }

  return {
    email: cleanEmail,
    valid: true,
    message: 'Verification code validated successfully.',
  };
};

/**
 * Verify guest login OTP and create or authenticate customer session.
 */
export const verifyGuestOtp = async (email, otp, password, mode = 'any') => {
  if (!email || !otp) {
    const err = new Error('Email address and 6-digit OTP code are required.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const cleanEmail = email.toLowerCase().trim();
  const cleanOtp = String(otp).trim();

  if (mode === 'signup') {
    if (!password || typeof password !== 'string' || password.trim().length < 6) {
      const err = new Error('Password is required for customer registration (minimum 6 characters).');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }
  }

  // Try in-memory cache first, fallback to MongoDB
  let record = GUEST_OTP_CACHE.get(cleanEmail);
  if (!record && mongoose.connection?.readyState === 1) {
    try {
      const dbDoc = await OtpToken.findOne({ email: cleanEmail });
      if (dbDoc) {
        record = {
          otp: dbDoc.otp,
          expiresAt: new Date(dbDoc.expiresAt).getTime(),
          attempts: dbDoc.attempts || 0,
          verified: dbDoc.verified || false,
        };
        GUEST_OTP_CACHE.set(cleanEmail, record);
      }
    } catch (e) {
      console.warn('[OTP DB Read Warn]', e.message);
    }
  }

  if (!record) {
    console.warn(`[Guest OTP Verification] No active OTP found in cache or DB for ${cleanEmail}.`);
    const err = new Error(
      'No active verification code found for this email, or the code has expired. Please request a new code.'
    );
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (Date.now() > record.expiresAt) {
    GUEST_OTP_CACHE.delete(cleanEmail);
    if (mongoose.connection?.readyState === 1) {
      await OtpToken.deleteOne({ email: cleanEmail }).catch(() => {});
    }
    const err = new Error('Verification code has expired. Please request a new code.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (record.attempts >= 5) {
    GUEST_OTP_CACHE.delete(cleanEmail);
    if (mongoose.connection?.readyState === 1) {
      await OtpToken.deleteOne({ email: cleanEmail }).catch(() => {});
    }
    const err = new Error('Too many failed verification attempts. Please request a new code.');
    err.statusCode = 429;
    err.name = 'RateLimitError';
    throw err;
  }

  if (record.otp !== cleanOtp) {
    record.attempts += 1;
    if (mongoose.connection?.readyState === 1) {
      await OtpToken.updateOne({ email: cleanEmail }, { $inc: { attempts: 1 } }).catch(() => {});
    }
    const err = new Error('Incorrect verification code. Please check your email and try again.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  // Clean up OTP on success
  GUEST_OTP_CACHE.delete(cleanEmail);
  if (mongoose.connection?.readyState === 1) {
    await OtpToken.deleteOne({ email: cleanEmail }).catch(() => {});
  }

  let user = await User.findOne({ email: cleanEmail });
  let profile = null;

  if (mode === 'login' && !user) {
    const err = new Error('No customer account found with this email. Please sign up first.');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  if (mode === 'signup' && user) {
    const err = new Error('An account already exists with this email. Please sign in instead.');
    err.statusCode = 409;
    err.name = 'ConflictError';
    throw err;
  }

  if (user) {
    if (user.role !== 'customer') {
      const err = new Error(`This email belongs to a ${user.role} account. Please use standard login.`);
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }

    if (user.status === 'blocked' || user.status === 'suspended') {
      const err = new Error(formatAccountStatusMessage(user));
      err.statusCode = 403;
      err.name = 'ForbiddenError';
      throw err;
    }

    if (user.fullName && user.fullName.includes(' (Guest)')) {
      user.fullName = user.fullName.replace(' (Guest)', '');
    }
    if (password && typeof password === 'string' && password.length >= 6) {
      user.passwordHash = await hashPassword(password);
    }
    user.lastLoginAt = new Date();
    await user.save();
    profile = await CustomerProfile.findOne({ user: user._id });
  } else {
    // Create new customer account via OTP
    const rawPass = password && typeof password === 'string' && password.length >= 6
      ? password
      : crypto.randomUUID();
    const passwordHash = await hashPassword(rawPass);
    const prefix = cleanEmail.split('@')[0];
    const formattedName = prefix.charAt(0).toUpperCase() + prefix.slice(1);

    user = await User.create({
      fullName: formattedName,
      email: cleanEmail,
      passwordHash,
      role: 'customer',
      status: 'active',
      isGuest: false,
      isEmailVerified: true,
      lastLoginAt: new Date(),
    });

    profile = await CustomerProfile.create({
      user: user._id,
      defaultAddress: {
        addressLine: '',
        area: '',
        city: '',
        pincode: '',
      },
      patients: [],
    });
  }

  const token = generateToken({ id: user._id, role: 'customer' });
  const isProfileComplete = Boolean(
    profile &&
    profile.defaultAddress?.addressLine &&
    profile.defaultAddress?.city &&
    profile.patients?.length > 0
  );

  return {
    user: sanitizeUser(user),
    profile,
    token,
    isGuest: false,
    isProfileComplete,
  };
};

/**
 * Set or update password for authenticated user.
 */
export const setPassword = async (userId, newPassword) => {
  if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 6) {
    const err = new Error('Password must be at least 6 characters long.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }
  const passwordHash = await hashPassword(newPassword);
  const user = await User.findByIdAndUpdate(userId, { passwordHash }, { new: true });
  if (!user) {
    const err = new Error('User not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }
  return { message: 'Password updated successfully' };
};

const RESET_TOKEN_EXPIRY_MS = 15 * 60 * 1000;

/**
 * Generates a single-use cryptographic password reset token and emails the reset link.
 * Returns a generic success message when the email is unregistered to avoid account enumeration.
 */
export const requestPasswordReset = async (email) => {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) {
    const err = new Error('Please provide a valid email address');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const user = await User.findOne({ email: cleanEmail });
  if (!user || user.status === 'blocked' || user.status === 'suspended') {
    return {
      message: 'If an account exists with this email, a password reset link has been sent.',
      emailSent: false,
    };
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  await PasswordResetToken.deleteMany({ user: user._id, usedAt: null });
  await PasswordResetToken.create({
    user: user._id,
    email: cleanEmail,
    tokenHash,
    expiresAt: new Date(Date.now() + RESET_TOKEN_EXPIRY_MS),
  });

  const clientOrigin = String(process.env.CLIENT_URL || 'http://localhost:5173')
    .split(',')[0]
    .trim()
    .replace(/\/+$/, '');
  const resetUrl = `${clientOrigin}/reset-password?token=${encodeURIComponent(rawToken)}`;

  const emailResult = await sendPasswordResetEmail({
    to: user.email,
    fullName: user.fullName,
    resetUrl,
    expiresMinutes: 15,
  });

  if (!emailResult?.success) {
    await PasswordResetToken.deleteOne({ tokenHash }).catch(() => {});
    const err = new Error('Unable to send password reset email right now. Please try again shortly.');
    err.statusCode = 503;
    err.name = 'EmailDeliveryError';
    throw err;
  }

  return {
    message: 'If an account exists with this email, a password reset link has been sent.',
    emailSent: true,
  };
};

/**
 * Validates and consumes a single-use password reset token, then updates the user's password hash.
 */
export const resetPasswordWithToken = async (rawToken, newPassword) => {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.trim().length < 32) {
    const err = new Error('This password reset link is invalid or has expired. Please request a new one.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 8) {
    const err = new Error('Password must be at least 8 characters long.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
  const tokenRecord = await PasswordResetToken.findOneAndUpdate(
    {
      tokenHash,
      usedAt: null,
      expiresAt: { $gt: new Date() },
    },
    { $set: { usedAt: new Date() } },
    { new: true },
  );

  if (!tokenRecord) {
    const err = new Error('This password reset link is invalid or has expired. Please request a new one.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const user = await User.findById(tokenRecord.user);
  if (!user) {
    const err = new Error('Account no longer exists.');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  if (user.status === 'blocked' || user.status === 'suspended') {
    const err = new Error(formatAccountStatusMessage(user));
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  const passwordHash = await hashPassword(newPassword);
  await User.findByIdAndUpdate(user._id, { passwordHash }, { new: true });
  await PasswordResetToken.deleteMany({ user: user._id }).catch(() => {});

  return {
    message: 'Your password has been reset successfully. You can now sign in with your new password.',
  };
};
