import mongoose from 'mongoose';
import { Booking, CaregiverProfile, CustomerProfile, User, Service, Transaction, Review } from '../models/index.js';
import { getPlatformPricingSettings, calculateComprehensiveQuote, calculateCaregiverHourlyRate } from './pricingService.js';
import {
  getLocalTimeInTimezone,
  calculateTotalHours,
} from '../utils/bookingDateUtils.js';
import { safeDispatchNotification } from './notificationService.js';
import { sendBookingLinkedEmails } from './emailService.js';
import { recordBookingTransaction } from './adminFinanceService.js';
import { getIO } from '../socket.js';
import {
  DEFAULT_BROADCAST_RADIUS_KM,
  isWithinRadius,
  resolveCoordinates,
  calculateDistanceKm,
} from '../utils/geoUtils.js';

const dispatchBookingConfirmedEmailsAsync = (booking) => {
  Promise.resolve()
    .then(() => sendBookingLinkedEmails({ booking }))
    .catch((err) => {
      console.error('[Email Service] Booking confirmation email dispatch failed:', err?.message || err);
    });
};

const CONFIRMED_CAREGIVER_STATUSES = new Set(['confirmed', 'in_progress', 'completed']);

const stripPhoneFromInstructions = (text = '') =>
  String(text || '')
    .replace(/Emergency Contact Phone:\s*[^\n]*/gi, 'Emergency Contact Phone: [Hidden until confirmed]')
    .replace(/(?:\+?\d[\d\s-]{7,}\d)/g, '[Hidden]');

/**
 * Redacts customer name, phone, email, exact street address, landmark, and precise GPS
 * coordinates from a booking payload until a caregiver is confirmed on the booking.
 * Preserves coarse area, city, district, state, pincode, and distanceKm for job matching.
 *
 * @param {Object} rawBooking
 * @returns {Object}
 */
export const redactBookingForUnconfirmedCaregiver = (rawBooking) => {
  if (!rawBooking || typeof rawBooking !== 'object') return rawBooking;
  const obj = rawBooking.toObject ? rawBooking.toObject() : { ...rawBooking };

  if (obj.customer && typeof obj.customer === 'object') {
    obj.customer = {
      _id: obj.customer._id,
      fullName: 'Verified Client',
      avatar: '',
    };
  } else {
    obj.customerName = 'Verified Client';
  }

  if (obj.location && typeof obj.location === 'object') {
    const { addressLine, landmark, coordinates, ...safeLoc } = obj.location;
    obj.location = {
      ...safeLoc,
      addressLine: '',
      landmark: '',
    };
  }

  if (obj.patientDetails && typeof obj.patientDetails === 'object') {
    obj.patientDetails = {
      ...obj.patientDetails,
      name: 'Patient',
      specialInstructions: obj.patientDetails.specialInstructions
        ? stripPhoneFromInstructions(obj.patientDetails.specialInstructions)
        : obj.patientDetails.specialInstructions,
    };
  }

  obj.isContactHidden = true;
  return obj;
};

/**
 * Check if the current MongoDB connection supports multi-document ACID transactions.
 * Requires a Replica Set or Sharded cluster topology.
 * @returns {boolean}
 */
export const isTransactionSupported = () => {
  try {
    const client = mongoose.connection?.client;
    if (!client) return false;
    const topology = client.topology?.description;
    const topologyType = topology?.type;
    if (topologyType === 'ReplicaSetWithPrimary' || topologyType === 'Sharded') {
      return true;
    }
    if (topology?.servers) {
      for (const server of topology.servers.values()) {
        if (server.type === 'RSPrimary') return true;
      }
    }
    return false;
  } catch (err) {
    return false;
  }
};

/**
 * Helper to execute an operation inside a MongoDB ACID transaction with automatic retry
 * on transient transaction errors or write conflicts (e.g. WiredTiger WriteConflict code 112).
 *
 * Enforces fail-closed safety: If transaction support (ReplicaSet / Sharded) is not available,
 * throws HTTP 503 ServiceUnavailableError rather than running an unsafe read-then-insert race.
 *
 * @param {Function} workFn - Async function (session) => Promise<any>
 * @param {number} [maxRetries=3] - Maximum retry attempts
 * @returns {Promise<any>}
 */
export const executeWithTransactionRetry = async (workFn, maxRetries = 3) => {
  if (!isTransactionSupported()) {
    const err = new Error(
      'Booking operations require a MongoDB replica set or sharded deployment with multi-document transaction support to guarantee concurrency safety.',
    );
    err.statusCode = 503;
    err.name = 'ServiceUnavailableError';
    throw err;
  }

  let attempts = 0;
  while (attempts < maxRetries) {
    attempts++;
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await workFn(session);
      });
      return result;
    } catch (error) {
      const isTransient =
        error?.hasErrorLabel?.('TransientTransactionError') ||
        error?.code === 112 ||
        error?.message?.includes('WriteConflict');

      if (isTransient && attempts < maxRetries) {
        // Exponential jitter backoff (20-70ms) before retry
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 50 + 20));
        continue;
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }
};

/**
 * Synchronize customer profile from booking details if profile is incomplete.
 */
const syncCustomerProfileFromBooking = async (customerId, location, patientDetails) => {
  try {
    let custProfile = await CustomerProfile.findOne({ user: customerId });
    if (!custProfile) {
      custProfile = await CustomerProfile.create({
        user: customerId,
        defaultAddress: {
          street: location?.street || '',
          addressLine: location?.addressLine || '',
          area: location?.area || '',
          city: location?.city || 'Kochi, KL',
          district: location?.district || 'Ernakulam',
          state: location?.state || 'Kerala',
          pincode: location?.pincode || '',
        },
        patients: patientDetails?.name
          ? [
              {
                name: patientDetails.name,
                age: patientDetails.age || null,
                gender: patientDetails.gender || 'Other',
                relation: patientDetails.relation || 'Self',
                condition: patientDetails.condition || '',
              },
            ]
          : [],
      });
    } else {
      let modified = false;
      if (!custProfile.defaultAddress?.addressLine && location?.addressLine) {
        custProfile.defaultAddress = {
          street: location.street || custProfile.defaultAddress?.street || '',
          addressLine: location.addressLine || '',
          area: location.area || '',
          city: location.city || 'Kochi, KL',
          district: location.district || 'Ernakulam',
          state: location.state || 'Kerala',
          pincode: location.pincode || '',
        };
        modified = true;
      }
      if (patientDetails?.name && (!custProfile.patients || custProfile.patients.length === 0)) {
        custProfile.patients = [
          {
            name: patientDetails.name,
            age: patientDetails.age || null,
            gender: patientDetails.gender || 'Other',
            relation: patientDetails.relation || 'Self',
            condition: patientDetails.condition || '',
          },
        ];
        modified = true;
      }
      if (modified) {
        await custProfile.save();
      }
    }

    // Clean user metadata
    const userDoc = await User.findById(customerId);
    if (userDoc) {
      let userModified = false;
      if (userDoc.isGuest) {
        userDoc.isGuest = false;
        userModified = true;
      }
      if (userDoc.fullName && userDoc.fullName.includes(' (Guest)')) {
        userDoc.fullName = userDoc.fullName.replace(' (Guest)', '');
        userModified = true;
      }
      if (userModified) {
        await userDoc.save();
      }
    }
  } catch (profErr) {
    console.warn('[Auto-populate profile from booking warning]', profErr?.message);
  }
};

/**
 * Create a new Booking request.
 * Supports:
 * 1. Targeted Booking: If caregiverId is supplied, verifies caregiver verification, service offering, schedule fit, and serializes conflict lock.
 * 2. On-Demand Broadcast Booking: If caregiverId is omitted, snapshot service catalog base rate, creates unassigned pending booking, and broadcasts real-time alerts to all active verified caregivers.
 */
export const createBooking = async (customerId, bookingData) => {
  const { caregiverId, serviceId, startDateTime, endDateTime, timezone, location, patientDetails } =
    bookingData;

  // 1. Verify Customer user exists and is active
  const customer = await User.findById(customerId);
  if (!customer || customer.status !== 'active') {
    const err = new Error('Customer account is not eligible to create bookings');
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  // 2. Targeted Booking Mode: Verify caregiver account & verification status first if caregiverId provided
  let caregiver = null;
  if (caregiverId) {
    caregiver = await CaregiverProfile.findById(caregiverId).populate('user');
    if (!caregiver) {
      const err = new Error('Selected caregiver does not exist');
      err.statusCode = 404;
      err.name = 'NotFoundError';
      throw err;
    }

    if (caregiver.verificationStatus !== 'verified') {
      const err = new Error(
        `Caregiver is not verified (status: ${caregiver.verificationStatus}) and cannot accept bookings`,
      );
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    if (!caregiver.user || caregiver.user.status !== 'active') {
      const err = new Error('Caregiver account is currently suspended, blocked, or inactive');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }
  }

  // 3. Verify Service Catalog Record
  const service = await Service.findById(serviceId);
  if (!service || !service.isActive) {
    const err = new Error('Selected service is inactive or does not exist');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  // 4. Validate Duration Bounds (Universal rule: Minimum 2 hours, customer freedom beyond 2 hrs)
  const durationHours = calculateTotalHours(startDateTime, endDateTime);
  const MIN_BOOKING_HOURS = 2;
  if (durationHours < MIN_BOOKING_HOURS) {
    const err = new Error(
      `Booking duration must be at least ${MIN_BOOKING_HOURS} hours (selected: ${durationHours} hrs)`,
    );
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  // 5. Targeted Booking validation (schedule, offerings, conflict)
  if (caregiver) {

    const hasConfiguredServices =
      (Array.isArray(caregiver.servicesOffered) && caregiver.servicesOffered.length > 0) ||
      (Array.isArray(caregiver.services) && caregiver.services.length > 0);

    const offersService = !hasConfiguredServices
      ? true
      : caregiver.servicesOffered?.some((sId) => String(sId) === String(service._id)) ||
        caregiver.services?.some(
          (s) =>
            String(s).toLowerCase().trim() === service.name.toLowerCase().trim() ||
            String(s).toLowerCase().trim() === (service.slug || '').toLowerCase().trim(),
        );

    if (!offersService) {
      const err = new Error(`Caregiver does not offer the requested service: '${service.name}'`);
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    const caregiverTz = caregiver.timezone || 'Asia/Kolkata';
    const localStart = getLocalTimeInTimezone(startDateTime, caregiverTz);
    const localEnd = getLocalTimeInTimezone(endDateTime, caregiverTz);

    const isMultiDay =
      bookingData.bookingType === 'daily' ||
      bookingData.bookingType === 'monthly' ||
      Number(bookingData.days) > 1;

    const dateException = caregiver.dateExceptions?.find((ex) => ex.date === localStart.dateStr);

    if (dateException) {
      if (!dateException.isAvailable) {
        const err = new Error(
          `Caregiver is unavailable on ${localStart.dateStr} due to a scheduled leave (${dateException.reason || 'Leave'})`,
        );
        err.statusCode = 400;
        err.name = 'ValidationError';
        throw err;
      }

      // Slot containment check applies to single-day hourly shifts; multi-day daily/monthly shifts span across multiple days
      if (!isMultiDay) {
        const fitsExceptionSlot = dateException.slots?.some(
          (slot) => slot.start <= localStart.timeStr && slot.end >= localEnd.timeStr,
        );
        if (!fitsExceptionSlot) {
          const err = new Error(
            `Requested shift [${localStart.timeStr} – ${localEnd.timeStr}] falls outside caregiver available slots on ${localStart.dateStr}`,
          );
          err.statusCode = 400;
          err.name = 'ValidationError';
          throw err;
        }
      }
    } else {
      const weekdaySchedule = caregiver.weeklySchedule?.find((w) => w.day === localStart.day);

      if (!weekdaySchedule || !weekdaySchedule.isAvailable) {
        const err = new Error(
          `Caregiver does not work on ${localStart.day}s according to their weekly schedule`,
        );
        err.statusCode = 400;
        err.name = 'ValidationError';
        throw err;
      }

      // Slot containment check applies to single-day hourly shifts; multi-day daily/monthly shifts span across multiple days
      if (!isMultiDay) {
        const fitsRegularSlot = weekdaySchedule.slots?.some(
          (slot) => slot.start <= localStart.timeStr && slot.end >= localEnd.timeStr,
        );
        if (!fitsRegularSlot) {
          const err = new Error(
            `Requested shift [${localStart.timeStr} – ${localEnd.timeStr}] falls outside caregiver regular working hours on ${localStart.day}s`,
          );
          err.statusCode = 400;
          err.name = 'ValidationError';
          throw err;
        }
      }
    }

    const pricingConfig = await getPlatformPricingSettings();
    const quote = calculateComprehensiveQuote({
      bookingType: bookingData.bookingType || 'hourly',
      hours: durationHours,
      days: bookingData.days || (durationHours >= 24 ? Math.ceil(durationHours / 24) : 1),
      caregiver,
      service,
      pricingConfig,
    });
    const hourlyRate = quote.effectiveHourlyRate;
    const totalAmount = quote.baseAmount;
    const discountAmount = quote.discountAmount || 0;

    return executeWithTransactionRetry(async (session) => {
      await CaregiverProfile.updateOne(
        { _id: caregiver._id },
        { $inc: { bookingLockVersion: 1 } },
        { session },
      );

      const conflict = await Booking.findOne({
        caregiver: caregiver._id,
        status: { $in: ['pending', 'confirmed', 'in_progress'] },
        startDateTime: { $lt: endDateTime },
        endDateTime: { $gt: startDateTime },
      }).session(session);

      if (conflict) {
        const conflictErr = new Error(
          'Caregiver already has a confirmed or pending booking (or shift in-progress) during this scheduled interval',
        );
        conflictErr.statusCode = 409;
        conflictErr.name = 'ConflictError';
        throw conflictErr;
      }

      const [createdBooking] = await Booking.create(
        [
          {
            customer: customerId,
            caregiver: caregiver._id,
            caregiverUser: caregiver.user._id,
            service: service._id,
            serviceName: service.name,
            serviceCategory: service.category,
            bookingType: quote.bookingType,
            days: quote.days,
            discountAmount,
            hourlyRate,
            totalHours: durationHours,
            totalAmount,
            currency: 'INR',
            startDateTime,
            endDateTime,
            timezone: timezone || caregiverTz,
            preferredGender: bookingData.preferredGender || 'Any',
            isUrgent: Boolean(
              bookingData.isUrgent ||
              String(patientDetails?.specialInstructions || '').toUpperCase().includes('URGENT DISPATCH') ||
              String(patientDetails?.specialInstructions || '').toUpperCase().includes('URGENT ON-DEMAND')
            ),
            location,
            patientDetails,
            status: 'pending',
            paymentStatus: 'unpaid',
          },
        ],
        { session },
      );

      await recordBookingTransaction(createdBooking, 'escrow_held', { session });
      return createdBooking;
    });

    await syncCustomerProfileFromBooking(customerId, location, patientDetails);
    return createdBooking;
  }

  // 5. On-Demand Broadcast Booking Mode (Swiggy / Uber delivery style)
  // Derive transparent canonical hourly rate from Service Catalog & Platform Pricing
  const broadcastPricing = await getPlatformPricingSettings();
  const broadcastQuote = calculateComprehensiveQuote({
    bookingType: bookingData.bookingType || 'hourly',
    hours: durationHours,
    days: bookingData.days || (durationHours >= 24 ? Math.ceil(durationHours / 24) : 1),
    service,
    pricingConfig: broadcastPricing,
  });
  const hourlyRate = broadcastQuote.effectiveHourlyRate;
  const totalAmount = broadcastQuote.baseAmount;
  const discountAmount = broadcastQuote.discountAmount || 0;
  const broadcastExpiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1-hour broadcast TTL

  // Ensure location has valid coordinates for 30 km radius matching
  const locationWithCoords = {
    ...location,
    coordinates: location?.coordinates?.latitude && location?.coordinates?.longitude
      ? {
          latitude: Number(location.coordinates.latitude),
          longitude: Number(location.coordinates.longitude),
        }
      : resolveCoordinates(location),
  };

  const createdBooking = await executeWithTransactionRetry(async (session) => {
    const [created] = await Booking.create(
      [
        {
          customer: customerId,
          caregiver: null,
          caregiverUser: null,
          service: service._id,
          serviceName: service.name,
          serviceCategory: service.category,
          bookingType: broadcastQuote.bookingType,
          days: broadcastQuote.days,
          discountAmount,
          hourlyRate,
          totalHours: durationHours,
          totalAmount,
          currency: 'INR',
          startDateTime,
          endDateTime,
          timezone: timezone || 'Asia/Kolkata',
          preferredGender: bookingData.preferredGender || 'Any',
          isUrgent: Boolean(
            bookingData.isUrgent ||
            String(patientDetails?.specialInstructions || '').toUpperCase().includes('URGENT DISPATCH') ||
            String(patientDetails?.specialInstructions || '').toUpperCase().includes('URGENT ON-DEMAND')
          ),
          broadcastExpiresAt,
          location: locationWithCoords,
          patientDetails,
          status: 'pending',
          paymentStatus: 'unpaid',
        },
      ],
      { session },
    );

    await recordBookingTransaction(created, 'escrow_held', { session });
    return created;
  });

  // Real-time broadcast: Emit Socket.IO event and dispatch alerts to active verified caregivers within 30 km radius
  try {
    const io = getIO();
    let populated = null;
    if (io) {
      populated = await Booking.findById(createdBooking._id)
        .populate('customer', 'fullName email phone avatar')
        .populate('service', 'name slug category baseHourlyRate')
        .lean();
      // Admin monitoring room receives the broadcast with full details
      io.to('role:admin').emit('booking:broadcast', populated || createdBooking);
    }

    const verifiedFilter = { verificationStatus: 'verified' };
    if (bookingData.preferredGender && bookingData.preferredGender !== 'Any') {
      verifiedFilter.gender = bookingData.preferredGender;
    }

    const verifiedCaregivers = await CaregiverProfile.find(verifiedFilter)
      .select('user city area district coordinates maxDistanceKm address')
      .lean();

    for (const cg of verifiedCaregivers) {
      if (!cg.user) continue;

      // 30 km radius filter (or caregiver's custom maxDistanceKm)
      const allowedRadius = Math.min(DEFAULT_BROADCAST_RADIUS_KM, cg.maxDistanceKm || DEFAULT_BROADCAST_RADIUS_KM);
      const geoCheck = isWithinRadius(locationWithCoords, cg, allowedRadius);
      if (!geoCheck.isWithin) {
        continue; // Exclude caregivers outside the 30 km radius
      }

      // Real-time Socket.IO emission targeted to this specific caregiver within radius (PII redacted until confirmed)
      if (io) {
        const payloadForCaregiver = redactBookingForUnconfirmedCaregiver({
          ...(populated || createdBooking.toObject?.() || createdBooking),
          distanceKm: geoCheck.distanceKm !== null ? geoCheck.distanceKm : 5.0,
        });
        io.to(`user:${cg.user}`).emit('booking:broadcast', payloadForCaregiver);
      }

      const distanceText = geoCheck.distanceKm !== null ? ` (${geoCheck.distanceKm} km away)` : '';
      const urgentBooking = Boolean(createdBooking.isUrgent);

      safeDispatchNotification({
        recipient: cg.user,
        type: 'booking_created',
        title: urgentBooking ? 'Urgent Booking Broadcast' : 'New Booking Broadcast',
        message: `${urgentBooking ? 'Urgent care request' : 'New booking request'} for ${service.name} in ${location?.city || 'your area'}${distanceText}${bookingData.preferredGender && bookingData.preferredGender !== 'Any' ? ` (${bookingData.preferredGender} requested)` : ''}.`,
        metadata: {
          bookingId: createdBooking._id,
          serviceName: service.name,
          city: location?.city || '',
          distanceKm: geoCheck.distanceKm,
          preferredGender: bookingData.preferredGender || 'Any',
          isUrgent: urgentBooking,
        },
      });
    }
  } catch (notifyErr) {
    console.error('Broadcast notification dispatch error:', notifyErr.message);
  }

  await syncCustomerProfileFromBooking(customerId, location, patientDetails);
  return createdBooking;
};

/**
 * List bookings authorized for the calling user.
 * Role-filtered:
 * - Customers see their own bookings.
 * - Caregivers see bookings assigned to them.
 * - Admins see all bookings across the platform.
 */
export const getBookings = async (user, query = {}) => {
  const { status, page = 1, limit = 10 } = query;
  const filter = {};
  let caregiverProfileForListing = null;

  // Object-Level Authorization Filter
  if (user.role === 'customer') {
    filter.customer = user._id;
    // Auto-expire broadcast requests that reached 1 hour without any applicants
    if (mongoose.connection?.readyState !== 0 && typeof Booking.updateMany === 'function') {
      const expireQuery = {
        customer: user._id,
        caregiver: null,
        status: 'pending',
        broadcastExpiresAt: { $lt: new Date() },
        $or: [{ applicants: { $exists: false } }, { applicants: { $size: 0 } }],
      };
      const expiringIds = await Booking.find(expireQuery).distinct('_id').catch(() => []);
      if (expiringIds.length > 0) {
        await Booking.updateMany(
          { _id: { $in: expiringIds } },
          { $set: { status: 'expired' } },
        ).catch(() => {});
        await Transaction.updateMany(
          { booking: { $in: expiringIds }, status: 'escrow_held' },
          { $set: { status: 'cancelled', cancelledAt: new Date() } },
        ).catch(() => {});
      }
    }
  } else if (user.role === 'caregiver') {
    caregiverProfileForListing = await CaregiverProfile.findOne({ user: user._id })
      .select('verificationStatus gender city area district coordinates maxDistanceKm address')
      .lean();
    const isVerifiedCaregiver = caregiverProfileForListing?.verificationStatus === 'verified';

    const isAssignedOnly =
      query.assignedOnly === true ||
      query.assignedOnly === 'true' ||
      query.scope === 'assigned' ||
      query.scope === 'bookings';

    // Unverified caregivers cannot view open broadcasts; they only see bookings already assigned to them
    if (isAssignedOnly || !isVerifiedCaregiver) {
      filter.caregiverUser = user._id;
      if (status && status !== 'all') {
        filter.status = status;
      }
    } else {
      // Verified caregivers see bookings assigned to them OR open broadcast requests available for claiming
      const caregiverGender = caregiverProfileForListing?.gender || user.gender;

      let genderMatch = ['Any', null];
      if (caregiverGender) {
        const formatted = caregiverGender.charAt(0).toUpperCase() + caregiverGender.slice(1).toLowerCase();
        genderMatch = ['Any', formatted, caregiverGender.toLowerCase(), null];
      }

      const openBroadcastQuery = {
        caregiver: null,
        status: 'pending',
        declinedByCaregivers: { $ne: user._id },
        preferredGender: { $in: genderMatch },
        $or: [
          { broadcastExpiresAt: null },
          { broadcastExpiresAt: { $gt: new Date() } },
        ],
      };

      const declinedBroadcastQuery = {
        caregiver: null,
        declinedByCaregivers: user._id,
      };

      if (status === 'pending') {
        filter.$or = [
          { caregiverUser: user._id, status: 'pending' },
          openBroadcastQuery,
        ];
      } else if (status === 'rejected' || status === 'declined') {
        filter.$or = [
          { caregiverUser: user._id, status: 'rejected' },
          declinedBroadcastQuery,
        ];
      } else if (status) {
        filter.caregiverUser = user._id;
        filter.status = status;
      } else {
        filter.$or = [
          { caregiverUser: user._id },
          openBroadcastQuery,
          declinedBroadcastQuery,
        ];
      }
    }
  } else if (user.role === 'admin') {
    if (query.customerId && mongoose.Types.ObjectId.isValid(query.customerId)) {
      filter.customer = query.customerId;
    }
    if (query.caregiverId && mongoose.Types.ObjectId.isValid(query.caregiverId)) {
      filter.$or = [
        { caregiver: query.caregiverId },
        { caregiverUser: query.caregiverId },
      ];
    }
  }

  if (status && ['pending', 'confirmed', 'cancelled', 'rejected', 'completed'].includes(status)) {
    if (user.role !== 'caregiver') {
      filter.status = status;
    }
  }

  const parsedPage = Math.max(1, parseInt(page, 10) || 1);
  const parsedLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
  const skip = (parsedPage - 1) * parsedLimit;

  const [bookings, total] = await Promise.all([
    Booking.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parsedLimit)
      .populate('customer', 'fullName email phone avatar')
      .populate({
        path: 'caregiver',
        select: 'qualification city hourlyRate avatar gender rating experienceYears bio',
        populate: { path: 'user', select: 'fullName email phone avatar' },
      })
      .populate('service', 'name slug category baseHourlyRate')
      .populate({
        path: 'applicants.caregiver',
        select: 'qualification city hourlyRate avatar gender rating experienceYears bio trustScore badges',
        populate: { path: 'user', select: 'fullName email phone avatar' },
      })
      .populate('applicants.caregiverUser', 'fullName email phone avatar'),
    Booking.countDocuments(filter),
  ]);

  // Caregiver view: attach calculated distanceKm, filter open broadcast shifts to 30 km radius, and redact customer PII until confirmed
  if (user.role === 'caregiver') {
    const cgProfile = caregiverProfileForListing;
    const isVerifiedCaregiver = cgProfile?.verificationStatus === 'verified';
    const allowedRadius = Math.min(DEFAULT_BROADCAST_RADIUS_KM, cgProfile?.maxDistanceKm || DEFAULT_BROADCAST_RADIUS_KM);

    const mappedBookings = [];
    for (const b of bookings) {
      const bObj = b.toObject ? b.toObject() : b;
      const isAssignedToMe =
        (bObj.caregiverUser?._id && String(bObj.caregiverUser._id) === String(user._id)) ||
        (bObj.caregiverUser && String(bObj.caregiverUser) === String(user._id)) ||
        (bObj.caregiver?._id && String(bObj.caregiver._id) === String(user._id)) ||
        (bObj.caregiver && String(bObj.caregiver) === String(user._id));

      const geo = isWithinRadius(bObj.location, cgProfile, allowedRadius);
      bObj.distanceKm = geo.distanceKm !== null ? geo.distanceKm : 5.0;

      // Keep if assigned to this caregiver, OR if verified caregiver and open broadcast within 30 km radius
      if (isAssignedToMe || (isVerifiedCaregiver && geo.isWithin)) {
        const isConfirmedForMe =
          isAssignedToMe && CONFIRMED_CAREGIVER_STATUSES.has(String(bObj.status || '').toLowerCase());
        mappedBookings.push(isConfirmedForMe ? bObj : redactBookingForUnconfirmedCaregiver(bObj));
      }
    }

    // Sort by proximity (closest shifts first) when viewing open broadcast jobs
    mappedBookings.sort((a, b) => {
      const aAssigned = (a.caregiverUser?._id && String(a.caregiverUser._id) === String(user._id)) ? 1 : 0;
      const bAssigned = (b.caregiverUser?._id && String(b.caregiverUser._id) === String(user._id)) ? 1 : 0;
      if (aAssigned !== bAssigned) return bAssigned - aAssigned;
      return (a.distanceKm ?? 999) - (b.distanceKm ?? 999);
    });

    return {
      bookings: mappedBookings,
      pagination: {
        total: mappedBookings.length,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.ceil(mappedBookings.length / parsedLimit) || 1,
      },
    };
  }

  return {
    bookings,
    pagination: {
      total,
      page: parsedPage,
      limit: parsedLimit,
      totalPages: Math.ceil(total / parsedLimit) || 1,
    },
  };
};

const BOOKING_CODE_REGEX = /^BK-[A-Z0-9]{4,12}$/i;
const LEGACY_BOOKING_HEX_CODE_REGEX = /^BK-([0-9A-F]{6})$/i;

const populateBookingDetails = (query) => {
  if (!query || typeof query.populate !== 'function') return query;
  return query
    .populate('customer', 'fullName email phone avatar')
    .populate([
      {
        path: 'caregiver',
        select: 'qualification city hourlyRate avatar gender rating experienceYears bio',
        populate: { path: 'user', select: 'fullName email phone avatar' },
      },
      {
        path: 'applicants.caregiver',
        select: 'qualification city hourlyRate avatar gender rating experienceYears bio trustScore badges',
        populate: { path: 'user', select: 'fullName email phone avatar' },
      },
      {
        path: 'applicants.caregiverUser',
        select: 'fullName email phone avatar',
      },
    ])
    .populate('service', 'name slug category baseHourlyRate');
};

/**
 * Retrieve a single booking with object-level authorization.
 * Accepts either a MongoDB ObjectId or a public bookingCode (e.g. BK-9X4M2Q).
 */
export const getBookingById = async (user, bookingId) => {
  const rawIdentifier = String(bookingId || '').trim();
  const isObjectId = mongoose.Types.ObjectId.isValid(rawIdentifier);
  const isBookingCode = BOOKING_CODE_REGEX.test(rawIdentifier);

  if (!isObjectId && !isBookingCode) {
    const err = new Error('Booking not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  let booking = null;
  if (isObjectId) {
    booking = await populateBookingDetails(Booking.findById(rawIdentifier));
  } else {
    const normalizedCode = rawIdentifier.toUpperCase();
    booking = await populateBookingDetails(Booking.findOne({ bookingCode: normalizedCode }));

    // Fallback for legacy records created before stored bookingCode existed
    if (!booking) {
      const legacyMatch = normalizedCode.match(LEGACY_BOOKING_HEX_CODE_REGEX);
      if (legacyMatch && typeof Booking.findOne === 'function') {
        const suffix = legacyMatch[1];
        booking = await populateBookingDetails(
          Booking.findOne({
            $expr: {
              $regexMatch: {
                input: { $toString: '$_id' },
                regex: `${suffix}$`,
                options: 'i',
              },
            },
          }),
        );
      }
    }
  }

  if (!booking) {
    const err = new Error('Booking not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  // Object-Level Authorization Check
  const isCustomer = booking.customer._id.toString() === user._id.toString();
  const isAssignedCaregiver = Boolean(
    booking.caregiverUser && booking.caregiverUser.toString() === user._id.toString(),
  );
  const isApplicant = Boolean(
    booking.applicants &&
      booking.applicants.some((a) => {
        const uId = a.caregiverUser?._id || a.caregiverUser;
        return uId && uId.toString() === user._id.toString();
      }),
  );
  const isDeclinedCaregiver = Boolean(
    booking.declinedByCaregivers &&
      booking.declinedByCaregivers.some((d) => (d?._id || d).toString() === user._id.toString()),
  );
  let isBroadcastOpen = !booking.caregiver && booking.status === 'pending' && user.role === 'caregiver';
  const isAdmin = user.role === 'admin';

  // Only verified caregivers may access open broadcast details
  let cgProfileForDetail = null;
  if (user.role === 'caregiver' && (isBroadcastOpen || mongoose.connection?.readyState === 1)) {
    cgProfileForDetail = await CaregiverProfile.findOne({ user: user._id })
      .select('verificationStatus city area district coordinates maxDistanceKm address')
      .lean()
      .catch(() => null);
    if (isBroadcastOpen && cgProfileForDetail?.verificationStatus !== 'verified') {
      isBroadcastOpen = false;
    }
  }

  if (!isCustomer && !isAssignedCaregiver && !isApplicant && !isBroadcastOpen && !isDeclinedCaregiver && !isAdmin) {
    const err = new Error('You are not authorized to view this booking record');
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  let bookingObj = booking.toObject ? booking.toObject() : booking;

  // 1-Hour Broadcast Expiry Check
  const isBroadcast = !booking.caregiver;
  const isPastExpiry = booking.broadcastExpiresAt && new Date() > new Date(booking.broadcastExpiresAt);
  const hasApplicants = Array.isArray(booking.applicants) && booking.applicants.length > 0;

  if (isBroadcast && isPastExpiry) {
    if (!hasApplicants && (booking.status === 'pending' || bookingObj.status === 'pending')) {
      bookingObj.status = 'expired';
      bookingObj.isBroadcastExpired = true;
      if (mongoose.connection?.readyState !== 0 && typeof Booking.updateOne === 'function') {
        Booking.updateOne({ _id: booking._id }, { $set: { status: 'expired' } }).catch(() => {});
        Transaction.updateOne(
          { booking: booking._id, status: 'escrow_held' },
          { $set: { status: 'cancelled', cancelledAt: new Date() } },
        ).catch(() => {});
      }
    } else if (hasApplicants) {
      bookingObj.isBroadcastClosed = true;
    }
  }

  if (!bookingObj.customerRating && mongoose.connection.readyState !== 0) {
    const customerReview = await Review.findOne({ booking: booking._id, reviewerRole: 'customer' }).lean();
    if (customerReview) {
      bookingObj.customerRating = {
        average: customerReview.rating,
        ...customerReview.criteria,
        comment: customerReview.comment,
        at: customerReview.createdAt,
      };
      bookingObj.customerReview = customerReview;
    }
  }

  if (user.role === 'caregiver') {
    if (cgProfileForDetail) {
      const geo = isWithinRadius(bookingObj.location, cgProfileForDetail, DEFAULT_BROADCAST_RADIUS_KM);
      bookingObj.distanceKm = geo.distanceKm !== null ? geo.distanceKm : 5.0;
    }
    const isConfirmedForMe =
      isAssignedCaregiver && CONFIRMED_CAREGIVER_STATUSES.has(String(bookingObj.status || '').toLowerCase());
    if (!isConfirmedForMe) {
      bookingObj = redactBookingForUnconfirmedCaregiver(bookingObj);
    }
  }

  return bookingObj;
};

/**
 * Caregiver accepts a pending booking request.
 * Concurrency protected: Mutates caregiver document inside an ACID transaction
 * to serialize competing acceptances, rechecks for conflicting confirmed bookings,
 * and atomically updates status to confirmed with compare-and-swap (CAS).
 */
export const acceptBooking = async (user, bookingId) => {
  if (!mongoose.Types.ObjectId.isValid(bookingId)) {
    const err = new Error('Booking not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  const result = await executeWithTransactionRetry(async (session) => {
    // 1. Re-read the booking inside transaction to guarantee fresh state
    const booking = await Booking.findById(bookingId).session(session);
    if (!booking) {
      const err = new Error('Booking not found');
      err.statusCode = 404;
      err.name = 'NotFoundError';
      throw err;
    }

    // 2. State machine transition check
    if (booking.status !== 'pending') {
      const err = new Error(
        `Cannot accept booking with status '${booking.status}'. Only pending requests can be accepted.`,
      );
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    // 3. Resolve accepting caregiver profile
    let caregiver = null;
    if (booking.caregiver) {
      // Targeted booking: Only the assigned caregiver can accept
      if (!booking.caregiverUser || booking.caregiverUser.toString() !== user._id.toString()) {
        const err = new Error('Only the assigned caregiver can accept this booking request');
        err.statusCode = 403;
        err.name = 'ForbiddenError';
        throw err;
      }
      caregiver = await CaregiverProfile.findById(booking.caregiver)
        .populate('user')
        .session(session);
    } else {
      // Broadcast booking: Any active, verified caregiver can claim
      if (user.role !== 'caregiver') {
        const err = new Error('Only registered caregivers can accept open care requests');
        err.statusCode = 403;
        err.name = 'ForbiddenError';
        throw err;
      }
      caregiver = await CaregiverProfile.findOne({ user: user._id })
        .populate('user')
        .session(session);
    }

    if (
      !caregiver ||
      caregiver.verificationStatus !== 'verified' ||
      !caregiver.user ||
      caregiver.user.status !== 'active'
    ) {
      const err = new Error(
        'Caregiver is not currently active or verified to accept this booking engagement',
      );
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    // 4. Mutate caregiver document to serialize competing acceptances and bookings for this caregiver
    await CaregiverProfile.updateOne(
      { _id: caregiver._id },
      { $inc: { bookingLockVersion: 1 } },
      { session },
    );

    // 5. Recheck for overlapping active (confirmed or in_progress) bookings for this caregiver inside transaction
    const conflict = await Booking.findOne({
      _id: { $ne: booking._id },
      caregiver: caregiver._id,
      status: { $in: ['confirmed', 'in_progress'] },
      startDateTime: { $lt: booking.endDateTime },
      endDateTime: { $gt: booking.startDateTime },
    }).session(session);

    if (conflict) {
      const conflictErr = new Error(
        'Cannot accept booking: another confirmed or in-progress engagement conflicts with this time interval',
      );
      conflictErr.statusCode = 409;
      conflictErr.name = 'ConflictError';
      throw conflictErr;
    }

    // 6. Acceptance Logic:
    // Case A: Targeted Booking (caregiver was specifically chosen at booking time) -> Instantly confirm
    if (booking.caregiver) {
      const updated = await Booking.findOneAndUpdate(
        { _id: booking._id, status: 'pending' },
        {
          $set: {
            caregiver: caregiver._id,
            caregiverUser: caregiver.user._id,
            status: 'confirmed',
            acceptedAt: new Date(),
          },
        },
        { returnDocument: 'after', session },
      );

      if (!updated) {
        const freshBooking = await Booking.findById(booking._id).session(session);
        const conflictErr = new Error(
          `Cannot accept booking: status changed concurrently to '${freshBooking ? freshBooking.status : 'unknown'}'`,
        );
        conflictErr.statusCode = 409;
        conflictErr.name = 'ConflictError';
        throw conflictErr;
      }

      // Update transaction ledger with the winning caregiver
      if (mongoose.connection?.readyState !== 0 || Object.prototype.hasOwnProperty.call(Transaction, 'updateOne')) {
        await Transaction.updateOne(
          { booking: booking._id },
          { $set: { caregiver: caregiver._id, caregiverUser: caregiver.user._id } },
          { session },
        ).catch(() => {});
      }

      // Real-time broadcast and customer notification
      try {
        const io = getIO();
        if (io) {
          io.emit('booking:claimed', {
            bookingId: booking._id.toString(),
            caregiverId: caregiver._id.toString(),
            caregiverName: caregiver.name || user.name,
          });
        }
        safeDispatchNotification({
          recipient: booking.customer,
          type: 'booking_accepted',
          title: 'Caretaker Confirmed',
          message: `${caregiver.name || user.name || 'A caretaker'} has accepted your booking #${String(booking._id).slice(-6)}.`,
          metadata: {
            bookingId: booking._id,
            caregiverName: caregiver.name || user.name,
          },
        });
      } catch (notifErr) {
        console.error('Acceptance notification error:', notifErr.message);
      }

      return updated.populate([
        { path: 'customer', select: 'fullName email phone' },
        {
          path: 'caregiver',
          select: 'qualification city hourlyRate avatar gender rating experienceYears bio',
          populate: { path: 'user', select: 'fullName email phone avatar' },
        },
        { path: 'service', select: 'name slug category baseHourlyRate' },
      ]);
    }

    // Case B: On-Demand Broadcast Booking -> Multi-Caregiver Acceptance / Bidding Model
    // 0. Broadcast Expiration Check (1-Hour Acceptance Window)
    if (booking.broadcastExpiresAt && new Date() > new Date(booking.broadcastExpiresAt)) {
      const err = new Error('This broadcast request has expired (1-hour window elapsed).');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    // 1. Gender Requirement Check
    if (
      booking.preferredGender &&
      booking.preferredGender !== 'Any' &&
      caregiver.gender &&
      caregiver.gender !== booking.preferredGender
    ) {
      const err = new Error(
        `This booking specifically requested a ${booking.preferredGender} caretaker.`,
      );
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    // 2. Duplicate Application Check
    const alreadyApplied = booking.applicants?.some(
      (a) =>
        String(a.caregiver) === String(caregiver._id) ||
        String(a.caregiverUser) === String(caregiver.user._id),
    );
    if (alreadyApplied) {
      const err = new Error('You have already accepted/applied for this booking request.');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    const activePricing = await getPlatformPricingSettings();
    const applicantTier = calculateCaregiverHourlyRate(caregiver, activePricing);
    const applicantRate = applicantTier.rate;
    const applicantTotal = Math.round(applicantRate * booking.totalHours);
    booking.applicants = booking.applicants || [];
    booking.applicants.push({
      caregiver: caregiver._id,
      caregiverUser: caregiver.user._id,
      hourlyRate: applicantRate,
      totalAmount: applicantTotal,
      appliedAt: new Date(),
      status: 'applied',
    });

    await booking.save({ session });

    // Real-time Socket.IO and Customer Notification
    try {
      const io = getIO();
      if (io) {
        io.to(`booking:${booking._id}`).emit('booking:applicant_added', {
          bookingId: booking._id.toString(),
          applicant: {
            caregiver: caregiver._id,
            caregiverUser: caregiver.user._id,
            hourlyRate: caregiver.hourlyRate,
            totalAmount: applicantTotal,
            caregiverName: caregiver.user?.fullName || caregiver.name,
            avatar: caregiver.avatar,
            gender: caregiver.gender,
            qualification: caregiver.qualification,
            rating: caregiver.rating,
          },
        });
        io.to(`user:${booking.customer}`).emit('booking:applicant_added', {
          bookingId: booking._id.toString(),
        });
      }
      safeDispatchNotification({
        recipient: booking.customer,
        type: 'booking_accepted',
        title: 'Caretaker Offer Received',
        message: `${caregiver.user?.fullName || caregiver.name || 'A caretaker'} has accepted your booking request (₹${caregiver.hourlyRate}/hr). Review and choose your caretaker.`,
        metadata: {
          bookingId: booking._id,
          caregiverId: caregiver._id,
          caregiverName: caregiver.user?.fullName || caregiver.name,
          hourlyRate: caregiver.hourlyRate,
        },
      });
    } catch (notifErr) {
      console.error('Acceptance notification error:', notifErr.message);
    }

    const populatedBroadcast = await booking.populate([
      { path: 'customer', select: 'fullName email phone' },
      { path: 'service', select: 'name slug category baseHourlyRate' },
      {
        path: 'applicants.caregiver',
        select: 'qualification city hourlyRate avatar gender rating experienceYears bio trustScore badges',
        populate: { path: 'user', select: 'fullName email phone avatar' },
      },
      { path: 'applicants.caregiverUser', select: 'fullName email phone avatar' },
    ]);
    return redactBookingForUnconfirmedCaregiver(populatedBroadcast);
  });

  if (result?.status === 'confirmed') {
    dispatchBookingConfirmedEmailsAsync(result);
  }
  return result;
};

/**
 * Customer chooses a caretaker from the applicants list who accepted the broadcast.
 * Confirms the booking with the selected caretaker and updates pricing to that caretaker's rate.
 */
export const selectCaregiver = async (user, bookingId, caregiverId) => {
  if (!mongoose.Types.ObjectId.isValid(bookingId) || !mongoose.Types.ObjectId.isValid(caregiverId)) {
    const err = new Error('Valid booking and caregiver identifiers are required');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const result = await executeWithTransactionRetry(async (session) => {
    const booking = await Booking.findById(bookingId).session(session);
    if (!booking) {
      const err = new Error('Booking not found');
      err.statusCode = 404;
      err.name = 'NotFoundError';
      throw err;
    }

    const isCustomer = booking.customer.toString() === user._id.toString();
    const isAdmin = user.role === 'admin';
    if (!isCustomer && !isAdmin) {
      const err = new Error('Only the customer who created this booking can choose the caretaker');
      err.statusCode = 403;
      err.name = 'ForbiddenError';
      throw err;
    }

    if (booking.status !== 'pending') {
      const err = new Error(`Cannot select caretaker for a booking with status '${booking.status}'`);
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    const applicant = booking.applicants?.find(
      (a) => String(a.caregiver) === String(caregiverId) || String(a.caregiverUser) === String(caregiverId),
    );
    if (!applicant) {
      const err = new Error('The selected caretaker has not applied for or accepted this booking');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    const caregiver = await CaregiverProfile.findById(applicant.caregiver)
      .populate('user')
      .session(session);
    if (
      !caregiver ||
      caregiver.verificationStatus !== 'verified' ||
      !caregiver.user ||
      caregiver.user.status !== 'active'
    ) {
      const err = new Error('Selected caregiver is not currently active or verified');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    // Serialize conflict lock on caregiver
    await CaregiverProfile.updateOne(
      { _id: caregiver._id },
      { $inc: { bookingLockVersion: 1 } },
      { session },
    );

    // Verify conflict
    const conflict = await Booking.findOne({
      _id: { $ne: booking._id },
      caregiver: caregiver._id,
      status: { $in: ['confirmed', 'in_progress'] },
      startDateTime: { $lt: booking.endDateTime },
      endDateTime: { $gt: booking.startDateTime },
    }).session(session);

    if (conflict) {
      const err = new Error('Selected caretaker has another conflicting booking during this time');
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }

    // Assign caregiver & update pricing to chosen caretaker's rate
    booking.caregiver = caregiver._id;
    booking.caregiverUser = caregiver.user._id;
    booking.hourlyRate = applicant.hourlyRate || caregiver.hourlyRate;
    booking.totalAmount = Math.round(booking.hourlyRate * booking.totalHours);
    booking.status = 'confirmed';
    booking.acceptedAt = new Date();

    // Mark applicant status
    booking.applicants.forEach((a) => {
      if (String(a.caregiver) === String(caregiver._id)) {
        a.status = 'selected';
      } else {
        a.status = 'rejected';
      }
    });

    await booking.save({ session });

    // Update financial transaction ledger with the chosen rate and caregiver
    await recordBookingTransaction(booking, 'escrow_held', { session }).catch(() => {});

    // Notify selected caregiver
    safeDispatchNotification({
      recipient: caregiver.user._id,
      type: 'booking_confirmed',
      title: 'You were selected!',
      message: `The customer selected you for booking #${String(booking._id).slice(-6)}! Please be ready for your shift.`,
      metadata: { bookingId: booking._id },
    });

    // Notify other applicants
    for (const app of booking.applicants) {
      if (String(app.caregiver) !== String(caregiver._id) && app.caregiverUser) {
        safeDispatchNotification({
          recipient: app.caregiverUser,
          type: 'booking_declined',
          title: 'Booking Assigned to Another Caretaker',
          message: `The customer has selected another caretaker for booking #${String(booking._id).slice(-6)}.`,
          metadata: { bookingId: booking._id },
        });
      }
    }

    // Emit Socket.IO event
    try {
      const io = getIO();
      if (io) {
        io.to(`booking:${booking._id}`).emit('booking:caregiver_selected', {
          bookingId: booking._id.toString(),
          caregiverId: caregiver._id.toString(),
          caregiverName: caregiver.user.fullName || caregiver.name,
        });
        io.emit('booking:claimed', {
          bookingId: booking._id.toString(),
          caregiverId: caregiver._id.toString(),
        });
      }
    } catch (_) {}

    return booking.populate([
      { path: 'customer', select: 'fullName email phone' },
      {
        path: 'caregiver',
        select: 'qualification city hourlyRate avatar gender rating experienceYears bio',
        populate: { path: 'user', select: 'fullName email phone avatar' },
      },
      { path: 'service', select: 'name slug category baseHourlyRate' },
      {
        path: 'applicants.caregiver',
        select: 'qualification city hourlyRate avatar gender rating experienceYears bio trustScore badges',
        populate: { path: 'user', select: 'fullName email phone avatar' },
      },
      { path: 'applicants.caregiverUser', select: 'fullName email phone avatar' },
    ]);
  });

  if (result?.status === 'confirmed') {
    dispatchBookingConfirmedEmailsAsync(result);
  }
  return result;
};

/**
 * Customer picks a verified caretaker directly (e.g. after the 1-hour broadcast expires with no acceptance)
 * and dispatches a direct pending care request to that caretaker.
 */
export const requestDirectCaregiver = async (user, bookingId, caregiverId) => {
  if (!mongoose.Types.ObjectId.isValid(bookingId) || !mongoose.Types.ObjectId.isValid(caregiverId)) {
    const err = new Error('Valid booking and caregiver identifiers are required');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  return executeWithTransactionRetry(async (session) => {
    const booking = await Booking.findById(bookingId).session(session);
    if (!booking) {
      const err = new Error('Booking not found');
      err.statusCode = 404;
      err.name = 'NotFoundError';
      throw err;
    }

    const isCustomer = booking.customer.toString() === user._id.toString();
    const isAdmin = user.role === 'admin';
    if (!isCustomer && !isAdmin) {
      const err = new Error('Only the customer who created this booking can send a care request');
      err.statusCode = 403;
      err.name = 'ForbiddenError';
      throw err;
    }

    const canAssignDirect =
      ['pending', 'expired', 'rejected'].includes(booking.status) &&
      (!booking.caregiver || booking.status === 'rejected');
    if (!canAssignDirect) {
      const err = new Error(`Cannot send direct request for a booking with status '${booking.status}'`);
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    // Look up by CaregiverProfile._id or linked User._id
    let caregiver = await CaregiverProfile.findById(caregiverId).populate('user').session(session);
    if (!caregiver) {
      caregiver = await CaregiverProfile.findOne({ user: caregiverId }).populate('user').session(session);
    }

    if (
      !caregiver ||
      caregiver.verificationStatus !== 'verified' ||
      !caregiver.user ||
      caregiver.user.status !== 'active'
    ) {
      const err = new Error('Selected caretaker is not currently active or verified');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    const conflict = await Booking.findOne({
      _id: { $ne: booking._id },
      caregiver: caregiver._id,
      status: { $in: ['confirmed', 'in_progress'] },
      startDateTime: { $lt: booking.endDateTime },
      endDateTime: { $gt: booking.startDateTime },
    }).session(session);

    if (conflict) {
      const err = new Error('Selected caretaker has another confirmed booking during this schedule');
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }

    const pricingConfig = await getPlatformPricingSettings();
    const quote = calculateComprehensiveQuote({
      bookingType: booking.bookingType || 'hourly',
      hours: booking.totalHours,
      days: booking.days || 1,
      caregiver,
      pricingConfig,
    });

    booking.caregiver = caregiver._id;
    booking.caregiverUser = caregiver.user._id;
    booking.hourlyRate = quote.effectiveHourlyRate;
    booking.totalAmount = quote.baseAmount;
    booking.discountAmount = quote.discountAmount || 0;
    booking.status = 'pending';
    booking.broadcastExpiresAt = null;
    booking.rejectedAt = null;
    booking.cancellationReason = null;
    booking.declinedByCaregivers = (booking.declinedByCaregivers || []).filter(
      (id) => String(id) !== String(caregiver.user._id),
    );

    await booking.save({ session });

    if (mongoose.connection?.readyState !== 0 || Object.prototype.hasOwnProperty.call(Transaction, 'updateOne')) {
      await Transaction.updateOne(
        { booking: booking._id },
        {
          $set: {
            caregiver: caregiver._id,
            caregiverUser: caregiver.user._id,
          },
        },
        { session },
      ).catch(() => {});
    }

    const customerUser = await User.findById(booking.customer).select('fullName').lean();
    const customerName = customerUser?.fullName || 'A customer';
    const urgentDirect = Boolean(booking.isUrgent);

    safeDispatchNotification({
      recipient: caregiver.user._id,
      type: 'booking_created',
      title: urgentDirect ? 'Urgent Direct Care Request' : 'New Direct Care Request',
      message: `${customerName} selected you${urgentDirect ? ' (urgent)' : ''} for ${booking.serviceName} (#${String(booking._id).slice(-6)}). Review and accept to confirm.`,
      metadata: {
        bookingId: booking._id,
        caregiverId: caregiver._id,
        directRequest: true,
        isUrgent: urgentDirect,
      },
    });

    try {
      const io = getIO();
      if (io) {
        const payload = {
          bookingId: booking._id.toString(),
          caregiverId: caregiver._id.toString(),
          serviceName: booking.serviceName,
          location: booking.location,
          directRequest: true,
          isUrgent: urgentDirect,
        };
        io.to(`user:${caregiver.user._id}`).emit('booking:broadcast', payload);
        io.to(`booking:${booking._id}`).emit('booking:direct_requested', payload);
      }
    } catch (_) {}

    return booking.populate([
      { path: 'customer', select: 'fullName email phone' },
      {
        path: 'caregiver',
        select: 'qualification city hourlyRate avatar gender rating experienceYears bio',
        populate: { path: 'user', select: 'fullName email phone avatar' },
      },
      { path: 'service', select: 'name slug category baseHourlyRate' },
    ]);
  });
};

/**
 * Authorized participant (customer, caregiver, or admin) cancels a booking.
 * Concurrency protected: Uses atomic conditional updates matching current expected status
 * to prevent lost updates or invalid lifecycle transitions against racing acceptances.
 */
export const cancelBooking = async (user, bookingId, cancellationReason) => {
  if (!mongoose.Types.ObjectId.isValid(bookingId)) {
    const err = new Error('Booking not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  const booking = await Booking.findById(bookingId);
  if (!booking) {
    const err = new Error('Booking not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  // Authorization: Participant (Customer or Caregiver) or Admin
  const isCustomer = booking.customer.toString() === user._id.toString();
  const isCaregiver = Boolean(
    booking.caregiverUser && booking.caregiverUser.toString() === user._id.toString(),
  );
  const isAdmin = user.role === 'admin';

  if (!isCustomer && !isCaregiver && !isAdmin) {
    const err = new Error('You are not authorized to cancel this booking engagement');
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  // Lifecycle check: only pending or confirmed can be cancelled
  if (booking.status === 'cancelled') {
    const err = new Error('Booking is already cancelled');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (booking.status === 'in_progress') {
    const err = new Error('Cannot cancel a booking engagement that is actively in progress. Please contact support.');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (booking.status === 'completed') {
    const err = new Error('Cannot cancel a completed booking engagement');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (booking.status === 'rejected') {
    const err = new Error('Cannot cancel a rejected booking request');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const isUrgentBooking = Boolean(
    booking.isUrgent ||
    String(booking.patientDetails?.specialInstructions || '').toUpperCase().includes('URGENT'),
  );
  const isDirectBooking = Boolean(booking.caregiver);

  if (!isAdmin && isUrgentBooking) {
    const err = new Error(
      'Urgent bookings cannot be cancelled once dispatched. Please contact support for assistance.',
    );
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (!isAdmin && booking.status === 'confirmed') {
    const err = new Error(
      'Booking cannot be cancelled once a caretaker has been assigned. Please contact support for assistance.',
    );
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (!isAdmin && isDirectBooking) {
    const err = new Error(
      'Direct bookings cannot be cancelled. Please contact support for assistance.',
    );
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  // Atomic conditional update on the expected current status to prevent lost updates
  // against racing acceptance or modifications
  const now = new Date();
  const queryFilter = {
    _id: booking._id,
    status: booking.status,
  };

  if (!isAdmin) {
    queryFilter.status = 'pending';
    queryFilter.caregiver = null;
  }

  const updatedBooking = await Booking.findOneAndUpdate(
    queryFilter,
    {
      $set: {
        status: 'cancelled',
        paymentStatus: 'cancelled',
        cancelledAt: now,
        cancelledBy: user._id,
        cancelledByRole: user.role,
        cancellationReason: cancellationReason || 'Cancelled by participant',
      },
    },
    { returnDocument: 'after' },
  );

  if (!updatedBooking) {
    // Race condition detected: booking status was modified between findById and findOneAndUpdate
    const recheck = await Booking.findById(bookingId);
    if (!recheck) {
      const err = new Error('Booking not found');
      err.statusCode = 404;
      err.name = 'NotFoundError';
      throw err;
    }

    if (recheck.status === 'cancelled') {
      const err = new Error('Booking is already cancelled');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    if (booking.status === 'pending' && recheck.status === 'confirmed') {
      const err = new Error(
        'Booking was confirmed by the caregiver while cancellation was being processed. Once a caretaker is assigned, cancellation is no longer available.',
      );
      err.statusCode = 409;
      err.name = 'ConflictError';
      throw err;
    }

    const err = new Error(
      `Cannot cancel booking: current status is '${recheck.status}'. Expected '${booking.status}'.`,
    );
    err.statusCode = 409;
    err.name = 'ConflictError';
    throw err;
  }

  const targetStatus = booking.paidAt ? 'refunded' : 'cancelled';
  await recordBookingTransaction(updatedBooking, targetStatus).catch((txErr) => {
    console.warn('[Ledger Warning] Could not record cancellation transaction:', txErr.message);
  });

  return updatedBooking.populate([
    { path: 'customer', select: 'fullName email phone' },
    { path: 'service', select: 'name slug category baseHourlyRate' },
  ]);
};

/**
 * Reject / decline a pending booking request.
 * Authorized for the assigned caregiver or platform admin.
 */
export const rejectBooking = async (user, bookingId, rejectionReason = '') => {
  if (!mongoose.Types.ObjectId.isValid(bookingId)) {
    const err = new Error('Booking not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  const booking = await Booking.findById(bookingId);
  if (!booking) {
    const err = new Error('Booking not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  // Authorization: Assigned caregiver, prospective caregiver on broadcast, or admin
  const isAssignedCaregiver = Boolean(
    booking.caregiverUser && booking.caregiverUser.toString() === user._id.toString(),
  );
  const isBroadcastOpen = !booking.caregiver && !booking.caregiverUser && user.role === 'caregiver';
  const isAdmin = user.role === 'admin';

  if (!isAssignedCaregiver && !isBroadcastOpen && !isAdmin) {
    const err = new Error('You are not authorized to reject this booking request');
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  // If this is a broadcast job and an individual caregiver declines it,
  // we add them to declinedByCaregivers so it hides from their feed without canceling it for others!
  if (isBroadcastOpen && !isAdmin) {
    if (mongoose.connection?.readyState !== 0 || Object.prototype.hasOwnProperty.call(Booking, 'updateOne')) {
      await Booking.updateOne(
        { _id: booking._id },
        { $addToSet: { declinedByCaregivers: user._id } },
      ).catch(() => {});
    }
    return { ...(booking.toObject ? booking.toObject() : booking), status: 'rejected' };
  }

  // Lifecycle check: only pending bookings can be rejected
  if (booking.status === 'rejected') {
    const err = new Error('Booking request is already rejected');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  if (booking.status !== 'pending') {
    const err = new Error(
      `Cannot reject booking with status '${booking.status}'. Only pending booking requests can be rejected.`,
    );
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  // Atomic conditional update to prevent race conditions
  const now = new Date();
  const updated = await Booking.findOneAndUpdate(
    { _id: booking._id, status: 'pending' },
    {
      $set: {
        status: 'rejected',
        rejectedAt: now,
        cancellationReason: rejectionReason || 'Declined by caregiver',
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    const recheck = await Booking.findById(bookingId);
    if (!recheck) {
      const err = new Error('Booking not found');
      err.statusCode = 404;
      err.name = 'NotFoundError';
      throw err;
    }
    if (recheck.status === 'rejected') {
      const err = new Error('Booking request is already rejected');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }
    const err = new Error(
      `Cannot reject booking: booking status changed to '${recheck.status}' concurrently.`,
    );
    err.statusCode = 409;
    err.name = 'ConflictError';
    throw err;
  }

  // Safely dispatch in-app notification to the customer
  safeDispatchNotification({
    recipient: booking.customer,
    type: 'booking_cancelled',
    title: 'Booking Request Declined',
    message: `The caregiver was unable to accept your booking for ${booking.serviceName}.`,
    metadata: { bookingId: String(booking._id), status: 'rejected' },
    idempotencyKey: `booking:rejected:${booking._id}`,
  });

  // Update ledger status to refunded or cancelled on rejection
  const targetRejectStatus = booking.paidAt ? 'refunded' : 'cancelled';
  await recordBookingTransaction(updated, targetRejectStatus).catch((txErr) => {
    console.warn('[Ledger Warning] Could not record cancellation transaction on rejection:', txErr.message);
  });

  return updated.populate([
    { path: 'customer', select: 'fullName email phone' },
    { path: 'service', select: 'name slug category baseHourlyRate' },
  ]);
};

/**
 * Customer re-broadcasts an expired or pending on-demand booking request.
 * Resets the 1-hour broadcast window, clears declines, and alerts nearby caretakers.
 */
export const rebroadcastBooking = async (user, bookingId) => {
  if (!mongoose.Types.ObjectId.isValid(bookingId)) {
    const err = new Error('Booking not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  const booking = await Booking.findById(bookingId);
  if (!booking) {
    const err = new Error('Booking not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  const isCustomer = booking.customer.toString() === user._id.toString();
  const isAdmin = user.role === 'admin';
  if (!isCustomer && !isAdmin) {
    const err = new Error('Only the customer who created this request can re-broadcast it');
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  if (booking.caregiver) {
    const err = new Error('Cannot re-broadcast a booking that is already assigned to a caretaker');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  // Reset 1-hour TTL and set status to pending
  const now = new Date();
  booking.broadcastExpiresAt = new Date(now.getTime() + 60 * 60 * 1000);
  booking.status = 'pending';
  booking.declinedByCaregivers = [];
  await booking.save();

  // Real-time broadcast: Emit Socket.IO event and dispatch alerts to active verified caregivers within 30 km radius
  try {
    const io = getIO();
    let populated = null;
    if (io) {
      populated = await Booking.findById(booking._id)
        .populate('customer', 'fullName email phone avatar')
        .populate('service', 'name slug category baseHourlyRate')
        .lean();
      io.to(`booking:${booking._id}`).emit('booking:rebroadcast', {
        bookingId: booking._id.toString(),
        broadcastExpiresAt: booking.broadcastExpiresAt,
      });
      io.to('role:admin').emit('booking:broadcast', populated || booking);
    }

    const verifiedFilter = { verificationStatus: 'verified' };
    if (booking.preferredGender && booking.preferredGender !== 'Any') {
      verifiedFilter.gender = booking.preferredGender;
    }

    const verifiedCaregivers = await CaregiverProfile.find(verifiedFilter)
      .select('user city area district coordinates maxDistanceKm address')
      .lean();

    for (const cg of verifiedCaregivers) {
      if (!cg.user) continue;

      const allowedRadius = Math.min(DEFAULT_BROADCAST_RADIUS_KM, cg.maxDistanceKm || DEFAULT_BROADCAST_RADIUS_KM);
      const geoCheck = isWithinRadius(booking.location, cg, allowedRadius);
      if (!geoCheck.isWithin) {
        continue;
      }

      if (io) {
        const payloadForCaregiver = {
          ...(populated || booking.toObject?.() || booking),
          distanceKm: geoCheck.distanceKm !== null ? geoCheck.distanceKm : 5.0,
        };
        io.to(`user:${cg.user}`).emit('booking:broadcast', payloadForCaregiver);
      }

      const distanceText = geoCheck.distanceKm !== null ? ` (${geoCheck.distanceKm} km away)` : '';
      const urgentRebroadcast = Boolean(booking.isUrgent);

      safeDispatchNotification({
        recipient: cg.user,
        type: 'booking_created',
        title: urgentRebroadcast ? 'Urgent Booking Re-Broadcasted' : 'Booking Request Re-Broadcasted',
        message: `${urgentRebroadcast ? 'Urgent booking request' : 'Booking request'} for ${booking.serviceName} in ${booking.location?.city || 'your area'}${distanceText} is actively seeking a caretaker.`,
        metadata: {
          bookingId: booking._id,
          serviceName: booking.serviceName,
          city: booking.location?.city,
          distanceKm: geoCheck.distanceKm,
          isUrgent: urgentRebroadcast,
        },
        idempotencyKey: `rebroadcast:${booking._id}:${now.getTime().toString().slice(0, 8)}:${cg.user}`,
      });
    }
  } catch (err) {
    console.error('Rebroadcast notification error:', err.message);
  }

  return booking.populate([
    { path: 'customer', select: 'fullName email phone avatar' },
    { path: 'service', select: 'name slug category baseHourlyRate' },
  ]);
};
