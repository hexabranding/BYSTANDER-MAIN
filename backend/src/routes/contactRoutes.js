import { Router } from 'express';
import * as contactController from '../controllers/contactController.js';
import { authenticate, authorizeRoles } from '../middleware/auth.js';
import { contactLimiter } from '../middleware/rateLimiter.js';
import { validateContactEnquiry } from '../middleware/validate.js';

const router = Router();

// Public contact form submission (rate-limited + validated)
router.post('/', contactLimiter, validateContactEnquiry, contactController.submitEnquiry);

// Admin retrieval of submitted enquiries
router.get('/', authenticate, authorizeRoles('admin'), contactController.listEnquiries);

export default router;
