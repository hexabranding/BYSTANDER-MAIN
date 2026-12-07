import crypto from 'crypto';
import { ContactEnquiry } from '../models/index.js';
import { sendContactEnquiryEmails } from './emailService.js';

/**
 * Generates a readable, collision-resistant contact enquiry reference number.
 *
 * @returns {string}
 */
export const generateEnquiryReference = () => {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ENQ-${datePart}-${suffix}`;
};

/**
 * Persists a public Contact Us enquiry to MongoDB and dispatches email notifications.
 *
 * @param {Object} data
 * @returns {Promise<Object>}
 */
export const submitContactEnquiry = async ({ name, email, phone, subject, message }) => {
  const referenceNumber = generateEnquiryReference();

  const enquiry = await ContactEnquiry.create({
    referenceNumber,
    name,
    email,
    phone,
    subject,
    message,
    status: 'new',
  });

  const emailResult = await sendContactEnquiryEmails({ enquiry });

  enquiry.emailDispatched = Boolean(emailResult?.emailDispatched);
  enquiry.emailError = emailResult?.error ? String(emailResult.error).slice(0, 500) : '';
  await enquiry.save();

  return {
    id: enquiry._id,
    referenceNumber: enquiry.referenceNumber,
    name: enquiry.name,
    email: enquiry.email,
    phone: enquiry.phone,
    subject: enquiry.subject,
    emailDispatched: enquiry.emailDispatched,
    createdAt: enquiry.createdAt,
  };
};

/**
 * Lists contact enquiries for platform administrators.
 *
 * @param {Object} [query={}]
 * @returns {Promise<{ enquiries: Array, pagination: Object }>}
 */
export const listContactEnquiries = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
  const filter = {};
  if (query.status && ['new', 'in_progress', 'resolved'].includes(String(query.status))) {
    filter.status = String(query.status);
  }

  const [enquiries, total] = await Promise.all([
    ContactEnquiry.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ContactEnquiry.countDocuments(filter),
  ]);

  return {
    enquiries,
    pagination: {
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};
