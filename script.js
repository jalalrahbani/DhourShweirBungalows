import { cabins, extraGuestCount, extraGuestFee, localTime, money, reference, rpc, whatsapp, zone } from './booking-api.js?v=extra-guests-1';

const field = (id) => document.getElementById(id);
const form = field('bookingForm');
const submit = form.querySelector('[type="submit"]');
const check = field('checkAvailability');
const status = field('formStatus');
let request = null;

function showStatus(message, state = '', link) {
  status.className = ['form-status', state].filter(Boolean).join(' ');
  status.textContent = message;
  if (link) {
    const anchor = document.createElement('a');
    anchor.href = link;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.textContent = 'Continue on WhatsApp';
    status.append(' ', anchor);
  }
}

function stayFields() {
  const dayUse = field('bookingType').value === 'day-use';
  return {
    cabin_id: field('bungalow').value,
    booking_kind: dayUse ? 'day-use' : 'overnight',
    start_date: field(dayUse ? 'dayUseDate' : 'checkInDate').value,
    end_date: dayUse ? null : field('checkOutDate').value,
    arrival: field(dayUse ? 'preferredStartTime' : 'overnightArrival').value
  };
}

function updateSummary() {
  const stay = stayFields();
  const cabin = cabins[stay.cabin_id];
  const dayUse = stay.booking_kind === 'day-use';
  for (const [section, active] of [['overnightFields', !dayUse], ['dayUseFields', dayUse]]) {
    field(section).classList.toggle('hidden', !active);
    field(section).querySelectorAll('input').forEach(input => {
      input.required = active;
      input.disabled = !active;
    });
  }
  const guests = Number(field('guests').value);
  const extras = extraGuestCount(cabin, guests);
  const aboveOnlineCapacity = guests > cabin.capacity;
  field('guestPolicy').textContent = cabin.name.split(' – ')[0] + ' includes up to ' + cabin.includedGuests +
    ' guests. Each extra guest is ' + money(extraGuestFee) + ', subject to approval.';
  field('largePartyLink').classList.toggle('hidden', !aboveOnlineCapacity);
  field('largePartyLink').href = partyLink(stay, guests);
  if (aboveOnlineCapacity) field('guestPolicy').textContent += ' Please ask us before booking this group.';
  const days = (Date.parse(stay.end_date) - Date.parse(stay.start_date)) / 86400000;
  const count = dayUse ? 1 : Math.max(1, Number.isFinite(days) ? days : 1);
  field('estimatedTotal').textContent = money(cabin[stay.booking_kind] * count + extraGuestFee * extras);
  field('summaryText').textContent = cabin.name + ' · ' +
    (dayUse ? '8-hour day use' : count + (count === 1 ? ' × 24-hour stay' : ' × 24-hour periods')) +
    (extras ? ' · ' + extras + (extras === 1 ? ' extra guest' : ' extra guests') + ' × ' + money(extraGuestFee) : '');
}

function partyLink(stay, guests) {
  const dates = stay.start_date ? ' on ' + stay.start_date + (stay.end_date ? ' to ' + stay.end_date : '') : '';
  return whatsapp + '?text=' + encodeURIComponent('Hello, can you accommodate ' + guests +
    ' guests at ' + cabins[stay.cabin_id].name + dates + '?');
}

function checkParty(stay, guests) {
  if (!Number.isSafeInteger(guests) || guests < 1) throw new Error('Enter a valid number of guests.');
  if (guests <= cabins[stay.cabin_id].capacity) return true;
  showStatus('Please confirm your group size with us on WhatsApp before booking.', 'error', partyLink(stay, guests));
  return false;
}

function requireDates(stay) {
  if (!stay.start_date || !stay.arrival || (stay.booking_kind === 'overnight' && !stay.end_date)) {
    throw new Error('Choose your dates and arrival time first.');
  }
  if (stay.end_date && stay.end_date <= stay.start_date) {
    throw new Error('Check-out must be after check-in.');
  }
}

async function withBookingStatus(message, operation) {
  check.disabled = submit.disabled = true;
  showStatus(message);
  try {
    await operation();
  } catch (error) {
    showStatus(error.message, 'error', error.status >= 500 || /WhatsApp/i.test(error.message) ? whatsapp : null);
  } finally {
    check.disabled = submit.disabled = false;
  }
}

check.addEventListener('click', () => {
  withBookingStatus('Checking your selected time…', async () => {
    const stay = stayFields();
    const party_size = Number(field('guests').value);
    if (!checkParty(stay, party_size)) return;
    requireDates(stay);
    const [quote] = await rpc('quote_for_party', { ...stay, party_size });
    if (JSON.stringify(stay) !== JSON.stringify(stayFields()) || party_size !== Number(field('guests').value)) {
      showStatus('Your selection changed. Check your new dates.');
      return;
    }
    if (!quote.available) {
      showStatus('That time is unavailable. Choose a different time or bungalow.', 'error');
      return;
    }
    field('estimatedTotal').textContent = money(quote.total);
    showStatus('Available from ' + localTime(quote.starts_at) + ' to ' + localTime(quote.ends_at) + '.', 'success');
  });
});

form.addEventListener('submit', event => {
  event.preventDefault();
  withBookingStatus('Saving your request…', async () => {
    const stay = stayFields();
    const guests = Number(field('guests').value);
    if (!checkParty(stay, guests)) return;
    requireDates(stay);
    const body = {
      ...stay,
      name: field('guestName').value.trim(),
      contact_email: field('email').value.trim(),
      contact_phone: field('phone').value.trim(),
      party_size: guests,
      guest_notes: field('notes').value.trim()
    };
    if (!body.contact_email && !body.contact_phone) throw new Error('Enter a WhatsApp number or email.');
    const payload = JSON.stringify(body);
    if (request?.payload !== payload) request = { payload, id: crypto.randomUUID() };
    const saved = await rpc('submit', { request_id: request.id, ...body });
    const label = reference(saved.id);
    const link = whatsapp + '?text=' + encodeURIComponent('Hello, I’d like to follow up on bungalow request ' + label + '.');
    const currentFields = { ...stayFields(), name: field('guestName').value.trim(),
      contact_email: field('email').value.trim(), contact_phone: field('phone').value.trim(),
      party_size: Number(field('guests').value), guest_notes: field('notes').value.trim() };
    if (JSON.stringify(currentFields) === payload) {
      form.reset();
      field('bungalow').value = stay.cabin_id;
      updateSummary();
    }
    request = null;
    showStatus('Request ' + label + ' saved for ' + money(saved.total) + '. Please wait for confirmation before paying.', 'success', link);
  });
});

form.addEventListener('input', () => {
  updateSummary();
  if (!submit.disabled) showStatus('');
});

const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone, dateStyle: 'short' }).format(new Date());
['checkInDate', 'checkOutDate', 'dayUseDate'].forEach(id => { field(id).min = today; });
updateSummary();

const sharedAmenities = document.querySelectorAll('#shared-amenity-list > li');
document.querySelectorAll('[data-shared-amenities]').forEach(list => {
  list.replaceChildren(...Array.from(sharedAmenities, amenity => amenity.cloneNode(true)));
});

document.querySelectorAll('[data-bungalow]').forEach(button => {
  button.addEventListener('click', () => {
    field('bungalow').value = button.dataset.bungalow;
    updateSummary();
    showStatus('');
    field('booking').scrollIntoView();
    field('bungalow').focus({ preventScroll: true });
  });
});

const menuButton = document.querySelector('.mobile-menu-button');
const menu = document.querySelector('.nav-links');
function showMenu(open) {
  menu.classList.toggle('open', open);
  menuButton.setAttribute('aria-expanded', String(open));
  menuButton.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
}
menuButton.addEventListener('click', () => showMenu(!menu.classList.contains('open')));
menu.querySelectorAll('a').forEach(link => link.addEventListener('click', () => showMenu(false)));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu.classList.contains('open')) {
    showMenu(false);
    menuButton.focus();
  }
});
