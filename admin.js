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
  clearEditor();
  downloads.open = false;
  exportStatus.textContent = '';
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

  if (!isBlock) {
    const edit = write(actions, 'button', 'Edit guest details', 'button outline');
    edit.type = 'button';
    edit.onclick = () => editGuest(booking);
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

// Guest corrections never change the reservation slot, agreed total or payment.
const editor = document.createElement('dialog');
editor.className = 'owner-card cancel-dialog';
editor.setAttribute('aria-labelledby','edit-heading');
editor.innerHTML = `<form class="booking-form" autocomplete="off">
  <h2 id="edit-heading">Edit guest details</h2>
  <p id="edit-summary"></p>
  <label class="form-row">Guest name<input name="guest_name" required minlength="2" maxlength="100"></label>
  <label class="form-row">Guests<input name="guests" required type="number" min="1"></label>
  <p>Changing the guest count keeps the agreed total and payment unchanged.</p>
  <label class="form-row">Email<input name="email" type="email" maxlength="254"></label>
  <label class="form-row">Phone<input name="phone" type="tel" maxlength="32" placeholder="+961…"></label>
  <label class="form-row">Notes<textarea name="notes" maxlength="800" rows="2"></textarea></label>
  <fieldset><legend>Permission for offers</legend>
    <p>Check only with explicit permission. Changes apply across bookings for the same address or number. Uncheck before saving to opt out.</p>
    <label><input type="checkbox" name="email_ok" style="width:auto"> Email</label>
    <label><input type="checkbox" name="phone_ok" style="width:auto"> WhatsApp</label>
    <p>New contact details do not inherit permission. Existing permissions for other contacts stay unchanged.</p>
  </fieldset>
  <p class="form-status" role="status" id="edit-status"></p>
  <div class="booking-actions"><button type="button" class="button outline">Discard</button>
  <button type="submit" class="button primary">Save changes</button></div>
</form>`;
document.body.append(editor);
const editForm = editor.querySelector('form');
const inputs = editForm.elements;
let editing;
function clearEditor() {
  editor.close();
  editForm.reset();
  editing = null;
  field('edit-summary').textContent = '';
  field('edit-status').textContent = '';
}
editor.querySelector('button').onclick = clearEditor;
editor.oncancel = event => {
  event.preventDefault();
  if (!busy) clearEditor();
};
for (const key of ['email','phone']) {
  inputs[key].oninput = () => {
    inputs[key + '_ok'].checked = false;
  };
}
function editGuest(booking) {
  run('Loading guest details…', async () => {
    const data = await rpc('owner_details', {p_id: booking.id}, token);
    editing = {id:booking.id, ...data};
    for (const key of ['guest_name','guests','email','phone','notes']) inputs[key].value = data[key];
    inputs.guests.max = cabins[booking.cabin].capacity;
    for (const key of ['email_ok','phone_ok']) inputs[key].checked = data[key];
    field('edit-summary').textContent = [reference(booking.id),booking.cabin.toUpperCase(),localTime(booking.starts_at),money(booking.amount)].join(' · ');
    say('');
    editor.showModal();
  });
}
editForm.onsubmit = event => {
  event.preventDefault();
  run('Saving…', async () => {
    const email = inputs.email.value.trim().toLowerCase();
    const phone = inputs.phone.value.trim();
    // A new contact may already have permissions from another booking.
    const permission = (key, same) => inputs[key + '_ok'].checked ? true : same ? false : null;
    await rpc('owner_edit', {
      p_id: editing.id, p_version: editing.version, p_name: inputs.guest_name.value.trim(),
      p_email: email, p_phone: phone, p_guests: Number(inputs.guests.value), p_notes: inputs.notes.value.trim(),
      p_email_ok: permission('email',email === editing.email.toLowerCase()),
      p_phone_ok: permission('phone',phone.replace(/\D/g,'') === editing.phone.replace(/\D/g,''))
    }, token);
    clearEditor();
    try {
      await refreshWorkspace();
      say('Guest details saved.', 'success');
    } catch (error) {
      if ([401,403].includes(error.status)) throw error;
      say('Saved. Refresh to see updated bookings.', 'error');
    }
  },field('edit-status'));
};

// Protect untrusted cells from spreadsheet formulas and preserve phone prefixes.
function csvCell(value, phone = false) {
  let s = String(value ?? '').replace(/[\x00-\x1f]+/g,' ');
  if (s && (phone || /^[\s\u200b-\u200f]*[=+@\-＝＋＠－]/u.test(s))) s = "'" + s;
  return '"' + s.replace(/"/g,'""') + '"';
}

function buildReport(rows, mode) {
  const all = mode === 'history';
  const email = mode === 'email';
  const channel = email ? 'email' : 'whatsapp';
  const columns = all
    ? ['reference','id','guest_name','email','phone','guests','cabin','kind','status','booking_source',
       'arrival_beirut','departure_beirut','amount_usd','created_at','payment_confirmed_at','cancelled_at',
       'email_opt_in','email_updated','whatsapp_opt_in','whatsapp_updated']
    : ['guest_name',email ? 'email' : 'phone','permission_recorded_at'];
  const lines = [columns.join(',')];
  const seen = new Set();
  rows.sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const row of rows) {
    if (row.kind === 'block') continue;
    if (!all) {
      const key = email ? row.email.trim().toLowerCase() : row.phone.replace(/\D/g,'');
      if (!key || !row[channel + '_opt_in'] || seen.has(key)) continue;
      seen.add(key);
    }
    const data = {...row, reference:reference(row.id), amount_usd:row.amount,
      arrival_beirut:localTime(row.starts_at), departure_beirut:localTime(row.ends_at),
      permission_recorded_at:row[channel + '_updated']};
    lines.push(columns.map(key => csvCell(data[key],key === 'phone')).join(','));
  }
  return {csv:'\uFEFF' + lines.join('\r\n') + '\r\n', count:lines.length - 1};
}

async function collectBookings(fetchPage) {
  const rows = [];
  let after = null;
  for (;;) {
    const page = await fetchPage(after);
    if (!Array.isArray(page)) throw new Error('Incomplete export. Please retry.');
    for (const row of page) {
      if (!row.id || (after && row.id <= after)) throw new Error('Unexpected booking order. Please retry.');
      rows.push(row);
      after = row.id;
    }
    if (page.length < 250) return rows;
  }
}

const downloads = document.createElement('details');
downloads.className = 'owner-card';
write(downloads,'summary','Download customers & bookings (CSV)');
write(downloads,'p','History includes all booking statuses and contact details, excluding owner blocks and private notes. Offer lists include only opted-in contacts, once per address or number.');
write(downloads,'p','Files contain personal information. Download only on a trusted device. Import phone columns as text.');
const choices = document.createElement('div');
choices.className = 'booking-actions';
downloads.append(choices);
const exportStatus = write(downloads,'p','','form-status');
exportStatus.setAttribute('role','status');
field('refresh').closest('.owner-toolbar').after(downloads);
for (const [mode,label] of [['history','Booking history'],['email','Email opt-ins'],['whatsapp','WhatsApp opt-ins']]) {
  const button = write(choices,'button',label,'button outline');
  button.type = 'button';
  button.onclick = () => {
    if (busy || !window.confirm('Download ' + label + ' as a CSV file on this device?')) return;
    run('Preparing download…',async () => {
      const rows = await collectBookings(p_after => rpc('owner_export',{p_after},token));
      const report = buildReport(rows,mode);
      if (!report.count) {
        exportStatus.textContent = 'No matching records.';
        return;
      }
      const url = URL.createObjectURL(new Blob([report.csv],{type:'text/csv;charset=utf-8'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'DSB-' + mode + '-' + new Date().toISOString().slice(0,10) + '.csv';
      document.body.append(link);
      try { link.click(); } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url),60000);
      }
      exportStatus.textContent = report.count + ' rows prepared.';
    },exportStatus);
  };
}
