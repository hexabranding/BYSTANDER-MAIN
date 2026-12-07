import { apiClient } from './apiClient.js';

/**
 * Submits a public Contact Us enquiry to POST /api/contact.
 */
export const submitContactEnquiry = async (payload) => {
  try {
    const response = await apiClient.post('/contact', payload);
    const enquiry = response?.data?.enquiry || response?.enquiry || null;
    return {
      ok: true,
      enquiry,
      message: response?.message || 'Enquiry received — a care advisor will get back to you within one working day.',
    };
  } catch (error) {
    return {
      ok: false,
      message: error.message || 'Could not submit your enquiry right now. Please try again.',
      error,
    };
  }
};

export const contactService = {
  submitEnquiry: submitContactEnquiry,
};

export default contactService;
