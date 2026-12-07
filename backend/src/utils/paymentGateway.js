import crypto from 'crypto';
import Razorpay from 'razorpay';

/**
 * Razorpay Payment Gateway Utility
 *
 * Supports both Razorpay Test (rzp_test_*) and Live (rzp_live_*) credentials,
 * cryptographic HMAC SHA-256 signature verification, authoritative payment fetches,
 * and refunds. Local simulated fallbacks are strictly limited to NODE_ENV === 'test'.
 */

const isTestEnv = () => process.env.NODE_ENV === 'test';

const getKeyId = () => {
  const configured = (process.env.RAZORPAY_KEY_ID || '').trim();
  if (configured) return configured;
  return isTestEnv() ? 'rzp_test_bystander_sandbox' : '';
};

const getKeySecret = () => {
  const configured = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (configured) return configured;
  return isTestEnv() ? 'bystander_test_secret_sandbox_key_2026' : '';
};

let razorpayInstance = null;
let cachedCredsKey = '';

export const getRazorpayClient = () => {
  const keyId = getKeyId();
  const keySecret = getKeySecret();

  const hasValidKeyPrefix = keyId.startsWith('rzp_test_') || keyId.startsWith('rzp_live_');
  const isPlaceholder =
    !keyId ||
    !keySecret ||
    keyId.includes('placeholder') ||
    keyId.includes('sandbox');

  if (hasValidKeyPrefix && !isPlaceholder) {
    const credsKey = `${keyId}:${keySecret}`;
    if (!razorpayInstance || cachedCredsKey !== credsKey) {
      razorpayInstance = new Razorpay({
        key_id: keyId,
        key_secret: keySecret,
      });
      cachedCredsKey = credsKey;
    }
    return razorpayInstance;
  }
  return null;
};

/**
 * Creates a Razorpay Order in paise (1 INR = 100 paise)
 *
 * @param {Object} params
 * @param {number} params.amount - Amount in INR (₹)
 * @param {string} [params.currency='INR']
 * @param {string} params.receipt - Internal reference or booking ID
 * @param {Object} [params.notes={}] - Metadata
 * @returns {Promise<Object>} Razorpay Order
 */
export const createRazorpayOrder = async ({ amount, currency = 'INR', receipt, notes = {} }) => {
  const amountInPaise = Math.round(Number(amount) * 100);
  if (!Number.isFinite(amountInPaise) || amountInPaise <= 0) {
    const err = new Error('A valid positive payment amount is required');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const client = getRazorpayClient();

  if (client) {
    try {
      const order = await client.orders.create({
        amount: amountInPaise,
        currency,
        receipt: String(receipt).slice(0, 40),
        notes,
      });
      return {
        id: order.id,
        amount: order.amount,
        currency: order.currency,
        receipt: order.receipt,
        status: order.status,
        keyId: getKeyId(),
        isLiveClient: true,
      };
    } catch (err) {
      const gatewayErr = new Error(
        `Unable to create Razorpay payment order: ${err?.error?.description || err?.message || 'Gateway error'}`,
      );
      gatewayErr.statusCode = 502;
      gatewayErr.name = 'PaymentGatewayError';
      throw gatewayErr;
    }
  }

  // Simulated order fallback is permitted ONLY during automated unit tests
  if (!isTestEnv()) {
    const err = new Error('Razorpay payment gateway credentials are not configured');
    err.statusCode = 503;
    err.name = 'ConfigurationError';
    throw err;
  }

  const simulatedOrderId = `order_${crypto.randomBytes(8).toString('hex')}`;
  return {
    id: simulatedOrderId,
    amount: amountInPaise,
    currency,
    receipt: String(receipt).slice(0, 40),
    status: 'created',
    keyId: getKeyId(),
    isLiveClient: false,
  };
};

/**
 * Cryptographically verifies Razorpay payment signature using HMAC SHA256.
 *
 * @param {Object} params
 * @param {string} params.orderId - Razorpay order ID
 * @param {string} params.paymentId - Razorpay payment ID
 * @param {string} params.signature - Razorpay signature received from client
 * @returns {boolean} True if signature is authentic
 */
export const verifyRazorpaySignature = ({ orderId, paymentId, signature }) => {
  if (
    !orderId ||
    !paymentId ||
    !signature ||
    typeof orderId !== 'string' ||
    typeof paymentId !== 'string' ||
    typeof signature !== 'string'
  ) {
    return false;
  }

  const keySecret = getKeySecret();
  if (!keySecret) {
    return false;
  }

  const body = `${orderId}|${paymentId}`;
  const expectedSignature = crypto.createHmac('sha256', keySecret).update(body).digest('hex');

  // Timing-safe buffer comparison to prevent timing attacks
  try {
    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const providedBuf = Buffer.from(signature, 'utf8');
    if (expectedBuf.length !== providedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(expectedBuf, providedBuf);
  } catch (_) {
    return false;
  }
};

/**
 * Fetches authoritative payment details from Razorpay when a gateway client is active.
 * Returns null only in automated unit tests where no gateway client is configured.
 *
 * @param {string} paymentId - Razorpay payment ID
 * @returns {Promise<Object|null>}
 */
export const fetchRazorpayPayment = async (paymentId) => {
  if (!paymentId || typeof paymentId !== 'string') {
    return null;
  }

  const client = getRazorpayClient();
  if (!client) {
    if (!isTestEnv()) {
      const err = new Error('Razorpay payment gateway credentials are not configured');
      err.statusCode = 503;
      err.name = 'ConfigurationError';
      throw err;
    }
    return null;
  }

  try {
    return await client.payments.fetch(paymentId);
  } catch (err) {
    const gatewayErr = new Error(
      `Unable to verify payment status with Razorpay: ${err?.error?.description || err?.message || 'Gateway error'}`,
    );
    gatewayErr.statusCode = 502;
    gatewayErr.name = 'PaymentGatewayError';
    throw gatewayErr;
  }
};

/**
 * Initiates a refund for a Razorpay payment
 *
 * @param {Object} params
 * @param {string} params.paymentId - Razorpay payment ID
 * @param {number} params.amount - Amount in INR (₹)
 * @param {Object} [params.notes={}]
 * @returns {Promise<Object>}
 */
export const initiateRazorpayRefund = async ({ paymentId, amount, notes = {} }) => {
  const amountInPaise = Math.round(Number(amount) * 100);
  if (!Number.isFinite(amountInPaise) || amountInPaise <= 0) {
    const err = new Error('A valid positive refund amount is required');
    err.statusCode = 400;
    err.name = 'ValidationError';
    throw err;
  }

  const client = getRazorpayClient();

  if (client && !(isTestEnv() && String(paymentId || '').startsWith('pay_test_'))) {
    if (!paymentId) {
      const err = new Error('A valid Razorpay payment ID is required to process a refund');
      err.statusCode = 400;
      err.name = 'ValidationError';
      throw err;
    }
    try {
      const refund = await client.payments.refund(paymentId, {
        amount: amountInPaise,
        notes,
      });
      return {
        id: refund.id,
        amount: refund.amount,
        status: refund.status,
      };
    } catch (err) {
      const gatewayErr = new Error(
        `Razorpay refund failed: ${err?.error?.description || err?.message || 'Gateway error'}`,
      );
      gatewayErr.statusCode = 502;
      gatewayErr.name = 'PaymentGatewayError';
      throw gatewayErr;
    }
  }

  if (!isTestEnv()) {
    const err = new Error('Razorpay payment gateway credentials are not configured');
    err.statusCode = 503;
    err.name = 'ConfigurationError';
    throw err;
  }

  return {
    id: `rfnd_${crypto.randomBytes(8).toString('hex')}`,
    amount: amountInPaise,
    status: 'processed',
  };
};

export const getPublicRazorpayKey = () => getKeyId();
