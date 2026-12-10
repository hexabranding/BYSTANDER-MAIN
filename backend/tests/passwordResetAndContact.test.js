import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import crypto from 'crypto';
import mongoose from 'mongoose';
import app from '../src/server.js';
import * as authService from '../src/services/authService.js';
import * as contactService from '../src/services/contactService.js';
import { escapeHtml, sendBookingLinkedEmails } from '../src/services/emailService.js';
import { User, PasswordResetToken, ContactEnquiry } from '../src/models/index.js';
import { comparePassword, generateToken } from '../src/utils/auth.js';

const withServer = async (fn) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

test('Password Reset - 1: requestPasswordReset avoids account enumeration on unknown email and hashes single-use token', async () => {
  const origUserFindOne = User.findOne;
  const origDeleteMany = PasswordResetToken.deleteMany;
  const origCreate = PasswordResetToken.create;
  const origFindOneAndUpdate = PasswordResetToken.findOneAndUpdate;
  const origUserFindById = User.findById;
  const origUserFindByIdAndUpdate = User.findByIdAndUpdate;
  const origFetch = globalThis.fetch;
  const origNodeEnv = process.env.NODE_ENV;
  const origResendKey = process.env.RESEND_API_KEY;

  const userId = new mongoose.Types.ObjectId();
  let storedTokenDoc = null;
  let capturedEmailBody = null;
  let updatedHash = null;

  try {
    // 1. Unknown email returns generic success without creating a token
    User.findOne = async () => null;
    PasswordResetToken.create = async () => {
      throw new Error('Should not create token for unknown user');
    };
    const unknownRes = await authService.requestPasswordReset('nobody@example.com');
    assert.equal(unknownRes.emailSent, false);
    assert.match(unknownRes.message, /If an account exists/i);

    // 2. Existing user generates hashed token and dispatches reset URL with raw token
    const userDoc = {
      _id: userId,
      fullName: 'Priya Sharma',
      email: 'priya@example.com',
      status: 'active',
    };
    User.findOne = async ({ email }) => (email === 'priya@example.com' ? userDoc : null);
    PasswordResetToken.deleteMany = async () => ({ deletedCount: 0 });
    PasswordResetToken.create = async (payload) => {
      storedTokenDoc = { ...payload, usedAt: null };
      return storedTokenDoc;
    };

    // Temporarily exercise real Resend fetch payload construction
    process.env.NODE_ENV = 'production';
    process.env.RESEND_API_KEY = 're_test_key_placeholder';
    globalThis.fetch = async (url, init) => {
      capturedEmailBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({ id: 'email_123' }),
      };
    };

    const knownRes = await authService.requestPasswordReset('PRIYA@example.com');
    assert.equal(knownRes.emailSent, true);
    assert.ok(storedTokenDoc, 'Reset token record must be stored');
    assert.ok(capturedEmailBody && capturedEmailBody.to[0] === 'priya@example.com');

    // Extract raw token from email HTML link and ensure DB only holds its SHA-256 hash
    const match = capturedEmailBody.html.match(/reset-password\?token=([a-f0-9]+)/i);
    assert.ok(match, 'Reset URL with token query parameter must appear in email HTML');
    const rawToken = match[1];
    assert.notEqual(storedTokenDoc.tokenHash, rawToken, 'Plaintext token must never be stored in DB');
    const expectedHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    assert.equal(storedTokenDoc.tokenHash, expectedHash);

    // 3. Consume token once via resetPasswordWithToken
    PasswordResetToken.findOneAndUpdate = async (query) => {
      if (
        query.tokenHash === storedTokenDoc.tokenHash &&
        query.usedAt === null &&
        !storedTokenDoc.usedAt
      ) {
        storedTokenDoc.usedAt = new Date();
        return storedTokenDoc;
      }
      return null;
    };
    User.findById = async () => userDoc;
    User.findByIdAndUpdate = async (_id, update) => {
      updatedHash = update.passwordHash;
      return { ...userDoc, passwordHash: updatedHash };
    };

    const resetRes = await authService.resetPasswordWithToken(rawToken, 'NewStrongPass99!');
    assert.match(resetRes.message, /reset successfully/i);
    assert.ok(updatedHash);
    assert.equal(await comparePassword('NewStrongPass99!', updatedHash), true);

    // 4. Reusing the same token a second time must fail
    await assert.rejects(
      () => authService.resetPasswordWithToken(rawToken, 'AnotherPass99!'),
      (err) => err.statusCode === 400 && /invalid or has expired/i.test(err.message),
    );
  } finally {
    process.env.NODE_ENV = origNodeEnv;
    process.env.RESEND_API_KEY = origResendKey;
    globalThis.fetch = origFetch;
    User.findOne = origUserFindOne;
    User.findById = origUserFindById;
    User.findByIdAndUpdate = origUserFindByIdAndUpdate;
    PasswordResetToken.deleteMany = origDeleteMany;
    PasswordResetToken.create = origCreate;
    PasswordResetToken.findOneAndUpdate = origFindOneAndUpdate;
  }
});

test('Password Reset - 2: HTTP endpoints validate email, token format, and 8+ character password', async () => {
  await withServer(async (baseUrl) => {
    const badForgot = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email' }),
    });
    assert.equal(badForgot.status, 400);

    const badReset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'short', password: '123' }),
    });
    assert.equal(badReset.status, 400);
    const body = await badReset.json();
    assert.match(body.message, /reset token/i);
    assert.match(body.message, /at least 8 characters/i);
  });
});

test('Contact Enquiry - 1: submitContactEnquiry persists enquiry in DB, dispatches emails, and escapes HTML', async () => {
  const origCreate = ContactEnquiry.create;
  let savedDoc = null;

  try {
    ContactEnquiry.create = async (payload) => {
      savedDoc = {
        ...payload,
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date(),
        save: async function () {
          return this;
        },
      };
      return savedDoc;
    };

    const res = await contactService.submitContactEnquiry({
      name: 'Ravi <script>alert(1)</script>',
      email: 'ravi@example.com',
      phone: '+91 98200 11223',
      subject: 'Booking a caretaker',
      message: 'Need 12-hour post-operative support in Ernakulam starting next Monday.',
    });

    assert.ok(res.referenceNumber.startsWith('ENQ-'));
    assert.equal(res.emailDispatched, true);
    assert.equal(savedDoc.status, 'new');
    assert.equal(savedDoc.emailDispatched, true);
    assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  } finally {
    ContactEnquiry.create = origCreate;
  }
});

test('Contact Enquiry - 2: POST /api/contact validates inputs and returns 201 with referenceNumber; GET /api/contact enforces admin RBAC', async () => {
  const origCreate = ContactEnquiry.create;
  const origFind = ContactEnquiry.find;
  const origCountDocuments = ContactEnquiry.countDocuments;
  const origUserFindById = User.findById;

  const adminId = new mongoose.Types.ObjectId();
  const customerId = new mongoose.Types.ObjectId();
  const adminToken = generateToken({ id: adminId, role: 'admin' });
  const customerToken = generateToken({ id: customerId, role: 'customer' });

  try {
    ContactEnquiry.create = async (payload) => ({
      ...payload,
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date(),
      save: async function () {
        return this;
      },
    });
    ContactEnquiry.find = () => ({
      sort: () => ({
        skip: () => ({
          limit: () => ({
            lean: async () => [],
          }),
        }),
      }),
    });
    ContactEnquiry.countDocuments = async () => 0;
    User.findById = async (id) => {
      if (String(id) === String(adminId)) return { _id: adminId, role: 'admin', status: 'active' };
      if (String(id) === String(customerId)) return { _id: customerId, role: 'customer', status: 'active' };
      return null;
    };

    await withServer(async (baseUrl) => {
      // Invalid message too short -> 400
      const invalidRes = await fetch(`${baseUrl}/api/contact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Ravi',
          email: 'ravi@example.com',
          phone: '+91 98200 11223',
          subject: 'Booking a caretaker',
          message: 'Too short',
        }),
      });
      assert.equal(invalidRes.status, 400);

      // Valid submission -> 201 Created with ENQ reference
      const validRes = await fetch(`${baseUrl}/api/contact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Ravi Menon',
          email: 'ravi@example.com',
          phone: '+91 98200 11223',
          subject: 'Booking a caretaker',
          message: 'Looking for experienced post-operative care for 7 days in Kochi.',
        }),
      });
      assert.equal(validRes.status, 201);
      const validBody = await validRes.json();
      assert.equal(validBody.success, true);
      assert.ok(validBody.data.enquiry.referenceNumber.startsWith('ENQ-'));

      // Non-admin cannot list enquiries -> 403
      const customerList = await fetch(`${baseUrl}/api/contact`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert.equal(customerList.status, 403);

      // Admin can list enquiries -> 200
      const adminList = await fetch(`${baseUrl}/api/contact`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminList.status, 200);
    });
  } finally {
    ContactEnquiry.create = origCreate;
    ContactEnquiry.find = origFind;
    ContactEnquiry.countDocuments = origCountDocuments;
    User.findById = origUserFindById;
  }
});

test('Booking Linked Emails - sends tailored confirmation emails to both customer and caretaker', async () => {
  const origFetch = globalThis.fetch;
  const origNodeEnv = process.env.NODE_ENV;
  const origResendKey = process.env.RESEND_API_KEY;
  const dispatched = [];

  try {
    process.env.NODE_ENV = 'production';
    process.env.RESEND_API_KEY = 're_test_key_placeholder';
    globalThis.fetch = async (url, init) => {
      dispatched.push(JSON.parse(init.body));
      return {
        ok: true,
        json: async () => ({ id: `email_${dispatched.length}` }),
      };
    };

    const booking = {
      _id: '6b17e8a5f56bbfbe25a7c380',
      serviceName: 'Patient Monitoring',
      hourlyRate: 200,
      totalHours: 2,
      totalAmount: 400,
      startDateTime: '2026-12-08T12:00:00.000Z',
      endDateTime: '2026-12-08T14:00:00.000Z',
      timezone: 'Asia/Kolkata',
      location: {
        careSetting: 'Home Care',
        street: '14 MG Road',
        addressLine: 'Devi Apartments',
        area: 'Mini Bypass',
        city: 'Kozhikode',
        pincode: '673001',
      },
      patientDetails: {
        name: 'Rihen <Patient>',
        age: 34,
        specialInstructions: 'Check vitals every hour',
      },
      customer: {
        fullName: 'Anurudhna028',
        email: 'customer@example.com',
        phone: '+919800000001',
      },
      caregiver: {
        qualification: 'Certified Elder Care Giver',
        experienceYears: 4,
        rating: 4.5,
        hourlyRate: 200,
        user: {
          fullName: 'Jonny Caretaker',
          email: 'caretaker@example.com',
          phone: '+919800000002',
        },
      },
    };

    const res = await sendBookingLinkedEmails({
      booking,
      clientOrigin: 'https://bystandercare.com',
    });

    assert.equal(res.customerResult?.success, true);
    assert.equal(res.caregiverResult?.success, true);
    assert.equal(dispatched.length, 2);

    const customerMail = dispatched.find((m) => m.to[0] === 'customer@example.com');
    const caretakerMail = dispatched.find((m) => m.to[0] === 'caretaker@example.com');
    assert.ok(customerMail, 'Customer email must be dispatched');
    assert.ok(caretakerMail, 'Caretaker email must be dispatched');

    assert.match(customerMail.subject, /BK-A7C380/);
    assert.match(customerMail.html, /Jonny Caretaker/);
    assert.match(customerMail.html, /Certified Elder Care Giver/);
    assert.match(customerMail.html, /\+919800000002/);
    assert.match(customerMail.html, /Rihen &lt;Patient&gt;/);
    assert.match(customerMail.html, /Payment settlement/);
    assert.match(customerMail.html, /https:\/\/bystandercare\.com\/customer\/bookings\/6b17e8a5f56bbfbe25a7c380/);

    assert.match(caretakerMail.subject, /BK-A7C380/);
    assert.match(caretakerMail.html, /Anurudhna028/);
    assert.match(caretakerMail.html, /\+919800000001/);
    assert.match(caretakerMail.html, /14 MG Road, Devi Apartments, Mini Bypass, Kozhikode, 673001/);
    assert.match(caretakerMail.html, /Check vitals every hour/);
    assert.match(caretakerMail.html, /https:\/\/bystandercare\.com\/caregiver\/bookings/);
  } finally {
    globalThis.fetch = origFetch;
    process.env.NODE_ENV = origNodeEnv;
    if (origResendKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = origResendKey;
  }
});
