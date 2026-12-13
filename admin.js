import { api, cabins, localTime, money, reference, rpc } from './booking-api.js';
import { changeOverviewMonth, refreshOverview, resetOverview, selectOverviewDate, stepOverviewDay } from './admin-overview.js';

const field = (id) => document.getElementById(id);
const login = field('login');
const workspace = field('workspace');
const logout = field('logout');
const list = field('bookings');
const status = field('owner-status');
const phoneForm = field('phone-booking');
const cancelDialog = field('cancel-dialog');
const cancelForm = field('cancel-booking');
let token = '';
let offset = 0;
let busy = false;
let hasNext = false;
let phoneRequest = null;
let bookingToCancel = '';
const pageSize = 25;

function say(message, state = '') {
  status.textContent = message;
  status.className = 'form-status ' + state;
}

function write(parent, tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  parent.append(element);
  return element;
}

function signOut(message = '') {
  token = '';
  offset = 0;
  hasNext = false;
  phoneRequest = null;
  phoneForm.reset();
  syncPhoneCapacity();
  field('phone-status').textContent = '';
  cancelDialog.close();
  list.replaceChildren();
  resetOverview();
  login.hidden = false;
  logout.hidden = true;
  workspace.hidden = true;
  say(message);
}

function renderBooking(booking, container) {
  const card = document.createElement('article');
  card.className = 'owner-card reservation';
  const header = document.createElement('div');
  header.className = 'owner-toolbar';
  card.append(header);
  const isBlock = booking.kind === 'block';
  const title = booking.cabin.toUpperCase() + ' · ' + (isBlock ? 'Owner block' : booking.guest_name);
  write(header, 'h3', title);
  write(header, 'span', isBlock && booking.status === 'confirmed' ? 'Owner block' : booking.status, 'booking-state ' + booking.status);
  write(card, 'p', localTime(booking.starts_at) + ' → ' + localTime(booking.ends_at));
  if (!isBlock) {
    const source = booking.booking_source === 'phone' ? 'Phone booking' : 'Website';
    write(card, 'p', reference(booking.id) + ' · ' + source + ' · ' + booking.guests + ' guests · ' + money(booking.amount) +
      (booking.payment_confirmed_at ? ' · Whish payment recorded' : ''));
    const contact = [booking.email, booking.phone].filter(Boolean).join(' · ');
    if (contact) write(card, 'p', contact);
  }
  if (booking.notes) write(card, 'p', booking.notes, 'reservation-note');
  if (booking.cancellation_reason) {
    write(card, 'p', 'Cancellation reason · ' + booking.cancellation_reason, 'reservation-note');
  }

  const actions = document.createElement('div');
  actions.className = 'booking-actions';
  card.append(actions);
  function action(label, event, prompt, className) {
    const button = write(actions, 'button', label, 'button ' + className);
    button.type = 'button';
    button.addEventListener('click', () => {
      if (busy || !window.confirm(prompt)) return;
      run('Saving…', async () => {
        await rpc('owner_action', { booking_id: booking.id, action: event }, token);
        await refreshWorkspace();
        say('Booking updated.', 'success');
      });
    });
  }

  if (booking.status === 'pending') {
    action('Confirm Whish payment', 'confirm', 'Have you received the full Whish payment for this booking?', 'primary');
    action('Decline request', 'decline', 'Decline this booking request?', 'outline');
  } else if (booking.status === 'confirmed') {
    if (isBlock) {
      action('Release block', 'cancel', 'Release this slot for other bookings?', 'outline');
    } else {
      const button = write(actions, 'button', 'Cancel booking', 'button outline');
      button.type = 'button';
      button.addEventListener('click', () => {
        if (busy) return;
        bookingToCancel = booking.id;
        field('cancel-description').textContent = title + ' · ' + localTime(booking.starts_at);
        cancelForm.reset();
        field('cancel-status').textContent = '';
        cancelDialog.showModal();
      });
    }
  }
  container.append(card);
}

async function refresh() {
  let bookings = await rpc('owner_list', { page_offset: offset }, token);
  if (!bookings.length && offset > 0) {
    offset -= pageSize;
    bookings = await rpc('owner_list', { page_offset: offset }, token);
  }
  list.replaceChildren();
  if (!bookings.length) write(list, 'p', 'No booking requests yet.', 'owner-card');
  bookings.forEach(booking => renderBooking(booking, list));
  hasNext = bookings.length === pageSize;
  field('page-label').textContent = 'Page ' + (offset / pageSize + 1);
}

async function refreshWorkspace() {
  await refresh();
  await refreshOverview(token, renderBooking);
}

async function run(message, operation, localStatus = status) {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll('button')].filter(button => !button.disabled);
  controls.forEach(button => { button.disabled = true; });
  if (localStatus === status) say(message);
  else localStatus.textContent = message;
  try {
    await operation();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      signOut(error.message);
    } else if (localStatus === status) {
      say(error.message, 'error');
    } else {
      localStatus.textContent = error.message;
    }
  } finally {
    controls.filter(button => !['previous', 'next'].includes(button.id)).forEach(button => { button.disabled = false; });
    field('previous').disabled = offset === 0;
    field('next').disabled = !hasNext;
    busy = false;
  }
}

login.addEventListener('submit', event => {
  event.preventDefault();
  run('Signing in…', async () => {
    const session = await api('/auth/v1/token?grant_type=password', {
      email: field('owner-email').value.trim(),
      password: field('owner-password').value
    });
    field('owner-password').value = '';
    try {
      token = session.access_token;
      await refreshWorkspace();
    } catch (error) {
      signOut();
      throw error;
    }
    login.hidden = true;
    logout.hidden = false;
    workspace.hidden = false;
    say('');
  });
});

logout.addEventListener('click', () => {
  run('Signing out…', async () => {
    try {
      await api('/auth/v1/logout?scope=local', {}, token);
    } finally {
      signOut();
    }
  });
});

field('block').addEventListener('submit', event => {
  event.preventDefault();
  run('Saving the block…', async () => {
    await rpc('owner_block', {
      cabin_id: field('block-cabin').value,
      starts_at: field('block-start').value,
      ends_at: field('block-end').value,
      reason: field('block-reason').value.trim()
    }, token);
    event.target.reset();
    await refreshWorkspace();
    say('The bungalow is blocked for that time.', 'success');
  });
});

function syncPhoneCapacity() {
  field('phone-guests').max = cabins[field('phone-bungalow').value].capacity;
}

field('phone-bungalow').addEventListener('change', syncPhoneCapacity);
phoneForm.addEventListener('submit', event => {
  event.preventDefault();
  const phoneStatus = field('phone-status');
  run('Saving the phone booking…', async () => {
    const payload = Object.fromEntries(new FormData(phoneForm));
    payload.party_size = Number(payload.party_size);
    payload.agreed_total = Number(payload.agreed_total);
    const key = JSON.stringify(payload);
    if (phoneRequest?.key !== key) phoneRequest = { key, id: crypto.randomUUID() };
    const id = await rpc('owner_phone_booking', { request_id: phoneRequest.id, ...payload }, token);
    phoneRequest = null;
    phoneForm.reset();
    syncPhoneCapacity();
    selectOverviewDate(payload.starts_at.slice(0, 10));
    await refreshWorkspace();
    phoneStatus.textContent = 'Phone booking ' + reference(id) + ' saved and confirmed.';
  }, phoneStatus);
});

field('cancel-back').addEventListener('click', () => cancelDialog.close());
cancelDialog.addEventListener('cancel', event => {
  if (busy) event.preventDefault();
});
cancelForm.addEventListener('submit', event => {
  event.preventDefault();
  const reason = field('cancel-reason').value.trim();
  const cancelStatus = field('cancel-status');
  if (!reason) {
    cancelStatus.textContent = 'Enter a cancellation reason.';
    return;
  }
  run('Cancelling the booking…', async () => {
    await rpc('owner_cancel', { booking_id: bookingToCancel, reason }, token);
    cancelDialog.close();
    await refreshWorkspace();
    say('Booking cancelled. The dates are released and the reason is in the monthly report.', 'success');
  }, cancelStatus);
});

field('refresh').addEventListener('click', () => run('Refreshing…', async () => {
  await refreshWorkspace();
  say('');
}));

for (const [id, direction] of [['calendar-prev', -1], ['calendar-next', 1], ['calendar-today', 0]]) {
  field(id).addEventListener('click', () => run('Loading month…', async () => {
    changeOverviewMonth(direction);
    await refreshOverview(token, renderBooking);
    say('');
  }));
}

for (const [id, direction] of [['day-prev', -1], ['day-next', 1]]) {
  field(id).addEventListener('click', () => run('Loading day…', async () => {
    await stepOverviewDay(direction, token);
    say('');
  }));
}

for (const [id, direction] of [['previous', -1], ['next', 1]]) {
  field(id).addEventListener('click', () => run('Loading…', async () => {
    const priorOffset = offset;
    offset += direction * pageSize;
    try {
      await refresh();
      say('');
    } catch (error) {
      offset = priorOffset;
      throw error;
    }
  }));
}
