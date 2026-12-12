import { api, localTime, money, reference, rpc } from './booking-api.js';
import { changeOverviewMonth, refreshOverview, resetOverview } from './admin-overview.js';

const field = (id) => document.getElementById(id);
const login = field('login');
const workspace = field('workspace');
const logout = field('logout');
const list = field('bookings');
const status = field('owner-status');
let token = '';
let offset = 0;
let busy = false;
let hasNext = false;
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
  list.replaceChildren();
  resetOverview();
  login.hidden = false;
  logout.hidden = true;
  workspace.hidden = true;
  say(message);
}

function renderBooking(booking) {
  const card = document.createElement('article');
  card.className = 'owner-card reservation';
  const header = document.createElement('div');
  header.className = 'owner-toolbar';
  card.append(header);
  const isBlock = booking.kind === 'block';
  const title = booking.cabin.toUpperCase() + ' · ' + (isBlock ? 'Owner block' : booking.guest_name);
  write(header, 'h3', title);
  write(header, 'span', booking.status, 'booking-state ' + booking.status);
  write(card, 'p', localTime(booking.starts_at) + ' → ' + localTime(booking.ends_at));
  if (!isBlock) {
    write(card, 'p', reference(booking.id) + ' · ' + booking.guests + ' guests · ' + money(booking.amount) +
      (booking.payment_confirmed_at ? ' · Whish payment recorded' : ''));
    write(card, 'p', [booking.email, booking.phone].filter(Boolean).join(' · '));
  }
  if (booking.notes) write(card, 'p', booking.notes, 'reservation-note');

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
    action(isBlock ? 'Release block' : 'Cancel booking', 'cancel', 'Release this slot for other bookings?', 'outline');
  }
  list.append(card);
}

async function refresh() {
  let bookings = await rpc('owner_list', { page_offset: offset }, token);
  if (!bookings.length && offset > 0) {
    offset -= pageSize;
    bookings = await rpc('owner_list', { page_offset: offset }, token);
  }
  list.replaceChildren();
  if (!bookings.length) write(list, 'p', 'No booking requests yet.', 'owner-card');
  bookings.forEach(renderBooking);
  hasNext = bookings.length === pageSize;
  field('page-label').textContent = 'Page ' + (offset / pageSize + 1);
}

async function refreshWorkspace() {
  await refresh();
  await refreshOverview(token);
}

async function run(message, operation) {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll('button')].filter(button => !button.disabled);
  controls.forEach(button => { button.disabled = true; });
  say(message);
  try {
    await operation();
  } catch (error) {
    if (error.status === 401 || error.status === 403) signOut();
    say(error.message, 'error');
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

field('refresh').addEventListener('click', () => run('Refreshing…', async () => {
  await refreshWorkspace();
  say('');
}));

for (const [id, direction] of [['calendar-prev', -1], ['calendar-next', 1], ['calendar-today', 0]]) {
  field(id).addEventListener('click', () => run('Loading month…', async () => {
    changeOverviewMonth(direction);
    await refreshOverview(token);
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
