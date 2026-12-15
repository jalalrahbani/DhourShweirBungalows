import { configuration } from './booking-config.js';

export const zone = 'Asia/Beirut';
export const whatsapp = 'https://wa.me/9613868418';

export const extraGuestFee = 25;

export const cabins = {
  b1: { name: 'B1 – Cozy & Intimate', overnight: 100, 'day-use': 70, includedGuests: 2, capacity: 2 },
  b2: { name: 'B2 – Family-friendly Comfort', overnight: 150, 'day-use': 110, includedGuests: 4, capacity: 4 },
  b3: { name: 'B3 – Spacious Luxury', overnight: 200, 'day-use': 150, includedGuests: 4, capacity: 6 }
};

export function extraGuestCount(cabin, guests) {
  return Number.isSafeInteger(guests) && guests > 0 ? Math.max(0, guests - cabin.includedGuests) : 0;
}

export class BookingError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(path, body, accessToken, method = 'POST') {
  const { url, publishableKey } = configuration;
  if (!url || !publishableKey) {
    throw new BookingError('Online booking is temporarily unavailable. Please contact us on WhatsApp.', 503);
  }

  let response;
  try {
    response = await fetch(new URL(path, url), {
      method,
      headers: {
        apikey: publishableKey,
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {})
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000)
    });
  } catch {
    throw new BookingError('We couldn’t reach online booking. Try again or contact us on WhatsApp.', 503);
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status >= 500 || response.status === 402 || response.status === 429) {
      throw new BookingError('Online booking is temporarily unavailable. Please try again or use WhatsApp.', response.status);
    }
    const message = path.startsWith('/auth/')
      ? data?.msg || data?.message || 'Sign-in failed. Check your email and password.'
      : ['22023', '23P01', '42501'].includes(data?.code)
        ? data.message
        : 'The request could not be completed. Please try again.';
    throw new BookingError(message, response.status);
  }
  return data;
}

export function rpc(name, body, accessToken) {
  return api('/rest/v1/rpc/booking_' + name, body, accessToken);
}

export function money(amount) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0
  }).format(amount);
}

export function localTime(instant) {
  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: zone
  }).format(new Date(instant));
}

export function reference(id) {
  return 'DSB-' + id.slice(0, 13).replace('-', '').toUpperCase();
}
