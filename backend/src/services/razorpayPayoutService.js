/**
 * RazorpayX Payout Service
 * Integrates with RazorpayX Contacts, Fund Accounts, and Payout APIs
 * for direct caretaker bank account / UPI disbursals upon admin approval.
 *
 * Strictly fails closed on missing credentials, missing caregiver bank details,
 * or gateway errors — never fabricates fake cont_sim_/fa_sim_/pout_test_ IDs or UTRs.
 */

const makeGatewayError = (message, statusCode = 502, name = 'PayoutGatewayError') => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.name = name;
  return err;
};

const getAuthHeader = () => {
  const key = (process.env.RAZORPAY_KEY_ID || '').trim();
  const secret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (!key || !secret || key.includes('placeholder') || key.includes('sandbox')) {
    throw makeGatewayError(
      'Razorpay API credentials are missing or invalid in server environment.',
      503,
      'ConfigurationError',
    );
  }
  return `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`;
};

const getRazorpayXAccountNumber = () => {
  const accountNumber = (process.env.RAZORPAYX_ACCOUNT_NUMBER || '').trim();
  if (!accountNumber) {
    throw makeGatewayError(
      'RazorpayX source account (RAZORPAYX_ACCOUNT_NUMBER) is not configured. Confirm manual bank/UPI transfer with a real UTR instead.',
      503,
      'ConfigurationError',
    );
  }
  return accountNumber;
};

/**
 * Creates a RazorpayX Contact for a caregiver.
 */
export const createRazorpayContact = async ({ name, email, phone }) => {
  const auth = getAuthHeader();
  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  if (cleanPhone.length < 10) {
    throw makeGatewayError('A valid 10-digit caregiver phone number is required for RazorpayX payout.', 400, 'ValidationError');
  }

  const response = await fetch('https://api.razorpay.com/v1/contacts', {
    method: 'POST',
    headers: {
      Authorization: auth,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: (name || 'Caretaker').trim(),
      email: (email || '').trim() || undefined,
      contact: cleanPhone,
      type: 'vendor',
      reference_id: `cg-${cleanPhone}`,
      notes: {
        platform: 'Bystander Care',
      },
    }),
  });

  const data = await response.json();
  if (response.ok && data?.id) {
    return data;
  }

  throw makeGatewayError(
    `RazorpayX contact creation failed: ${data?.error?.description || `HTTP ${response.status}`}`,
    502,
  );
};

/**
 * Creates a RazorpayX Fund Account (Bank Account or UPI / VPA) for a contact.
 */
export const createRazorpayFundAccount = async ({ contactId, bankDetails }) => {
  const auth = getAuthHeader();
  const upiId = (bankDetails?.upiId || '').trim();
  const accountNumber = (bankDetails?.accountNumber || '').trim();
  const ifsc = (bankDetails?.ifsc || '').trim().toUpperCase();

  const hasUpi = Boolean(upiId && upiId.includes('@'));
  const hasBank = Boolean(accountNumber && ifsc);

  if (!hasUpi && !hasBank) {
    throw makeGatewayError(
      'Caregiver bank account (account number + IFSC) or UPI ID is missing. Update profile bank details before disbursing.',
      400,
      'ValidationError',
    );
  }

  let body = null;
  let mode = 'IMPS';

  if (hasUpi) {
    mode = 'UPI';
    body = {
      contact_id: contactId,
      account_type: 'vpa',
      vpa: {
        address: upiId,
      },
    };
  } else {
    mode = 'IMPS';
    body = {
      contact_id: contactId,
      account_type: 'bank_account',
      bank_account: {
        name: (bankDetails?.holderName || 'Caretaker').trim(),
        ifsc,
        account_number: accountNumber,
      },
    };
  }

  const response = await fetch('https://api.razorpay.com/v1/fund_accounts', {
    method: 'POST',
    headers: {
      Authorization: auth,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const data = await response.json();
  if (response.ok && data?.id) {
    return { fundAccount: data, mode };
  }

  throw makeGatewayError(
    `RazorpayX fund account creation failed: ${data?.error?.description || `HTTP ${response.status}`}`,
    502,
  );
};

/**
 * Executes a RazorpayX Payout to disburse approved earnings directly to a caretaker.
 * Never returns simulated/fake success if the gateway fails.
 */
export const executeRazorpayPayout = async ({
  caregiverUser,
  caregiverProfile,
  amount,
  payoutNumber,
  notes,
}) => {
  const bankDetails = caregiverProfile?.bank || {};
  const upiId = (bankDetails.upiId || '').trim();
  const accountNumber = (bankDetails.accountNumber || '').trim();
  const ifsc = (bankDetails.ifsc || '').trim().toUpperCase();
  const recipientName = (bankDetails.holderName || caregiverUser?.fullName || '').trim();
  const recipientPhone = caregiverUser?.phone || '';
  const recipientEmail = caregiverUser?.email || '';

  if (!upiId.includes('@') && (!accountNumber || !ifsc)) {
    throw makeGatewayError(
      'Caregiver bank account or UPI details are missing. Cannot disburse payout.',
      400,
      'ValidationError',
    );
  }

  const sourceAccountNumber = getRazorpayXAccountNumber();
  const auth = getAuthHeader();
  const amountInPaise = Math.round(Number(amount || 0) * 100);
  if (!Number.isFinite(amountInPaise) || amountInPaise <= 0) {
    throw makeGatewayError('A valid positive payout amount is required.', 400, 'ValidationError');
  }

  // 1. Create / Ensure Contact in RazorpayX
  const contact = await createRazorpayContact({
    name: recipientName || 'Caretaker',
    email: recipientEmail,
    phone: recipientPhone,
  });

  // 2. Create Fund Account (Bank Account or UPI) in RazorpayX
  const { fundAccount, mode } = await createRazorpayFundAccount({
    contactId: contact.id,
    bankDetails: {
      holderName: recipientName || 'Caretaker',
      accountNumber,
      ifsc,
      upiId,
    },
  });

  // 3. Execute Payout via RazorpayX Payouts API
  const payoutPayload = {
    account_number: sourceAccountNumber,
    fund_account_id: fundAccount.id,
    amount: amountInPaise,
    currency: 'INR',
    mode,
    purpose: 'payout',
    queue_if_low_balance: false,
    reference_id: payoutNumber || `PO-${Date.now()}`,
    narration: 'Bystander Shift Disbursal',
    notes: {
      payoutNumber: payoutNumber || '',
      auditNote: notes || 'Approved by Admin',
    },
  };

  let data;
  try {
    const response = await fetch('https://api.razorpay.com/v1/payouts', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'Content-Type': 'application/json',
        'X-Payout-Idempotency': payoutNumber || `idemp-${Date.now()}`,
      },
      body: JSON.stringify(payoutPayload),
    });

    data = await response.json();
    if (!response.ok || !data?.id) {
      throw makeGatewayError(
        `RazorpayX payout failed: ${data?.error?.description || `HTTP ${response.status}`}`,
        502,
      );
    }
  } catch (err) {
    if (err.statusCode) throw err;
    throw makeGatewayError(`RazorpayX payout request failed: ${err.message}`, 502);
  }

  const rawGatewayStatus = String(data.status || '').toLowerCase();
  if (['rejected', 'cancelled', 'failed', 'reversed'].includes(rawGatewayStatus)) {
    throw makeGatewayError(
      `RazorpayX payout was ${rawGatewayStatus}: ${data?.status_details?.description || data?.failure_reason || 'Transfer declined by bank/gateway'}`,
      502,
    );
  }

  const disbursalStatus = rawGatewayStatus === 'processed' ? 'settled' : 'processing';
  const disbursalMethod =
    mode === 'UPI'
      ? `RazorpayX UPI (${upiId})`
      : `RazorpayX IMPS (${accountNumber ? '•••• ' + accountNumber.slice(-4) : 'Bank Transfer'})`;

  return {
    success: true,
    gatewayPayoutId: data.id,
    fundAccountId: fundAccount.id,
    contactId: contact.id,
    utr: data.utr || null,
    mode,
    disbursalMethod,
    status: disbursalStatus,
    recipientDetails: {
      name: recipientName,
      accountNumber,
      ifsc,
      upiId,
    },
  };
};

export default {
  createRazorpayContact,
  createRazorpayFundAccount,
  executeRazorpayPayout,
};

