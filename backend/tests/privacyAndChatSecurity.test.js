import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as bookingService from '../src/services/bookingService.js';
import { canAccessBookingRoom } from '../src/socket.js';
import { Booking, CaregiverProfile } from '../src/models/index.js';

test('Privacy - 1: redactBookingForUnconfirmedCaregiver masks customer identity, phone, street address, and GPS while retaining area/distance', () => {
  const redacted = bookingService.redactBookingForUnconfirmedCaregiver({
    _id: new mongoose.Types.ObjectId(),
    status: 'pending',
    distanceKm: 4.2,
    customer: {
      _id: new mongoose.Types.ObjectId(),
      fullName: 'Anita Nair',
      email: 'anita@example.com',
      phone: '+919820011223',
      avatar: 'https://example.com/avatar.jpg',
    },
    location: {
      addressLine: 'Flat 4B, Skyward Villa, MG Road',
      landmark: 'Opposite Metro Pillar 42',
      area: 'Edappally',
      city: 'Kochi',
      district: 'Ernakulam',
      state: 'Kerala',
      pincode: '682024',
      coordinates: { latitude: 10.0261, longitude: 76.3125 },
    },
    patientDetails: {
      name: 'Raghavan Nair',
      age: 78,
      gender: 'Male',
      relation: 'Father',
      condition: 'Post-surgery recovery',
      specialInstructions: 'Emergency Contact Phone: +91 98200 11223. Call +919876543210 on arrival.',
    },
  });

  assert.equal(redacted.customer.fullName, 'Verified Client');
  assert.equal(redacted.customer.phone, undefined);
  assert.equal(redacted.customer.email, undefined);
  assert.equal(redacted.customer.avatar, '');

  assert.equal(redacted.location.area, 'Edappally');
  assert.equal(redacted.location.city, 'Kochi');
  assert.equal(redacted.location.district, 'Ernakulam');
  assert.equal(redacted.location.pincode, '682024');
  assert.equal(redacted.location.addressLine, '');
  assert.equal(redacted.location.landmark, '');
  assert.equal(redacted.location.coordinates, undefined);
  assert.equal(redacted.distanceKm, 4.2);
  assert.equal(redacted.isContactHidden, true);

  assert.equal(redacted.patientDetails.name, 'Patient');
  assert.ok(!redacted.patientDetails.specialInstructions.includes('98200'));
  assert.ok(!redacted.patientDetails.specialInstructions.includes('9876543210'));
});

test('Privacy - 2: unverified caregivers are blocked from open broadcasts, verified see area/distance only, confirmed see full contact & address', async () => {
  const customerId = new mongoose.Types.ObjectId();
  const unverifiedCgUserId = new mongoose.Types.ObjectId();
  const verifiedCgUserId = new mongoose.Types.ObjectId();
  const bookingId = new mongoose.Types.ObjectId();

  const origFindById = Booking.findById;
  const origCgFindOne = CaregiverProfile.findOne;

  let currentBooking = {
    _id: bookingId,
    customer: {
      _id: customerId,
      fullName: 'Anita Nair',
      email: 'anita@example.com',
      phone: '+919820011223',
      avatar: '',
    },
    caregiver: null,
    caregiverUser: null,
    serviceName: 'Bedside Support',
    hourlyRate: 400,
    totalHours: 4,
    totalAmount: 1600,
    status: 'pending',
    location: {
      addressLine: 'House 12, Rose Gardens',
      landmark: 'Near Water Tank',
      area: 'Kakkanad',
      city: 'Kochi',
      district: 'Ernakulam',
      pincode: '682030',
      coordinates: { latitude: 10.0159, longitude: 76.3419 },
    },
    patientDetails: {
      name: 'Raghavan Nair',
      age: 74,
      relation: 'Father',
    },
  };

  try {
    Booking.findById = () => ({
      populate: () => ({
        populate: () => ({
          populate: async () => currentBooking,
        }),
      }),
    });

    CaregiverProfile.findOne = ({ user }) => ({
      select: () => ({
        lean: async () => {
          if (String(user) === String(unverifiedCgUserId)) {
            return { verificationStatus: 'pending', city: 'Kochi', area: 'Kakkanad' };
          }
          if (String(user) === String(verifiedCgUserId)) {
            return { verificationStatus: 'verified', city: 'Kochi', area: 'Kakkanad' };
          }
          return null;
        },
      }),
    });

    // 1. Unverified caregiver -> 403 Forbidden on open broadcast
    await assert.rejects(
      () => bookingService.getBookingById({ _id: unverifiedCgUserId, role: 'caregiver' }, bookingId.toString()),
      (err) => err.statusCode === 403 && err.name === 'ForbiddenError',
    );

    // 2. Verified caregiver before acceptance/confirmation -> sees area/city/distance only, PII hidden
    const preConfirmView = await bookingService.getBookingById(
      { _id: verifiedCgUserId, role: 'caregiver' },
      bookingId.toString(),
    );
    assert.equal(preConfirmView.location.area, 'Kakkanad');
    assert.equal(preConfirmView.location.city, 'Kochi');
    assert.equal(preConfirmView.location.addressLine, '');
    assert.equal(preConfirmView.location.coordinates, undefined);
    assert.equal(preConfirmView.customer.fullName, 'Verified Client');
    assert.equal(preConfirmView.customer.phone, undefined);
    assert.equal(preConfirmView.isContactHidden, true);

    // 3. Confirmed assigned caregiver -> sees full customer name, phone, and exact house address
    currentBooking = {
      ...currentBooking,
      caregiver: new mongoose.Types.ObjectId(),
      caregiverUser: verifiedCgUserId,
      status: 'confirmed',
    };
    const confirmedView = await bookingService.getBookingById(
      { _id: verifiedCgUserId, role: 'caregiver' },
      bookingId.toString(),
    );
    assert.equal(confirmedView.customer.fullName, 'Anita Nair');
    assert.equal(confirmedView.customer.phone, '+919820011223');
    assert.equal(confirmedView.location.addressLine, 'House 12, Rose Gardens');
    assert.equal(confirmedView.isContactHidden, undefined);
  } finally {
    Booking.findById = origFindById;
    CaregiverProfile.findOne = origCgFindOne;
  }
});

test('Chat Room Security - 1: canAccessBookingRoom strictly limits Socket.IO rooms to the booking customer and assigned caregiver', async () => {
  const origFindById = Booking.findById;
  const bookingId = new mongoose.Types.ObjectId();
  const customerId = new mongoose.Types.ObjectId();
  const caregiverUserId = new mongoose.Types.ObjectId();
  const outsiderId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();

  try {
    Booking.findById = (id) => ({
      select: () => ({
        lean: async () =>
          String(id) === String(bookingId)
            ? { _id: bookingId, customer: customerId, caregiverUser: caregiverUserId }
            : null,
      }),
    });

    assert.equal(await canAccessBookingRoom(null, bookingId.toString()), false);
    assert.equal(await canAccessBookingRoom({ _id: outsiderId, role: 'customer' }, bookingId.toString()), false);
    assert.equal(await canAccessBookingRoom({ _id: adminId, role: 'admin' }, bookingId.toString()), false);
    assert.equal(await canAccessBookingRoom({ _id: customerId, role: 'customer' }, 'not-an-objectid'), false);

    assert.equal(await canAccessBookingRoom({ _id: customerId, role: 'customer' }, bookingId.toString()), true);
    assert.equal(await canAccessBookingRoom({ _id: caregiverUserId, role: 'caregiver' }, bookingId.toString()), true);
  } finally {
    Booking.findById = origFindById;
  }
});
