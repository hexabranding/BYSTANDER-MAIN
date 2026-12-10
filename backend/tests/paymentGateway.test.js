import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import mongoose from 'mongoose';
import {
  createRazorpayOrder,
  verifyRazorpaySignature,
  initiateRazorpayRefund,
  getPublicRazorpayKey,
  getRazorpayClient,
} from '../src/utils/paymentGateway.js';
import { createOrder, verifyPayment, releaseEscrow } from '../src/controllers/paymentController.js';
import { Booking } from '../src/models/index.js';

describe('Step 15 — Razorpay Test Payment Gateway Integration', () => {
  it('1. Retrieves public Razorpay test key ID', () => {
    const keyId = getPublicRazorpayKey();
    assert.ok(typeof keyId === 'string' && keyId.length > 0);
  });

  it('2. Creates a Razorpay test order with correct paise calculation (1 INR = 100 paise)', async () => {
    const amountInRupees = 499;
    const order = await createRazorpayOrder({
      amount: amountInRupees,
      currency: 'INR',
      receipt: 'BK-TEST-1234',
      notes: { testNote: 'Bedside Care' },
    });

    assert.ok(order.id.startsWith('order_'));
    assert.equal(order.amount, 49900); // 499 * 100 paise
    assert.equal(order.currency, 'INR');
    assert.equal(order.receipt, 'BK-TEST-1234');
    assert.equal(order.status, 'created');
  });

  it('3. Cryptographically verifies genuine HMAC SHA-256 signature', () => {
    const orderId = 'order_test_abc123';
    const paymentId = 'pay_test_xyz789';
    const keySecret = process.env.RAZORPAY_KEY_SECRET || 'bystander_test_secret_sandbox_key_2026';

    const validSignature = crypto
      .createHmac('sha256', keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const result = verifyRazorpaySignature({
      orderId,
      paymentId,
      signature: validSignature,
    });

    assert.equal(result, true, 'Genuine HMAC SHA-256 signature must be verified as authentic');
  });

  it('4. Rejects tampered or invalid Razorpay signatures', () => {
    const orderId = 'order_test_abc123';
    const paymentId = 'pay_test_xyz789';
    const tamperedSignature = 'deadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567';

    const result = verifyRazorpaySignature({
      orderId,
      paymentId,
      signature: tamperedSignature,
    });

    assert.equal(result, false, 'Tampered signature must be rejected');
  });

  it('5. Rejects signature verification when parameters are missing or empty', () => {
    assert.equal(verifyRazorpaySignature({ orderId: '', paymentId: 'pay_123', signature: 'sig' }), false);
    assert.equal(verifyRazorpaySignature({ orderId: 'ord_123', paymentId: '', signature: 'sig' }), false);
    assert.equal(verifyRazorpaySignature({ orderId: null, paymentId: null, signature: null }), false);
  });

  it('6. Initiates simulated test refund with accurate paise amount', async () => {
    const refund = await initiateRazorpayRefund({
      paymentId: 'pay_test_refund123',
      amount: 1200,
      notes: { reason: 'Booking cancelled by customer' },
    });

    assert.ok(refund.id.startsWith('rfnd_'));
    assert.equal(refund.amount, 120000); // 1200 * 100 paise
    assert.equal(refund.status, 'processed');
  });

  it('7. Rejects static test_mock_signature bypass', () => {
    const result = verifyRazorpaySignature({
      orderId: 'order_test_abc123',
      paymentId: 'pay_test_xyz789',
      signature: 'test_mock_signature',
    });
    assert.equal(result, false);
  });

  it('8. Supports live rzp_live_ keys in getRazorpayClient and fails closed in production when unset', async () => {
    const prevKey = process.env.RAZORPAY_KEY_ID;
    const prevSecret = process.env.RAZORPAY_KEY_SECRET;
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.RAZORPAY_KEY_ID = 'rzp_live_validtestkey123';
      process.env.RAZORPAY_KEY_SECRET = 'live_secret_xyz_123456';
      assert.ok(getRazorpayClient() !== null, 'rzp_live_ key must initialize Razorpay client');

      process.env.NODE_ENV = 'production';
      delete process.env.RAZORPAY_KEY_ID;
      delete process.env.RAZORPAY_KEY_SECRET;

      assert.equal(
        verifyRazorpaySignature({ orderId: 'order_1', paymentId: 'pay_1', signature: 'sig' }),
        false,
      );
      await assert.rejects(
        () => createRazorpayOrder({ amount: 500, receipt: 'BK-PROD-1' }),
        (err) => err.statusCode === 503,
      );
      await assert.rejects(
        () => initiateRazorpayRefund({ paymentId: 'pay_1', amount: 500 }),
        (err) => err.statusCode === 503,
      );
    } finally {
      if (prevKey === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = prevKey;
      if (prevSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = prevSecret;
      process.env.NODE_ENV = prevEnv;
    }
  });
});

describe('Payment & Escrow Controller Hardening (B-01 & B-02)', () => {
  const runController = async (handler, req) => {
    let statusCode = 200;
    let payload = null;
    let caught = null;
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        payload = body;
        return this;
      },
    };
    await handler(req, res, (err) => {
      caught = err;
    });
    return { statusCode, payload, err: caught };
  };

  it('verifyPayment rejects non-owners and mismatched gatewayOrderId', async () => {
    const origFindById = Booking.findById;
    const ownerId = new mongoose.Types.ObjectId();
    const attackerId = new mongoose.Types.ObjectId();
    const bookingId = new mongoose.Types.ObjectId();
    const keySecret = process.env.RAZORPAY_KEY_SECRET || 'bystander_test_secret_sandbox_key_2026';

    const mockBooking = {
      _id: bookingId,
      customer: ownerId,
      status: 'confirmed',
      paymentStatus: 'pending',
      totalAmount: 500,
      currency: 'INR',
      gatewayOrderId: 'order_real_123',
      gatewayPaymentId: null,
      save: async () => mockBooking,
    };
    Booking.findById = async () => mockBooking;

    try {
      // 1. Non-owner rejected with 403
      const sig = crypto
        .createHmac('sha256', keySecret)
        .update('order_real_123|pay_test_1')
        .digest('hex');

      const r1 = await runController(verifyPayment, {
        user: { _id: attackerId, role: 'customer' },
        body: {
          bookingId: bookingId.toString(),
          razorpay_order_id: 'order_real_123',
          razorpay_payment_id: 'pay_test_1',
          razorpay_signature: sig,
        },
      });
      assert.equal(r1.err?.statusCode, 403);

      // 2. Mismatched order ID rejected with 400
      const wrongOrderSig = crypto
        .createHmac('sha256', keySecret)
        .update('order_other_999|pay_test_1')
        .digest('hex');

      const r2 = await runController(verifyPayment, {
        user: { _id: ownerId, role: 'customer' },
        body: {
          bookingId: bookingId.toString(),
          razorpay_order_id: 'order_other_999',
          razorpay_payment_id: 'pay_test_1',
          razorpay_signature: wrongOrderSig,
        },
      });
      assert.equal(r2.err?.statusCode, 400);
      assert.match(r2.err?.message || '', /does not match/i);
    } finally {
      Booking.findById = origFindById;
    }
  });

  it('releaseEscrow blocks unpaid or uncompleted bookings and allows valid completed escrow', async () => {
    const origFindById = Booking.findById;
    const ownerId = new mongoose.Types.ObjectId();
    const bookingId = new mongoose.Types.ObjectId();

    const makeBooking = (overrides = {}) => ({
      _id: bookingId,
      customer: ownerId,
      status: 'in_progress',
      paymentStatus: 'unpaid',
      hourlyRate: 200,
      totalHours: 2,
      totalAmount: 449,
      gatewayPaymentId: null,
      paidAt: null,
      save: async function save() {
        return this;
      },
      ...overrides,
    });

    try {
      // 1. Unpaid booking cannot release escrow
      Booking.findById = async () => makeBooking({ status: 'completed', paymentStatus: 'unpaid' });
      const r1 = await runController(releaseEscrow, {
        user: { _id: ownerId, role: 'customer' },
        body: { bookingId: bookingId.toString() },
      });
      assert.equal(r1.err?.statusCode, 400);
      assert.match(r1.err?.message || '', /no verified payment/i);

      // 2. Uncompleted booking with escrow_held cannot release escrow prematurely
      Booking.findById = async () =>
        makeBooking({
          status: 'confirmed',
          paymentStatus: 'escrow_held',
          gatewayPaymentId: 'pay_valid_1',
          paidAt: new Date(),
        });
      const r2 = await runController(releaseEscrow, {
        user: { _id: ownerId, role: 'customer' },
        body: { bookingId: bookingId.toString() },
      });
      assert.equal(r2.err?.statusCode, 400);
      assert.match(r2.err?.message || '', /before the care shift has been completed/i);

      // 3. Completed booking with verified escrow_held succeeds
      Booking.findById = async () =>
        makeBooking({
          status: 'completed',
          paymentStatus: 'escrow_held',
          gatewayPaymentId: 'pay_valid_1',
          paidAt: new Date(),
        });
      const r3 = await runController(releaseEscrow, {
        user: { _id: ownerId, role: 'customer' },
        body: { bookingId: bookingId.toString() },
      });
      assert.equal(r3.err, null);
      assert.equal(r3.statusCode, 200);
      assert.equal(r3.payload?.booking?.paymentStatus, 'released');
    } finally {
      Booking.findById = origFindById;
    }
  });

  it('createOrder blocks payment before service starts (pending/confirmed)', async () => {
    const origFindById = Booking.findById;
    const ownerId = new mongoose.Types.ObjectId();
    const bookingId = new mongoose.Types.ObjectId();

    try {
      for (const blockedStatus of ['pending', 'confirmed']) {
        Booking.findById = () => ({
          populate: async () => ({
            _id: bookingId,
            customer: ownerId,
            status: blockedStatus,
            paymentStatus: 'unpaid',
            totalAmount: 400,
          }),
        });

        const res = await runController(createOrder, {
          user: { _id: ownerId, role: 'customer', email: 'c@example.com' },
          body: { bookingId: bookingId.toString() },
        });
        assert.equal(res.err?.statusCode, 400);
        assert.match(res.err?.message || '', /after the service has started/i);
      }
    } finally {
      Booking.findById = origFindById;
    }
  });
});
