import { api, cabins, localTime, money, reference, rpc } from './booking-api.js';
import { changeOverviewMonth, refreshOverview, resetOverview, selectOverviewDate, stepOverviewDay } from './admin-overview.js?v=year-chart1';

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
let busy = false;
let phoneRequest = null;
let bookingToCancel = '';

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
  resetWindow();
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
    write(card, 'p', reference(booking.id) + ' · ' + source + ' · ' + booking.guests + ' guests · ' + usd(booking.amount) + ' · ' + paymentText(booking));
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
    const edit = write(actions, 'button', 'Edit booking', 'button outline');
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

// Keep only three batches of variable-height cards. Restore the shared card's
// screen position after prepending or trimming, even when notes wrap on mobile.
const previous = field('previous');
const next = field('next');
const windowLabel = field('page-label');
const retry = field('window-retry');
const batchSize = 6;
let epoch = 0;
let loading = false;
let nearby = false;
let newer = false;
let older = true;
let failed = null;
let scheduled = false;

function windowControls() {
  const blocked = busy || loading || failed !== null;
  previous.disabled = blocked || (!newer && list.scrollTop <= 1);
  next.disabled = blocked || (!older && list.scrollHeight - list.scrollTop <= list.clientHeight + 1);
  list.setAttribute('aria-busy', String(loading));
  retry.hidden = failed === null;
  const count = list.childElementCount;
  windowLabel.textContent = failed !== null ? 'Could not load bookings' :
    loading ? 'Loading…' : !count ? (older ? 'Bookings' : 'No bookings') :
    count + ' loaded' + (!older ? ' · End' : '');
}

function resetWindow() {
  epoch++;
  loading = newer = false;
  older = true;
  failed = null;
  list.replaceChildren();
  list.scrollTop = 0;
  windowControls();
}

function addCards(batch, up) {
  const items = batch.slice(0,batchSize);
  if (up) items.reverse();
  const existing = new Set([...list.children].map(card => card.dataset.booking));
  if (items.some(item => existing.has(item.id))) throw new Error('List changed. Refresh bookings.');
  const fragment = document.createDocumentFragment();
  for (const item of items) {
    renderBooking(item, fragment);
    fragment.lastElementChild.dataset.booking = item.id;
  }
  const anchor = up ? list.firstElementChild : list.lastElementChild;
  const top = anchor?.getBoundingClientRect().top;
  if (up) {
    newer = batch.length > batchSize;
    list.prepend(fragment);
  } else {
    older = batch.length > batchSize;
    list.append(fragment);
  }
  while (list.childElementCount > batchSize * 3) {
    const removed = up ? list.lastElementChild : list.firstElementChild;
    if (removed.contains(document.activeElement)) list.focus({preventScroll:true});
    removed.remove();
    if (up) older = true;
    else newer = true;
  }
  if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - top;
}

async function loadCards(up, advance = false) {
  if (!token || loading || busy || (up ? !newer : !older)) return;
  const request = epoch;
  const edge = up ? list.firstElementChild : list.lastElementChild;
  loading = true;
  failed = null;
  windowControls();
  try {
    const rows = await rpc('owner_window',{p_anchor:edge?.dataset.booking ?? null,p_newer:up},token);
    if (request !== epoch) return;
    addCards(rows,up);
    if (advance && edge) scrollPanel(up);
  } catch (error) {
    if (request !== epoch) return;
    if ([401,403].includes(error.status)) signOut(error.message);
    else failed = up;
  } finally {
    if (request === epoch) {
      loading = false;
      windowControls();
      if (failed === null && older && list.scrollHeight <= list.clientHeight) checkWindow();
    }
  }
}

function checkWindow() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    windowControls();
    if (!nearby || busy || loading || failed !== null || !token) return;
    if (newer && list.scrollTop < 160) loadCards(true);
    else if (older && list.scrollHeight - list.scrollTop - list.clientHeight < 200) loadCards(false);
  });
}
function scrollPanel(up) {
  const distance = up ? list.scrollTop : list.scrollHeight - list.scrollTop - list.clientHeight;
  if (distance <= 1) return loadCards(up,true);
  list.scrollBy({top:(up ? -1 : 1) * list.clientHeight * .85,
    behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
}
previous.onclick = () => scrollPanel(true);
next.onclick = () => scrollPanel(false);
retry.onclick = () => loadCards(failed === true);
list.addEventListener('scroll',checkWindow,{passive:true});
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([entry]) => {
    nearby = entry.isIntersecting;
    checkWindow();
  },{rootMargin:'320px 0px'}).observe(list);
} else nearby = true;

async function refreshWorkspace() {
  resetWindow();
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
    controls.forEach(button => { button.disabled = false; });
    busy = false;
    checkWindow();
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

function usd(value) {
  return Number.isInteger(value) ? money(value) : new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value);
}

function paymentText(booking) {
  const state = booking.payment_status || (booking.payment_confirmed_at ? 'paid' : 'unknown');
  return state === 'partial' ? 'Paid ' + usd(booking.partial_paid) + ' of ' + usd(booking.amount)
    : 'Payment ' + state;
}
const editor = document.createElement('dialog');
editor.className = 'owner-card cancel-dialog';
editor.setAttribute('aria-labelledby','edit-heading');
editor.innerHTML = `<form class="booking-form" autocomplete="off">
  <h2 id="edit-heading">Edit booking</h2>
  <p id="edit-summary"></p>
  <label class="form-row">Guest name<input name="guest_name" required minlength="2" maxlength="100"></label>
  <label class="form-row">Guests<input name="guests" required type="number" min="1"></label>
  <label class="form-row">Arrival · Lebanon time<input type="datetime-local" name="arrival" required></label>
  <label class="form-row">Departure · Lebanon time<input type="datetime-local" name="departure" required></label>
  <label class="form-row">Agreed total (USD)<input type="number" name="total" min="0" max="9999999999.99" step="0.01" required></label>
  <label class="form-row">Payment status<select name="payment">
    <option value="unknown">Unknown</option><option value="unpaid">Unpaid</option>
    <option value="partial">Partially paid</option><option value="paid">Paid in full</option>
    <option value="refunded">Refunded</option>
  </select></label>
  <div id="partial-row" hidden><label class="form-row">Amount received (USD)<input type="number" name="received" min="0.01" step="0.01"></label></div>
  <p id="edit-balance" role="status"></p>
  <p>Price stays as entered. Payment edits only update your records. They do not collect or refund money, confirm requests or cancel stays.</p>
  <label class="form-row">Email<input name="email" type="email" maxlength="254"></label>
  <label class="form-row">Phone<input name="phone" type="tel" maxlength="32" placeholder="+961…"></label>
  <label class="form-row">Notes<textarea name="notes" maxlength="800" rows="2"></textarea></label>
  <p class="form-status" role="status" id="edit-status"></p>
  <div class="booking-actions"><button type="button" class="button outline">Discard</button>
  <button type="submit" class="button primary">Save changes</button></div>
</form>`;
document.body.append(editor);
const editForm = editor.querySelector('form');
const inputs = editForm.elements;
let editing;
function syncPayment() {
  const partial = inputs.payment.value === 'partial';
  field('partial-row').hidden = !partial;
  inputs.received.disabled = !partial;
  inputs.received.required = partial;
  const remaining = Math.round(Number(inputs.total.value)*100) - Math.round(Number(inputs.received.value)*100);
  inputs.received.setCustomValidity(partial && remaining <= 0 ? 'Enter less than the total or choose Paid in full.' : '');
  field('edit-balance').textContent = partial && remaining > 0 ? 'Balance due · ' + usd(remaining/100) : '';
}
editForm.addEventListener('input',syncPayment);
inputs.payment.addEventListener('change',syncPayment);
function clearEditor() {
  editor.close();
  editForm.reset();
  editing = null;
  syncPayment();
  field('edit-summary').textContent = '';
  field('edit-status').textContent = '';
}
editor.querySelector('button').onclick = clearEditor;
editor.oncancel = event => {
  event.preventDefault();
  if (!busy) clearEditor();
};
function editGuest(booking) {
  run('Loading booking…', async () => {
    const data = await rpc('owner_details', {p_id: booking.id}, token);
    editing = {id:booking.id, ...data};
    for (const key of ['guest_name','guests','email','phone','notes','arrival','departure']) inputs[key].value = data[key];
    inputs.total.value = data.amount;
    inputs.payment.value = data.payment_status;
    inputs.received.value = data.partial_paid ?? '';
    syncPayment();
    inputs.guests.max = cabins[booking.cabin].capacity;
    field('edit-summary').textContent = [reference(booking.id),booking.cabin.toUpperCase(),data.kind,data.status].join(' · ');
    say('');
    editor.showModal();
  });
}
editForm.onsubmit = event => {
  event.preventDefault();
  const arrival = inputs.arrival.value;
  const departure = inputs.departure.value;
  if (departure <= arrival) {
    field('edit-status').textContent = 'Departure must follow arrival.';
    return;
  }
  const moved = arrival !== editing.arrival || departure !== editing.departure;
  if (moved && editing.status === 'confirmed' && !window.confirm('Move this confirmed stay to ' +
    arrival.replace('T',' ') + ' through ' + departure.replace('T',' ') + ' Lebanon time? This will release its previous dates.')) return;
  if (inputs.payment.value === 'paid' && Number(inputs.total.value) !== editing.amount &&
      !window.confirm('Record the new total of ' + usd(Number(inputs.total.value)) + ' as fully paid?')) return;
  run('Saving…', async () => {
    const email = inputs.email.value.trim().toLowerCase();
    const phone = inputs.phone.value.trim();
    await rpc('owner_correct', {
      p_id: editing.id, p_version: editing.version, p_name: inputs.guest_name.value.trim(),
      p_email: email, p_phone: phone, p_guests: Number(inputs.guests.value), p_notes: inputs.notes.value.trim(),
      p_arrival:arrival, p_departure:departure, p_total:Number(inputs.total.value),
      p_payment:inputs.payment.value, p_partial:inputs.payment.value === 'partial' ? Number(inputs.received.value) : null
    }, token);
    if (moved) selectOverviewDate(arrival.slice(0,10));
    clearEditor();
    try {
      await refreshWorkspace();
      say('Booking saved.', 'success');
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
  const columns = all
    ? ['reference','id','guest_name','email','phone','guests','cabin','kind','status','booking_source',
       'arrival_beirut','departure_beirut','amount_usd','payment_status','partial_paid','created_at','payment_confirmed_at','cancelled_at']
    : ['guest_name',email ? 'email' : 'phone'];
  const lines = [columns.join(',')];
  const seen = new Set();
  rows.sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const row of rows) {
    if (row.kind === 'block') continue;
    if (!all) {
      const key = email ? row.email.trim().toLowerCase() : row.phone.replace(/\D/g,'');
      if (!key || seen.has(key)) continue;
      seen.add(key);
    }
    const data = {...row, reference:reference(row.id), amount_usd:row.amount,
      arrival_beirut:localTime(row.starts_at), departure_beirut:localTime(row.ends_at)};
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
write(downloads,'p','History includes all booking statuses and contact details, excluding owner blocks and private notes. Contact downloads include each recorded email address or phone number once.');
write(downloads,'p','Files contain personal information. Download only on a trusted device. Import phone columns as text.');
const choices = document.createElement('div');
choices.className = 'booking-actions';
downloads.append(choices);
const exportStatus = write(downloads,'p','','form-status');
exportStatus.setAttribute('role','status');
field('refresh').closest('.owner-toolbar').after(downloads);
for (const [mode,label] of [['history','Booking history'],['email','Email downloads'],['whatsapp','WhatsApp downloads']]) {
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
