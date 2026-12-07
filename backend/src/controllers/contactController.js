import * as contactService from '../services/contactService.js';

/**
 * POST /api/contact
 * Public endpoint to submit a contact enquiry.
 */
export const submitEnquiry = async (req, res, next) => {
  try {
    const enquiry = await contactService.submitContactEnquiry(req.body);

    return res.status(201).json({
      success: true,
      message: 'Enquiry received — a care advisor will get back to you within one working day.',
      data: {
        enquiry,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/contact
 * Admin-only endpoint to inspect submitted contact enquiries.
 */
export const listEnquiries = async (req, res, next) => {
  try {
    const result = await contactService.listContactEnquiries(req.query);

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};
