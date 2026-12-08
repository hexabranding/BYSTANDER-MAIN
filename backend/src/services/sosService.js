import mongoose from 'mongoose';
import { SosIncident, Booking, CustomerProfile, CaregiverProfile, User } from '../models/index.js';
import { generateIncidentNumber } from '../models/SosIncident.js';
import { safeDispatchNotification } from './notificationService.js';
import { getIO } from '../socket.js';

const SOS_POPULATE_FIELDS = [
  { path: 'raisedBy', select: 'fullName email phone role' },
  { path: 'customer', select: 'fullName email phone' },
  { path: 'caregiverUser', select: 'fullName email phone' },
  { path: 'assignedTo', select: 'fullName email' },
  { path: 'resolution.resolvedBy', select: 'fullName email' },
  {
    path: 'booking',
    select: 'serviceName status bookingType days startDateTime endDateTime location patientDetails',
  },
  { path: 'timeline.by', select: 'fullName role' },
];

const emitSosEvent = (incident, action = 'updated', extra = {}) => {
  try {
    const io = getIO();
    if (!io || !incident) return;

    const latestEntry =
      Array.isArray(incident.timeline) && incident.timeline.length > 0
        ? incident.timeline[incident.timeline.length - 1]
        : null;

    const payload = {
      action,
      incidentId: String(incident._id || ''),
      incidentNumber: incident.incidentNumber,
      status: incident.status,
      priority: incident.priority,
      bookingId: String(incident.booking?._id || incident.booking || ''),
      latestAction: latestEntry?.action || null,
      latestNotes: latestEntry?.notes || null,
      latestByRole: latestEntry?.byRole || null,
      resolutionNotes: incident.resolution?.resolutionNotes || null,
      updatedAt: new Date().toISOString(),
      ...extra,
    };

    const customerId = incident.customer?._id?.toString() || incident.customer?.toString();
    const caregiverUserId = incident.caregiverUser?._id?.toString() || incident.caregiverUser?.toString();

    io.to('role:admin').emit('sos:updated', payload);
    if (customerId) io.to(`user:${customerId}`).emit('sos:updated', payload);
    if (caregiverUserId) io.to(`user:${caregiverUserId}`).emit('sos:updated', payload);
  } catch {
    // Non-blocking socket notification
  }
};

const notifySosParticipants = async (incident, { type, title, message, idempotencyPrefix }) => {
  if (!incident) return;
  const recipients = [
    incident.customer?._id?.toString() || incident.customer?.toString(),
    incident.caregiverUser?._id?.toString() || incident.caregiverUser?.toString(),
  ].filter(Boolean);

  const uniqueRecipients = [...new Set(recipients)];
  await Promise.all(
    uniqueRecipients.map((recipientId) =>
      safeDispatchNotification({
        recipient: recipientId,
        type,
        title,
        message,
        metadata: {
          bookingId: incident.booking?._id || incident.booking || null,
          sosIncidentId: incident._id,
          incidentNumber: incident.incidentNumber || null,
          status: incident.status,
        },
        idempotencyKey: idempotencyPrefix ? `${idempotencyPrefix}:${recipientId}` : null,
      }),
    ),
  );
};

/**
 * Raise a high-priority SOS emergency incident (either booking-linked or general 'Other').
 */
export const raiseSos = async (user, sosData) => {
  const { bookingId, summary, priority, location } = sosData;

  let booking = null;
  let customerId = null;
  let caregiverId = null;
  let caregiverUserId = null;
  let notifyRecipient = null;
  let registeredContact = null;

  if (bookingId !== null && bookingId !== undefined && String(bookingId).toLowerCase() !== 'other') {
    if (!mongoose.Types.ObjectId.isValid(bookingId)) {
      const err = new Error('Invalid booking identifier');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    // 1. Fetch booking to verify existence and participant links
    booking = await Booking.findById(bookingId);
    if (!booking) {
      const err = new Error('Booking not found');
      err.statusCode = 404;
      err.name = 'NotFoundError';
      throw err;
    }

    // 2. Lifecycle precondition: Cannot raise an SOS for cancelled or rejected bookings
    if (booking.status === 'cancelled' || booking.status === 'rejected') {
      const err = new Error(
        `Cannot raise an SOS for a booking with status '${booking.status}'. SOS can only be raised for confirmed, in-progress, or active care engagements.`,
      );
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }

    // 3. Object-level participant authorization check (supports unassigned broadcast bookings too)
    const isCustomer = booking.customer?.toString() === user._id.toString();
    const isCaregiver = Boolean(booking.caregiverUser) && booking.caregiverUser.toString() === user._id.toString();
    const isAdmin = user.role === 'admin';

    if (!isCustomer && !isCaregiver && !isAdmin) {
      const err = new Error('You are not authorized to raise an SOS for this booking');
      err.statusCode = 403;
      err.name = 'ForbiddenError';
      throw err;
    }

    customerId = booking.customer;
    caregiverId = booking.caregiver || null;
    caregiverUserId = booking.caregiverUser || null;
    notifyRecipient = isCustomer ? booking.caregiverUser : booking.customer;

    // 4. Retrieve emergency contact from CustomerProfile if available
    const customerProfile = await CustomerProfile.findOne({ user: booking.customer });
    registeredContact = customerProfile?.emergencyContact;
  } else {
    // General ('Other') SOS alert not tied to a specific booking
    if (!['customer', 'caregiver', 'admin'].includes(user.role)) {
      const err = new Error('You are not authorized to raise an SOS alert');
      err.statusCode = 403;
      err.name = 'ForbiddenError';
      throw err;
    }

    if (user.role === 'customer') {
      customerId = user._id;
      const customerProfile = await CustomerProfile.findOne({ user: user._id }).catch(() => null);
      registeredContact = customerProfile?.emergencyContact;
    } else if (user.role === 'caregiver') {
      caregiverUserId = user._id;
      const canQueryCg =
        !(process.env.NODE_ENV === 'test' && mongoose.connection.readyState === 0 && CaregiverProfile.findOne === mongoose.Model.findOne);
      const cgProfile = canQueryCg
        ? await CaregiverProfile.findOne({ user: user._id }).catch(() => null)
        : null;
      caregiverId = cgProfile?._id || null;
      registeredContact = cgProfile?.emergencyContact || null;
    }
  }

  const contactLabel = user.role === 'caregiver' ? 'caretaker profile' : 'customer profile';
  const emergencyNotification = {
    status: 'not_configured',
    attempted: false,
    attemptedAt: null,
    contactName: registeredContact?.name || null,
    contactRelation: registeredContact?.relation || null,
    contactPhone: registeredContact?.phone || null,
    notes: registeredContact?.phone
      ? 'Emergency contact identified. Automated SMS/Telephony emergency dispatch provider is not configured in this environment.'
      : `No emergency contact registered in ${contactLabel}. Automated dispatch is not configured.`,
  };

  // 5. Build initial timeline event
  const initialTimeline = [
    {
      at: new Date(),
      action: 'SOS Incident Raised',
      by: user._id,
      byRole: user.role,
      notes: summary,
    },
  ];

  // 6. Safe incident creation with retry for duplicate incident numbers
  let incident = null;
  let attempts = 0;
  const maxRetries = 3;

  while (!incident && attempts < maxRetries) {
    attempts += 1;
    try {
      const incidentNumber = generateIncidentNumber();
      incident = await SosIncident.create({
        incidentNumber,
        booking: booking ? booking._id : null,
        raisedBy: user._id,
        raisedByRole: user.role,
        customer: customerId,
        caregiver: caregiverId,
        caregiverUser: caregiverUserId,
        priority: priority || 'Critical',
        status: 'Open',
        location: location || { isAvailable: false },
        summary,
        emergencyContactNotification: emergencyNotification,
        timeline: initialTimeline,
      });
    } catch (createErr) {
      if (createErr.code === 11000 && createErr.keyPattern?.incidentNumber && attempts < maxRetries) {
        // Duplicate key race on incidentNumber, retry with new random suffix
        continue;
      }
      throw createErr;
    }
  }

  // 7. Fail-safe notification to counterpart participant (if assigned) & Operations Desk admins
  if (booking && notifyRecipient) {
    await safeDispatchNotification({
      recipient: notifyRecipient,
      type: 'sos_raised',
      title: '🚨 Emergency SOS Incident Raised',
      message: `Emergency SOS (${incident.incidentNumber}) was raised for booking #${booking._id.toString().slice(-6)}: ${summary.slice(0, 100)}`,
      metadata: {
        bookingId: booking._id,
        sosIncidentId: incident._id,
        incidentNumber: incident.incidentNumber,
        priority: incident.priority,
      },
      idempotencyKey: `sos:${incident._id}:${notifyRecipient}`,
    });
  }

  // Notify active admin operations desk users (guarded against disconnected unit tests)
  const canQueryAdmins =
    !(process.env.NODE_ENV === 'test' && mongoose.connection.readyState === 0 && User.find === mongoose.Model.find);
  if (canQueryAdmins) {
    try {
      const admins = await User.find({ role: 'admin', status: 'active' }).select('_id');
      const actorLabel = user.role === 'caregiver' ? 'Caretaker' : 'Customer';
      const contextLabel = booking
        ? `for booking #${booking._id.toString().slice(-6)}`
        : '(General / Other SOS)';
      await Promise.all(
        (admins || [])
          .filter((adm) => adm?._id && adm._id.toString() !== user._id.toString())
          .map((adm) =>
            safeDispatchNotification({
              recipient: adm._id,
              type: 'sos_raised',
              title: `🚨 SOS Alert (${incident.incidentNumber})`,
              message: `${actorLabel} raised an SOS ${contextLabel}: ${summary.slice(0, 100)}`,
              metadata: {
                bookingId: booking ? booking._id : null,
                sosIncidentId: incident._id,
                incidentNumber: incident.incidentNumber,
                priority: incident.priority,
              },
              idempotencyKey: `sos:${incident._id}:admin:${adm._id}`,
            }),
          ),
      );
    } catch {
      // Non-blocking admin notification lookup
    }
  }

  emitSosEvent(incident, 'raised');

  return incident.populate(SOS_POPULATE_FIELDS);
};

/**
 * Retrieve a list of SOS incidents scoped to the caller's authorized visibility.
 */
export const getSosIncidents = async (user, query = {}) => {
  const filter = {};

  // Object-level scoping: Customers and Caregivers only see incidents for their bookings
  if (user.role === 'customer') {
    filter.customer = user._id;
  } else if (user.role === 'caregiver') {
    filter.caregiverUser = user._id;
  } else if (user.role === 'admin') {
    // Admin operational queue filters
    if (query.status) {
      filter.status = query.status;
    }
    if (query.priority) {
      filter.priority = query.priority;
    }
    if (query.bookingId && mongoose.Types.ObjectId.isValid(query.bookingId)) {
      filter.booking = query.bookingId;
    }
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  const [incidents, total] = await Promise.all([
    SosIncident.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('customer', 'fullName email phone')
      .populate('caregiverUser', 'fullName email phone')
      .populate('assignedTo', 'fullName email')
      .populate('booking', 'serviceName status bookingType days startDateTime endDateTime location patientDetails'),
    SosIncident.countDocuments(filter),
  ]);

  if (Array.isArray(incidents) && incidents.length > 0 && mongoose.connection.readyState === 1) {
    await SosIncident.populate(incidents, [
      { path: 'raisedBy', select: 'fullName email phone role' },
      { path: 'timeline.by', select: 'fullName role' },
      { path: 'resolution.resolvedBy', select: 'fullName email' },
    ]);
  }

  return {
    incidents,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit) || 1,
    },
  };
};

/**
 * Retrieve incident details and full audit timeline by identifier.
 */
export const getSosById = async (user, incidentId) => {
  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    const err = new Error('Invalid incident identifier');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const incident = await SosIncident.findById(incidentId)
    .populate('customer', 'fullName email phone')
    .populate('caregiverUser', 'fullName email phone')
    .populate('assignedTo', 'fullName email')
    .populate('booking', 'serviceName status bookingType days startDateTime endDateTime location patientDetails')
    .populate('timeline.by', 'fullName role');

  if (incident && typeof incident.populate === 'function' && mongoose.connection.readyState === 1) {
    await incident.populate([
      { path: 'raisedBy', select: 'fullName email phone role' },
      { path: 'resolution.resolvedBy', select: 'fullName email' },
    ]);
  }

  if (!incident) {
    const err = new Error('SOS incident not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  // Object-level authorization check
  const isCustomer = Boolean(incident.customer?._id) && incident.customer._id.toString() === user._id.toString();
  const isCaregiver = Boolean(incident.caregiverUser?._id) && incident.caregiverUser._id.toString() === user._id.toString();
  const isReporter = Boolean(incident.raisedBy) && (incident.raisedBy._id?.toString() || incident.raisedBy.toString()) === user._id.toString();
  const isAdmin = user.role === 'admin';

  if (!isCustomer && !isCaregiver && !isReporter && !isAdmin) {
    const err = new Error('You are not authorized to view this SOS incident');
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  return incident;
};

/**
 * Admin assigns an incident to an operations desk agent and transitions status.
 */
export const assignSos = async (user, incidentId, assignData) => {
  if (user.role !== 'admin') {
    const err = new Error('Only administrators can assign SOS incidents');
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    const err = new Error('Invalid incident identifier');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const incident = await SosIncident.findById(incidentId);
  if (!incident) {
    const err = new Error('SOS incident not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  if (incident.status === 'Resolved' || incident.status === 'False Alarm') {
    const err = new Error(`Cannot reassign an incident that is already closed with status '${incident.status}'`);
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const assignedUser = await User.findById(assignData.assignedTo);
  if (!assignedUser) {
    const err = new Error('Assigned user not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  incident.assignedTo = assignedUser._id;
  incident.assignedAt = new Date();

  // Automatically transition Open incidents to Under Investigation
  if (incident.status === 'Open') {
    incident.status = 'Under Investigation';
  }

  // Append-only timeline entry
  incident.timeline.push({
    at: new Date(),
    action: 'Assigned to Operations Desk',
    by: user._id,
    byRole: 'admin',
    notes: assignData.notes || `Assigned to ${assignedUser.fullName}`,
  });

  await incident.save();

  await notifySosParticipants(incident, {
    type: 'sos_assigned',
    title: `🛡️ SOS Under Investigation (${incident.incidentNumber || 'Active'})`,
    message: assignData.notes || `Operations desk (${assignedUser.fullName || 'Admin'}) is actively reviewing your SOS alert.`,
    idempotencyPrefix: `sos:assign:${incident._id}:${incident.assignedAt.getTime()}`,
  });

  emitSosEvent(incident, 'assigned', { assignedToName: assignedUser.fullName || 'Operations Desk' });

  return incident.populate(SOS_POPULATE_FIELDS);
};

/**
 * Append an operational note to the incident's audit timeline.
 */
export const addTimelineNote = async (user, incidentId, timelineData) => {
  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    const err = new Error('Invalid incident identifier');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const incident = await SosIncident.findById(incidentId);
  if (!incident) {
    const err = new Error('SOS incident not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  // Participant authorization
  const isCustomer = Boolean(incident.customer) && (incident.customer._id?.toString() || incident.customer.toString()) === user._id.toString();
  const isCaregiver = Boolean(incident.caregiverUser) && (incident.caregiverUser._id?.toString() || incident.caregiverUser.toString()) === user._id.toString();
  const isReporter = Boolean(incident.raisedBy) && (incident.raisedBy._id?.toString() || incident.raisedBy.toString()) === user._id.toString();
  const isAdmin = user.role === 'admin';

  if (!isCustomer && !isCaregiver && !isReporter && !isAdmin) {
    const err = new Error('You are not authorized to update this SOS incident');
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  if ((incident.status === 'Resolved' || incident.status === 'False Alarm') && !isAdmin) {
    const err = new Error('Cannot add notes to a closed SOS incident');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  incident.timeline.push({
    at: new Date(),
    action: timelineData.action || 'Operational Note Added',
    by: user._id,
    byRole: user.role,
    notes: timelineData.notes,
  });

  await incident.save();

  if (isAdmin) {
    await notifySosParticipants(incident, {
      type: 'sos_assigned',
      title: `🚨 Operations Desk SOS Update (${incident.incidentNumber || 'Emergency'})`,
      message: `${timelineData.action || 'Operations Desk Update'}: ${timelineData.notes}`,
      idempotencyPrefix: `sos:timeline:${incident._id}:${incident.timeline.length}:${Date.now()}`,
    });
  }

  emitSosEvent(incident, 'timeline');

  if (typeof incident.populate === 'function') {
    return incident.populate(SOS_POPULATE_FIELDS);
  }
  return incident;
};

/**
 * Admin resolves the incident or marks it as a false alarm.
 */
export const resolveSos = async (user, incidentId, resolveData) => {
  if (user.role !== 'admin') {
    const err = new Error('Only administrators can resolve SOS incidents');
    err.statusCode = 403;
    err.name = 'ForbiddenError';
    throw err;
  }

  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    const err = new Error('Invalid incident identifier');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const incident = await SosIncident.findById(incidentId);
  if (!incident) {
    const err = new Error('SOS incident not found');
    err.statusCode = 404;
    err.name = 'NotFoundError';
    throw err;
  }

  if (incident.status === 'Resolved' || incident.status === 'False Alarm') {
    const err = new Error(`Incident is already closed with status '${incident.status}'`);
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  incident.status = resolveData.status;
  incident.resolution = {
    resolvedAt: new Date(),
    resolvedBy: user._id,
    resolutionNotes: resolveData.resolutionNotes,
    rootCause: resolveData.rootCause || null,
  };

  // Append-only timeline entry
  incident.timeline.push({
    at: new Date(),
    action: `Incident Closed as ${resolveData.status}`,
    by: user._id,
    byRole: 'admin',
    notes: resolveData.resolutionNotes,
  });

  await incident.save();

  await notifySosParticipants(incident, {
    type: 'sos_resolved',
    title:
      incident.status === 'False Alarm'
        ? `SOS Closed as False Alarm (${incident.incidentNumber || 'Closed'})`
        : `✅ SOS Incident Resolved (${incident.incidentNumber || 'Resolved'})`,
    message: `Operations Desk Resolution: ${resolveData.resolutionNotes}`,
    idempotencyPrefix: `sos:resolve:${incident._id}:${incident.resolution.resolvedAt.getTime()}`,
  });

  emitSosEvent(incident, 'resolved');

  return incident.populate([
    ...SOS_POPULATE_FIELDS,
    { path: 'resolution.resolvedBy', select: 'fullName email' },
  ]);
};
