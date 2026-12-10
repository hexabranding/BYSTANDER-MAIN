/**
 * Bystander Email Service
 * Powered by Resend (https://resend.com) using native fetch (Node.js 18+).
 */

const RESEND_API_URL = 'https://api.resend.com/emails';

/**
 * Escapes HTML special characters in user-supplied values embedded in email markup.
 *
 * @param {string} value
 * @returns {string}
 */
export const escapeHtml = (value = '') =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const getSenderAddress = () => {
  const raw = process.env.EMAIL_FROM || 'Bystander <onboarding@resend.dev>';
  return typeof raw === 'string' ? raw.replace(/^['"]|['"]$/g, '').trim() : 'Bystander <onboarding@resend.dev>';
};

const wrapEmailLayout = ({ title, subtitle = 'Never Alone Healthcare Marketplace', bodyHtml, sandboxBannerHtml = '' }) => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f7fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #172b3a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f7fafc; padding: 40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width: 560px; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
          <tr>
            <td style="background: linear-gradient(135deg, #0f766e 0%, #17a396 100%); padding: 28px 32px; text-align: center;">
              <h1 style="margin: 0; color: #ffffff; font-size: 24px; font-weight: 700; letter-spacing: -0.5px;">Bystander</h1>
              <p style="margin: 4px 0 0 0; color: #ddf5ef; font-size: 13px; font-weight: 500;">${escapeHtml(subtitle)}</p>
            </td>
          </tr>
          <tr>
            <td style="padding: 32px;">
              ${sandboxBannerHtml}
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 18px 32px; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #94a3b8;">
                © ${new Date().getFullYear()} Bystander Care. All rights reserved.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`.trim();

/**
 * Shared Resend email dispatcher with optional test bypass and sandbox fallback.
 */
export const dispatchResendEmail = async ({
  to,
  subject,
  bodyHtml,
  sandboxLabel = 'email',
  replyTo,
}) => {
  if (process.env.NODE_ENV === 'test') {
    return { success: true, id: 'test-mock-id', deliveredTo: to, targetEmail: to, isSandboxFallback: false };
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn(`[Email Service] RESEND_API_KEY not configured. Skipping ${sandboxLabel} dispatch.`);
    return { success: false, error: 'RESEND_API_KEY not configured' };
  }

  const from = getSenderAddress();
  const html = wrapEmailLayout({ title: subject, bodyHtml });
  const payload = {
    from,
    to: [to],
    subject,
    html,
  };
  if (replyTo) {
    payload.reply_to = replyTo;
  }

  try {
    const response = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error(`[Email Service Error] Failed to send ${sandboxLabel} via Resend:`, data);

      const isSandboxRestriction =
        data?.name === 'validation_error' &&
        typeof data?.message === 'string' &&
        data.message.includes('only send testing emails to your own email address');

      if (isSandboxRestriction) {
        const match = data.message.match(/\(([^)]+@[^)]+)\)/);
        const registeredOwnerEmail = match
          ? match[1]
          : (process.env.RESEND_DEV_FALLBACK_EMAIL || 'hexabrandingofficial@gmail.com');

        if (registeredOwnerEmail && registeredOwnerEmail.toLowerCase() !== String(to).toLowerCase()) {
          console.warn(
            `[Email Service Sandbox Mode] Resend cannot send directly to ${to} without a verified domain. Routing ${sandboxLabel} to registered test account: ${registeredOwnerEmail}`
          );

          const fallbackSubject = `${subject} (for ${to})`;
          const sandboxBannerHtml = `
            <div style="background-color: #fffbeb; border: 1px solid #fef3c7; border-radius: 8px; padding: 12px 16px; margin-bottom: 20px;">
              <p style="margin: 0; font-size: 12px; font-weight: 600; color: #92400e;">
                Sandbox Routing Notice: Intended recipient was <strong style="color: #78350f;">${escapeHtml(to)}</strong>
              </p>
            </div>
          `;
          const fallbackHtml = wrapEmailLayout({
            title: fallbackSubject,
            bodyHtml,
            sandboxBannerHtml,
          });

          try {
            const fbPayload = {
              from,
              to: [registeredOwnerEmail],
              subject: fallbackSubject,
              html: fallbackHtml,
            };
            if (replyTo) {
              fbPayload.reply_to = replyTo;
            }

            const fallbackResponse = await fetch(RESEND_API_URL, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(fbPayload),
            });

            const fallbackData = await fallbackResponse.json();
            if (fallbackResponse.ok) {
              return {
                success: true,
                id: fallbackData.id,
                deliveredTo: registeredOwnerEmail,
                targetEmail: to,
                isSandboxFallback: true,
              };
            }
          } catch (fbErr) {
            console.error('[Email Service Sandbox Fallback Error]', fbErr);
          }
        }
      }

      return {
        success: false,
        error: data?.message || 'Failed to dispatch email via Resend',
      };
    }

    return {
      success: true,
      id: data.id,
      deliveredTo: to,
      targetEmail: to,
      isSandboxFallback: false,
    };
  } catch (err) {
    console.error(`[Email Service Exception] Error sending ${sandboxLabel} via Resend:`, err);
    return {
      success: false,
      error: err.message,
    };
  }
};

/**
 * Sends a 6-digit OTP verification email via Resend.
 */
export const sendOtpEmail = async ({ to, otp, mode = 'verification' }) => {
  const actionText = mode === 'signup' ? 'complete your registration' : 'sign in to your account';
  const subject = `Your Bystander Verification Code: ${otp}`;
  const bodyHtml = `
    <h2 style="margin: 0 0 12px 0; font-size: 18px; font-weight: 600; color: #172b3a;">One-Time Verification Code</h2>
    <p style="margin: 0 0 24px 0; font-size: 14px; line-height: 1.6; color: #475569;">
      Use the verification code below to ${actionText}. This code is valid for <strong>10 minutes</strong>.
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin: 0 0 28px 0;">
      <tr>
        <td align="center" style="background-color: #f0fdfa; border: 2px dashed #0f766e; border-radius: 12px; padding: 20px;">
          <span style="font-family: 'Courier New', Courier, monospace; font-size: 34px; font-weight: 700; letter-spacing: 8px; color: #0f766e; display: inline-block;">
            ${escapeHtml(otp)}
          </span>
        </td>
      </tr>
    </table>
    <p style="margin: 0 0 16px 0; font-size: 13px; line-height: 1.5; color: #64748b;">
      <strong>Security Notice:</strong> Never share this code with anyone. Bystander staff will never ask for your verification code.
    </p>
    <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #94a3b8;">
      If you did not request this verification code, you can safely ignore this email.
    </p>
  `;

  return dispatchResendEmail({
    to,
    subject,
    bodyHtml,
    sandboxLabel: 'OTP email',
  });
};

/**
 * Sends a single-use password reset link email via Resend.
 */
export const sendPasswordResetEmail = async ({ to, fullName, resetUrl, expiresMinutes = 15 }) => {
  const safeName = escapeHtml(fullName || 'there');
  const safeUrl = escapeHtml(resetUrl);
  const subject = 'Reset your Bystander password';
  const bodyHtml = `
    <h2 style="margin: 0 0 12px 0; font-size: 18px; font-weight: 600; color: #172b3a;">Password Reset Request</h2>
    <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #475569;">
      Hi ${safeName}, we received a request to reset the password for your Bystander account.
    </p>
    <p style="margin: 0 0 24px 0; font-size: 14px; line-height: 1.6; color: #475569;">
      Click the button below to choose a new password. This link is valid for <strong>${expiresMinutes} minutes</strong> and works only once.
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin: 0 0 24px 0;">
      <tr>
        <td align="center">
          <a href="${safeUrl}" style="display: inline-block; background-color: #0f766e; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 13px 28px; border-radius: 10px;">
            Reset Password
          </a>
        </td>
      </tr>
    </table>
    <p style="margin: 0 0 12px 0; font-size: 12px; line-height: 1.5; color: #64748b;">
      If the button above doesn&apos;t work, copy and paste this link into your browser:
    </p>
    <p style="margin: 0 0 20px 0; font-size: 12px; line-height: 1.5; word-break: break-all; color: #0f766e;">
      ${safeUrl}
    </p>
    <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #94a3b8;">
      If you did not request a password reset, you can safely ignore this email — your password will not change.
    </p>
  `;

  return dispatchResendEmail({
    to,
    subject,
    bodyHtml,
    sandboxLabel: 'password reset email',
  });
};

/**
 * Sends a support team notification and customer receipt for a Contact Us enquiry.
 */
export const sendContactEnquiryEmails = async ({ enquiry }) => {
  const supportInbox =
    process.env.SUPPORT_EMAIL ||
    process.env.ADMIN_EMAIL ||
    process.env.RESEND_DEV_FALLBACK_EMAIL ||
    'support@bystander.in';

  const safeRef = escapeHtml(enquiry.referenceNumber);
  const safeName = escapeHtml(enquiry.name);
  const safeEmail = escapeHtml(enquiry.email);
  const safePhone = escapeHtml(enquiry.phone);
  const safeSubject = escapeHtml(enquiry.subject);
  const safeMessage = escapeHtml(enquiry.message).replace(/\n/g, '<br />');

  const supportBodyHtml = `
    <h2 style="margin: 0 0 12px 0; font-size: 18px; font-weight: 600; color: #172b3a;">New Contact Enquiry (${safeRef})</h2>
    <p style="margin: 0 0 20px 0; font-size: 14px; color: #475569;">
      A visitor submitted an enquiry through the Contact Us page.
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="8" style="border-collapse: collapse; margin-bottom: 20px; border: 1px solid #e2e8f0; border-radius: 8px;">
      <tr style="background-color: #f8fafc;">
        <td style="font-size: 12px; font-weight: 700; color: #64748b; width: 120px; border-bottom: 1px solid #e2e8f0;">Reference</td>
        <td style="font-size: 13px; font-weight: 600; color: #0f766e; border-bottom: 1px solid #e2e8f0;">${safeRef}</td>
      </tr>
      <tr>
        <td style="font-size: 12px; font-weight: 700; color: #64748b; border-bottom: 1px solid #e2e8f0;">Name</td>
        <td style="font-size: 13px; color: #172b3a; border-bottom: 1px solid #e2e8f0;">${safeName}</td>
      </tr>
      <tr style="background-color: #f8fafc;">
        <td style="font-size: 12px; font-weight: 700; color: #64748b; border-bottom: 1px solid #e2e8f0;">Email</td>
        <td style="font-size: 13px; color: #172b3a; border-bottom: 1px solid #e2e8f0;">${safeEmail}</td>
      </tr>
      <tr>
        <td style="font-size: 12px; font-weight: 700; color: #64748b; border-bottom: 1px solid #e2e8f0;">Phone</td>
        <td style="font-size: 13px; color: #172b3a; border-bottom: 1px solid #e2e8f0;">${safePhone}</td>
      </tr>
      <tr style="background-color: #f8fafc;">
        <td style="font-size: 12px; font-weight: 700; color: #64748b; border-bottom: 1px solid #e2e8f0;">Subject</td>
        <td style="font-size: 13px; font-weight: 600; color: #172b3a; border-bottom: 1px solid #e2e8f0;">${safeSubject}</td>
      </tr>
    </table>
    <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px;">
      <p style="margin: 0 0 6px 0; font-size: 11px; font-weight: 700; text-transform: uppercase; color: #64748b;">Message</p>
      <p style="margin: 0; font-size: 14px; line-height: 1.6; color: #172b3a;">${safeMessage}</p>
    </div>
  `;

  const supportResult = await dispatchResendEmail({
    to: supportInbox,
    subject: `[${enquiry.referenceNumber}] ${enquiry.subject} — ${enquiry.name}`,
    bodyHtml: supportBodyHtml,
    sandboxLabel: 'contact enquiry alert',
    replyTo: enquiry.email,
  });

  const receiptBodyHtml = `
    <h2 style="margin: 0 0 12px 0; font-size: 18px; font-weight: 600; color: #172b3a;">We received your enquiry</h2>
    <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #475569;">
      Hi ${safeName}, thank you for reaching out to Bystander regarding <strong>${safeSubject}</strong>.
    </p>
    <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.6; color: #475569;">
      Your enquiry reference number is <strong style="color: #0f766e;">${safeRef}</strong>. Our care team reviews messages every day and will respond to you within one working day.
    </p>
    <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #94a3b8;">
      For urgent booking assistance, call our care helpline at +91 22 4890 1100.
    </p>
  `;

  const receiptResult = await dispatchResendEmail({
    to: enquiry.email,
    subject: `We received your Bystander enquiry (${enquiry.referenceNumber})`,
    bodyHtml: receiptBodyHtml,
    sandboxLabel: 'contact confirmation receipt',
  });

  return {
    supportResult,
    receiptResult,
    emailDispatched: Boolean(supportResult?.success || receiptResult?.success),
    error: (!supportResult?.success && !receiptResult?.success)
      ? (supportResult?.error || receiptResult?.error || 'Email delivery failed')
      : '',
  };
};

const renderDetailRows = (rows) =>
  rows
    .filter((row) => row && row.value !== undefined && row.value !== null && String(row.value).trim() !== '')
    .map(
      (row, idx) => `
      <tr${idx % 2 === 0 ? ' style="background-color: #f8fafc;"' : ''}>
        <td style="font-size: 12px; font-weight: 700; color: #64748b; width: 140px; padding: 9px 12px; border-bottom: 1px solid #e2e8f0; vertical-align: top;">${escapeHtml(row.label)}</td>
        <td style="font-size: 13px; ${row.accent ? 'font-weight: 700; color: #0f766e;' : 'color: #172b3a;'} padding: 9px 12px; border-bottom: 1px solid #e2e8f0; vertical-align: top;">${escapeHtml(row.value)}</td>
      </tr>`,
    )
    .join('');

const formatBookingSchedule = (booking) => {
  const timeZone = booking?.timezone || 'Asia/Kolkata';
  const start = booking?.startDateTime ? new Date(booking.startDateTime) : null;
  const end = booking?.endDateTime ? new Date(booking.endDateTime) : null;

  if (!start || Number.isNaN(start.getTime())) {
    return 'Scheduled date pending';
  }

  try {
    const datePart = new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone,
    }).format(start);
    const startTime = new Intl.DateTimeFormat('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone,
    }).format(start);
    const endTime =
      end && !Number.isNaN(end.getTime())
        ? new Intl.DateTimeFormat('en-IN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
            timeZone,
          }).format(end)
        : '';
    return endTime ? `${datePart} · ${startTime} – ${endTime}` : `${datePart} · ${startTime}`;
  } catch {
    return start.toISOString();
  }
};

const formatBookingAddress = (location, { full = false } = {}) => {
  if (!location || typeof location !== 'object') return '';
  const parts = full
    ? [location.street, location.addressLine, location.area, location.city, location.district, location.state, location.pincode]
    : [location.addressLine, location.area, location.city];
  return [...new Set(parts.map((p) => String(p || '').trim()).filter(Boolean))].join(', ');
};

/**
 * Sends booking-linked confirmation emails to both the customer and the assigned caretaker
 * when a booking transitions to `confirmed` (Caretaker assigned).
 */
export const sendBookingLinkedEmails = async ({ booking, clientOrigin } = {}) => {
  if (!booking) {
    return { customerResult: null, caregiverResult: null };
  }

  const origin = String(clientOrigin || process.env.CLIENT_URL || 'http://localhost:5173')
    .trim()
    .replace(/\/$/, '');

  const bookingId = String(booking._id || booking.id || '');
  const bookingRef = String(booking.bookingCode || '').trim().toUpperCase()
    || (bookingId ? `BK-${bookingId.slice(-6).toUpperCase()}` : 'BK-CONFIRMED');
  const serviceName = booking.serviceName || booking.service?.name || 'Home Care Service';
  const careSetting = booking.location?.careSetting || 'Home Care';
  const scheduleLabel = formatBookingSchedule(booking);
  const hoursCount = Number(booking.totalHours || 0);
  const durationLabel = hoursCount > 0 ? `${hoursCount} hr${hoursCount === 1 ? '' : 's'}` : '';
  const hourlyRate = Number(booking.hourlyRate || booking.caregiver?.hourlyRate || 0);
  const totalAmount = Number(booking.totalAmount || 0);
  const pricingLabel =
    hourlyRate > 0 && totalAmount > 0
      ? `₹${hourlyRate}/hr · Total ₹${totalAmount}`
      : totalAmount > 0
        ? `₹${totalAmount}`
        : '';

  const customerObj = typeof booking.customer === 'object' && booking.customer ? booking.customer : {};
  const caregiverProfile = typeof booking.caregiver === 'object' && booking.caregiver ? booking.caregiver : {};
  const caregiverUserObj =
    (typeof caregiverProfile.user === 'object' && caregiverProfile.user) ||
    (typeof booking.caregiverUser === 'object' && booking.caregiverUser) ||
    {};

  const customerName = customerObj.fullName || customerObj.name || 'Valued Customer';
  const customerEmail = String(customerObj.email || '').trim();
  const customerPhone = customerObj.phone || 'Available in portal';

  const caregiverName = caregiverUserObj.fullName || caregiverProfile.name || 'Assigned Caretaker';
  const caregiverEmail = String(caregiverUserObj.email || '').trim();
  const caregiverPhone = caregiverUserObj.phone || 'Available in portal';
  const caregiverQualification = caregiverProfile.qualification || 'Verified Caretaker';
  const caregiverExp = caregiverProfile.experienceYears
    ? `${caregiverProfile.experienceYears} yrs experience`
    : '';
  const caregiverRating = caregiverProfile.rating ? `★ ${Number(caregiverProfile.rating).toFixed(1)}` : '';
  const caregiverCreds = [caregiverQualification, caregiverExp, caregiverRating].filter(Boolean).join(' · ');

  const patientName = booking.patientDetails?.name || 'Patient';
  const patientAge = booking.patientDetails?.age != null ? `${booking.patientDetails.age} yrs` : '';
  const patientLabel = [patientName, patientAge].filter(Boolean).join(', ');
  const specialInstructions = String(booking.patientDetails?.specialInstructions || '').trim();

  const tasks = [];

  if (customerEmail) {
    const customerRows = [
      { label: 'Booking ID', value: bookingRef, accent: true },
      { label: 'Assigned Caretaker', value: caregiverName, accent: true },
      { label: 'Credentials', value: caregiverCreds },
      { label: 'Caretaker Phone', value: caregiverPhone },
      { label: 'Service', value: `${serviceName} (${careSetting})` },
      { label: 'Date & Time', value: scheduleLabel },
      { label: 'Duration', value: durationLabel },
      { label: 'Patient', value: patientLabel },
      { label: 'Location', value: formatBookingAddress(booking.location) },
      { label: 'Rate & Total', value: pricingLabel },
    ];

    const customerSlug = bookingRef !== 'BK-CONFIRMED' ? bookingRef : bookingId;
    const customerUrl = `${origin}/customer/bookings/${customerSlug}`;
    const customerBodyHtml = `
      <h2 style="margin: 0 0 10px 0; font-size: 19px; font-weight: 700; color: #172b3a;">Caretaker Assigned & Booking Confirmed</h2>
      <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.6; color: #475569;">
        Hi ${escapeHtml(customerName)}, great news! <strong>${escapeHtml(caregiverName)}</strong> has been linked to your care request (<strong style="color: #0f766e;">${escapeHtml(bookingRef)}</strong>) and your booking is now confirmed.
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse; margin-bottom: 22px; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
        ${renderDetailRows(customerRows)}
      </table>
      <div style="background-color: #f0fdfa; border: 1px solid #99f6e4; border-radius: 10px; padding: 14px 16px; margin-bottom: 24px;">
        <p style="margin: 0 0 6px 0; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4px; color: #0f766e;">Next Steps</p>
        <p style="margin: 0; font-size: 13px; line-height: 1.55; color: #134e4a;">
          Share your <strong>6-digit Check-In OTP</strong> (from Your Visit Pass on Booking Details) with your caretaker when they arrive to begin the shift. Payment opens at the <strong>Payment settlement</strong> step once service starts.
        </p>
      </div>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
        <tr>
          <td align="center">
            <a href="${escapeHtml(customerUrl)}" style="display: inline-block; background-color: #0f766e; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 12px 26px; border-radius: 10px;">
              View Booking Details
            </a>
          </td>
        </tr>
      </table>
    `;

    tasks.push({
      key: 'customer',
      promise: dispatchResendEmail({
        to: customerEmail,
        subject: `Caretaker Assigned — Booking ${bookingRef} Confirmed`,
        bodyHtml: customerBodyHtml,
        sandboxLabel: 'customer booking-linked email',
      }),
    });
  }

  if (caregiverEmail) {
    const caregiverRows = [
      { label: 'Booking ID', value: bookingRef, accent: true },
      { label: 'Customer', value: customerName, accent: true },
      { label: 'Customer Phone', value: customerPhone },
      { label: 'Patient', value: patientLabel },
      { label: 'Service', value: `${serviceName} (${careSetting})` },
      { label: 'Date & Time', value: scheduleLabel },
      { label: 'Duration', value: durationLabel },
      { label: 'Service Address', value: formatBookingAddress(booking.location, { full: true }) },
      { label: 'Shift Rate & Value', value: pricingLabel },
      { label: 'Care Instructions', value: specialInstructions },
    ];

    const caregiverUrl = `${origin}/caregiver/bookings`;
    const caregiverBodyHtml = `
      <h2 style="margin: 0 0 10px 0; font-size: 19px; font-weight: 700; color: #172b3a;">Shift Confirmed & Assigned to You</h2>
      <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.6; color: #475569;">
        Hi ${escapeHtml(caregiverName)}, you are confirmed for care booking <strong style="color: #0f766e;">${escapeHtml(bookingRef)}</strong> with <strong>${escapeHtml(customerName)}</strong>. Full contact and visit details are unlocked below.
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse; margin-bottom: 22px; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
        ${renderDetailRows(caregiverRows)}
      </table>
      <div style="background-color: #f0fdfa; border: 1px solid #99f6e4; border-radius: 10px; padding: 14px 16px; margin-bottom: 24px;">
        <p style="margin: 0 0 6px 0; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4px; color: #0f766e;">Shift Check-In & Check-Out</p>
        <p style="margin: 0; font-size: 13px; line-height: 1.55; color: #134e4a;">
          Arrive on schedule and enter the customer&apos;s <strong>6-digit Check-In OTP</strong> to start the shift. Complete the <strong>Check-Out OTP</strong> at the end of the shift after customer payment settlement.
        </p>
      </div>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
        <tr>
          <td align="center">
            <a href="${escapeHtml(caregiverUrl)}" style="display: inline-block; background-color: #0f766e; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 12px 26px; border-radius: 10px;">
              View My Bookings
            </a>
          </td>
        </tr>
      </table>
    `;

    tasks.push({
      key: 'caregiver',
      promise: dispatchResendEmail({
        to: caregiverEmail,
        subject: `Shift Confirmed — Booking ${bookingRef} Assigned to You`,
        bodyHtml: caregiverBodyHtml,
        sandboxLabel: 'caretaker booking-linked email',
      }),
    });
  }

  const settled = await Promise.allSettled(tasks.map((t) => t.promise));
  const results = { customerResult: null, caregiverResult: null };
  tasks.forEach((t, idx) => {
    const outcome = settled[idx];
    const value = outcome.status === 'fulfilled'
      ? outcome.value
      : { success: false, error: outcome.reason?.message || 'Dispatch failed' };
    if (t.key === 'customer') results.customerResult = value;
    if (t.key === 'caregiver') results.caregiverResult = value;
  });

  return results;
};
