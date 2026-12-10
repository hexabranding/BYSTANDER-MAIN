import mongoose from 'mongoose';
import { Booking } from '../models/index.js';
import {
  createRazorpayOrder,
  verifyRazorpaySignature,
  fetchRazorpayPayment,
  getPublicRazorpayKey,
} from '../utils/paymentGateway.js';
import { recordBookingTransaction } from '../services/adminFinanceService.js';
import { safeDispatchNotification } from '../services/notificationService.js';

const makeError = (message, statusCode = 400, name = 'ValidationError') => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.name = name;
  return err;
};

/**
 * GET /api/payments/key
 * Returns public Razorpay key ID for client-side checkout modal
 */
export const getPublicKey = (req, res, next) => {
  const keyId = getPublicRazorpayKey();
  if (!keyId) {
    return next(makeError('Razorpay payment gateway key is not configured', 503, 'ConfigurationError'));
  }
  return res.status(200).json({
    success: true,
    keyId,
  });
};

/**
 * POST /api/payments/create-order
 * Initiates Razorpay order for a booking engagement
 */
export const createOrder = async (req, res, next) => {
  try {
    const { bookingId } = req.body;

    if (!bookingId || !mongoose.Types.ObjectId.isValid(bookingId)) {
      throw makeError('A valid booking identifier is required', 400, 'ValidationError');
    }

    const booking = await Booking.findById(bookingId).populate('service', 'name baseHourlyRate');
    if (!booking) {
      throw makeError('Booking engagement not found', 404, 'NotFoundError');
    }

    // Authorization: only the booking's customer or Admin can create a payment order
    const isCustomer = String(booking.customer) === String(req.user._id);
    const isAdmin = req.user.role === 'admin';
    if (!isCustomer && !isAdmin) {
      throw makeError('You are not authorized to initiate payment for this booking', 403, 'ForbiddenError');
    }

    if (booking.status === 'cancelled' || booking.status === 'rejected') {
      throw makeError(`Cannot initiate payment for a ${booking.status} booking`, 400, 'ValidationError');
    }

    if (!['in_progress', 'completed'].includes(booking.status)) {
      throw makeError(
        'Payment is only available at the Payment settlement step after the service has started',
        400,
        'ValidationError'
      );
    }

    if (['escrow_held', 'released', 'settled'].includes(booking.paymentStatus)) {
      return res.status(200).json({
        success: true,
        alreadyPaid: true,
        message: 'Payment for this booking is already secured or settled',
        booking,
      });
    }

    const receipt = `BK-${String(booking._id).slice(-8).toUpperCase()}`;
    const order = await createRazorpayOrder({
      amount: booking.totalAmount,
      currency: booking.currency || 'INR',
      receipt,
      notes: {
        bookingId: String(booking._id),
        customerId: String(booking.customer),
        serviceName: booking.serviceName,
      },
    });

    booking.gatewayOrderId = order.id;
    booking.paymentStatus = 'pending';
    await booking.save();

    return res.status(200).json({
      success: true,
      order,
      booking: {
        id: booking._id,
        ref: receipt,
        totalAmount: booking.totalAmount,
        currency: booking.currency || 'INR',
        serviceName: booking.serviceName,
      },
      customer: {
        name: req.user.fullName || req.user.name || 'Customer',
        email: req.user.email,
        phone: req.user.phone || '',
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/payments/verify
 * Cryptographically verifies Razorpay payment signature, order ID, ownership, and amount,
 * then locks funds in escrow (or marks released if shift already completed).
 */
export const verifyPayment = async (req, res, next) => {
  try {
    const { bookingId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    if (!bookingId || !mongoose.Types.ObjectId.isValid(bookingId)) {
      throw makeError('A valid booking identifier is required', 400, 'ValidationError');
    }

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      throw makeError('Missing Razorpay payment verification parameters', 400, 'ValidationError');
    }

    const booking = await Booking.findById(bookingId);
    if (!booking) {
      throw makeError('Booking engagement not found', 404, 'NotFoundError');
    }

    // Authorization: only the booking's customer or Admin can verify payment for it
    const isCustomer = String(booking.customer) === String(req.user._id);
    const isAdmin = req.user.role === 'admin';
    if (!isCustomer && !isAdmin) {
      throw makeError('You are not authorized to verify payment for this booking', 403, 'ForbiddenError');
    }

    if (booking.status === 'cancelled' || booking.status === 'rejected') {
      throw makeError(`Cannot verify payment for a ${booking.status} booking`, 400, 'ValidationError');
    }

    if (['escrow_held', 'released', 'settled'].includes(booking.paymentStatus)) {
      if (booking.gatewayPaymentId === razorpay_payment_id) {
        return res.status(200).json({
          success: true,
          alreadyVerified: true,
          message: 'Payment already verified for this booking',
          booking,
        });
      }
      throw makeError('Payment has already been completed for this booking', 409, 'ConflictError');
    }

    // Bind verification strictly to the Razorpay order created for this booking
    if (!booking.gatewayOrderId || booking.gatewayOrderId !== razorpay_order_id) {
      throw makeError(
        'Order identifier does not match the initiated payment order for this booking',
        400,
        'PaymentVerificationError',
      );
    }

    const isValidSignature = verifyRazorpaySignature({
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
    });

    if (!isValidSignature) {
      throw makeError('Invalid Razorpay cryptographic payment signature', 400, 'PaymentVerificationError');
    }

    // Authoritative check against Razorpay API when a real client is configured
    const expectedPaise = Math.round(Number(booking.totalAmount) * 100);
    const expectedCurrency = (booking.currency || 'INR').toUpperCase();
    const rzpPayment = await fetchRazorpayPayment(razorpay_payment_id);

    if (rzpPayment) {
      if (rzpPayment.order_id !== booking.gatewayOrderId) {
        throw makeError('Payment record does not belong to this booking order', 400, 'PaymentVerificationError');
      }
      if (Number(rzpPayment.amount) !== expectedPaise) {
        throw makeError('Paid amount does not match the booking total', 400, 'PaymentVerificationError');
      }
      if ((rzpPayment.currency || 'INR').toUpperCase() !== expectedCurrency) {
        throw makeError('Payment currency does not match booking currency', 400, 'PaymentVerificationError');
      }
      if (!['authorized', 'captured'].includes(rzpPayment.status)) {
        throw makeError(
          `Payment is not in a payable state (status: ${rzpPayment.status || 'unknown'})`,
          400,
          'PaymentVerificationError',
        );
      }
    }

    // Update booking payment tracking
    const isServiceCompleted = booking.status === 'completed';
    const targetStatus = isServiceCompleted ? 'released' : 'escrow_held';
    booking.paymentStatus = targetStatus;
    booking.gatewayOrderId = razorpay_order_id;
    booking.gatewayPaymentId = razorpay_payment_id;
    booking.paidAt = new Date();
    await booking.save();

    // Record or update financial ledger transaction with Razorpay metadata
    const tx = await recordBookingTransaction(booking, targetStatus);
    if (tx) {
      tx.gateway = 'razorpay';
      tx.gatewayOrderId = razorpay_order_id;
      tx.gatewayPaymentId = razorpay_payment_id;
      tx.gatewaySignature = razorpay_signature;
      tx.paymentMethod = rzpPayment?.method
        ? `Razorpay (${String(rzpPayment.method).toUpperCase()})`
        : 'Razorpay (UPI / Card)';
      tx.isSimulated = false;
      await tx.save();
    }

    // Dispatch safe in-app notification to customer
    safeDispatchNotification({
      recipient: booking.customer,
      type: 'payment_received',
      title: isServiceCompleted ? '💳 Payment Settled Successfully' : '💳 Payment Secured in Escrow',
      message: isServiceCompleted
        ? `Your payment of ₹${booking.totalAmount} for completed shift #${String(booking._id).slice(-6)} has been settled.`
        : `Your payment of ₹${booking.totalAmount} is securely held in escrow for booking #${String(booking._id).slice(-6)}.`,
      metadata: { bookingId: booking._id, paymentId: razorpay_payment_id },
      idempotencyKey: `pay:settle:${booking._id}:${razorpay_payment_id}`,
    });

    // Notify caretaker if service is completed that their payout balance is credited
    if (isServiceCompleted && (booking.caregiverUser || booking.caregiver)) {
      const caregiverUserId = booking.caregiverUser?._id || booking.caregiverUser || booking.caregiver;
      safeDispatchNotification({
        recipient: caregiverUserId,
        type: 'payment_received',
        title: '💰 Shift Payment Settled',
        message: `Customer settled payment for shift #${String(booking._id).slice(-6)}. ₹${tx?.breakdown?.caregiverPayout || (booking.totalAmount - 49)} is credited to your payout balance.`,
        metadata: { bookingId: booking._id, paymentId: razorpay_payment_id },
        idempotencyKey: `pay:cg:settled:${booking._id}:${razorpay_payment_id}`,
      });
    }

    return res.status(200).json({
      success: true,
      message: isServiceCompleted ? 'Payment settled and caretaker credited' : 'Payment verified and secured in escrow',
      booking,
      transaction: tx,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/payments/release-escrow
 * Releases held escrow funds only after verified payment and confirmed shift completion
 */
export const releaseEscrow = async (req, res, next) => {
  try {
    const { bookingId } = req.body;

    if (!bookingId || !mongoose.Types.ObjectId.isValid(bookingId)) {
      throw makeError('A valid booking identifier is required', 400, 'ValidationError');
    }

    const booking = await Booking.findById(bookingId);
    if (!booking) {
      throw makeError('Booking engagement not found', 404, 'NotFoundError');
    }

    // Only Customer or Admin can release escrow
    const isCustomer = String(booking.customer) === String(req.user._id);
    const isAdmin = req.user.role === 'admin';
    if (!isCustomer && !isAdmin) {
      throw makeError('You are not authorized to release escrow for this booking', 403, 'ForbiddenError');
    }

    if (booking.paymentStatus === 'released' || booking.paymentStatus === 'settled') {
      return res.status(200).json({
        success: true,
        alreadyReleased: true,
        message: 'Escrow payment has already been released',
        booking,
      });
    }

    if (
      booking.paymentStatus !== 'escrow_held' ||
      !booking.gatewayPaymentId ||
      !booking.paidAt
    ) {
      throw makeError(
        'Cannot release escrow: no verified payment is currently held in escrow for this booking',
        400,
        'ValidationError',
      );
    }

    if (booking.status !== 'completed') {
      throw makeError(
        'Cannot release escrow before the care shift has been completed',
        400,
        'ValidationError',
      );
    }

    booking.paymentStatus = 'released';
    await booking.save();

    const tx = await recordBookingTransaction(booking, 'released');

    return res.status(200).json({
      success: true,
      message: 'Escrow payment released to caretaker balance',
      booking,
      transaction: tx,
    });
  } catch (error) {
    next(error);
  }
};
