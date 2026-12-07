/**
 * Input validation and sanitization middleware for authentication routes.
 */

const EMAIL_REGEX = /^\S+@\S+\.\S+$/;
const PHONE_REGEX = /^\+?[1-9]\d{6,14}$/;

const APPROVED_QUALIFICATIONS = [
  'GNM',
  'BSc Nursing',
  'nursing_student',
  'ANM',
  'MBBS',
  'Physiotherapy Assistant',
  'Certified Elder Care Giver',
  'Paramedic',
  'other',
];

/**
 * Validate customer registration payload.
 */
export const validateCustomerRegistration = (req, res, next) => {
  const { fullName, email, phone, password } = req.body;
  const errors = [];

  if (!fullName || typeof fullName !== 'string' || fullName.trim().length < 2) {
    errors.push('Full name is required and must be at least 2 characters');
  }

  if (!email && !phone) {
    errors.push('At least one of email or phone number is required');
  }

  if (email && (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim()))) {
    errors.push('Please provide a valid email address');
  }

  if (phone && (typeof phone !== 'string' || !PHONE_REGEX.test(phone.trim().replace(/[\s-]/g, '')))) {
    errors.push('Please provide a valid phone number (e.g. +919876543210)');
  }

  if (!password || typeof password !== 'string' || password.length < 8) {
    errors.push('Password must be at least 8 characters long');
  }

  if (errors.length > 0) {
    return res.status(400).json({
      success: false,
      error: 'ValidationError',
      message: errors.join(', '),
      errors,
    });
  }

  // Normalize inputs
  req.body.fullName = fullName.trim();
  if (email) req.body.email = email.trim().toLowerCase();
  if (phone) req.body.phone = phone.trim().replace(/[\s-]/g, '');

  next();
};

/**
 * Validate caregiver registration payload.
 */
export const validateCaregiverRegistration = (req, res, next) => {
  const { fullName, email, phone, password, qualification, hourlyRate } = req.body;
  const errors = [];

  if (!fullName || typeof fullName !== 'string' || fullName.trim().length < 2) {
    errors.push('Full name is required and must be at least 2 characters');
  }

  if (!email && !phone) {
    errors.push('At least one of email or phone number is required');
  }

  if (email && (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim()))) {
    errors.push('Please provide a valid email address');
  }

  if (phone && (typeof phone !== 'string' || !PHONE_REGEX.test(phone.trim().replace(/[\s-]/g, '')))) {
    errors.push('Please provide a valid phone number (e.g. +919876543210)');
  }

  if (!password || typeof password !== 'string' || password.length < 8) {
    errors.push('Password must be at least 8 characters long');
  }

  if (!qualification || !APPROVED_QUALIFICATIONS.includes(qualification)) {
    errors.push(
      `Qualification is required and must be one of: ${APPROVED_QUALIFICATIONS.join(', ')}`,
    );
  }

  if (hourlyRate !== undefined && (isNaN(hourlyRate) || Number(hourlyRate) < 0)) {
    errors.push('Hourly rate must be a valid positive number');
  }

  if (req.body.pincode) {
    const pin = String(req.body.pincode).trim();
    if (pin && !/^[1-9][0-9]{5}$/.test(pin)) {
      errors.push('Please provide a valid 6-digit Indian PIN code');
    }
  }

  if (errors.length > 0) {
    return res.status(400).json({
      success: false,
      error: 'ValidationError',
      message: errors.join(', '),
      errors,
    });
  }

  // Normalize inputs
  req.body.fullName = fullName.trim();
  if (email) req.body.email = email.trim().toLowerCase();
  if (phone) req.body.phone = phone.trim().replace(/[\s-]/g, '');
  if (hourlyRate !== undefined) req.body.hourlyRate = Number(hourlyRate);
  if (req.body.street) req.body.street = String(req.body.street).trim();
  if (req.body.area) req.body.area = String(req.body.area).trim();
  if (req.body.city) req.body.city = String(req.body.city).trim();
  if (req.body.district) req.body.district = String(req.body.district).trim();
  if (req.body.state) req.body.state = String(req.body.state).trim();
  if (req.body.pincode) req.body.pincode = String(req.body.pincode).trim();

  next();
};

/**
 * Validate login credentials.
 */
export const validateLogin = (req, res, next) => {
  const { email, phone, identifier, password } = req.body;
  const id = identifier || email || phone;

  if (!id || typeof id !== 'string' || !id.trim()) {
    return res.status(400).json({
      success: false,
      error: 'ValidationError',
      message: 'Email or phone number is required',
    });
  }

  if (!password || typeof password !== 'string') {
    return res.status(400).json({
      success: false,
      error: 'ValidationError',
      message: 'Password is required',
    });
  }

  req.body.identifier = id.trim();
  next();
};

/**
 * Validate forgot-password request payload.
 */
export const validateForgotPassword = (req, res, next) => {
  const { email } = req.body || {};

  if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
    return res.status(400).json({
      success: false,
      error: 'ValidationError',
      message: 'Please provide a valid email address',
    });
  }

  req.body.email = email.trim().toLowerCase();
  next();
};

/**
 * Validate reset-password payload (single-use token + strong password).
 */
export const validateResetPassword = (req, res, next) => {
  const { token, password } = req.body || {};
  const errors = [];

  if (!token || typeof token !== 'string' || token.trim().length < 32) {
    errors.push('A valid password reset token is required');
  }

  if (!password || typeof password !== 'string' || password.length < 8) {
    errors.push('Password must be at least 8 characters long');
  }

  if (errors.length > 0) {
    return res.status(400).json({
      success: false,
      error: 'ValidationError',
      message: errors.join(', '),
      errors,
    });
  }

  req.body.token = token.trim();
  next();
};

/**
 * Validate public Contact Us enquiry submission.
 */
export const validateContactEnquiry = (req, res, next) => {
  const { name, email, phone, subject, message } = req.body || {};
  const errors = [];

  if (!name || typeof name !== 'string' || name.trim().length < 2) {
    errors.push('Full name must be at least 2 characters');
  }

  if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
    errors.push('Please provide a valid email address');
  }

  const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
  if (!cleanPhone || !/^[+\d][\d\s-]{7,15}$/.test(cleanPhone)) {
    errors.push('Please provide a valid phone number (8-15 digits)');
  }

  if (!subject || typeof subject !== 'string' || subject.trim().length < 2) {
    errors.push('Please select or provide a subject');
  }

  if (!message || typeof message !== 'string' || message.trim().length < 15) {
    errors.push('Message must be at least 15 characters long');
  }

  if (errors.length > 0) {
    return res.status(400).json({
      success: false,
      error: 'ValidationError',
      message: errors.join(', '),
      errors,
    });
  }

  req.body.name = name.trim();
  req.body.email = email.trim().toLowerCase();
  req.body.phone = cleanPhone;
  req.body.subject = subject.trim();
  req.body.message = message.trim();
  next();
};
