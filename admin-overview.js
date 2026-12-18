import { createYearChart } from './admin-year-chart.js?v=1';
import { cabins, localTime, reference, rpc, zone } from './booking-api.js';

const field = id => document.getElementById(id);
const calendarDays = field('calendar-days');
const cabinFilter = field('calendar-cabin');
const daySchedule = field('calendar-day-schedule');
const monthFormatter = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormatter = new Intl.DateTimeFormat('en', { dateStyle: 'full', timeZone: 'UTC' });
const todayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, dateStyle: 'short' });
const amountFormatter = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone
});
const parseDate = key => new Date(key + 'T00:00:00Z');
const dateKey = date => date.toISOString().slice(0, 10);
const thisMonth = () => todayFormatter.format(new Date()).slice(0, 7) + '-01';

let month = thisMonth();
let selectedDay = todayFormatter.format(new Date());
let overview = null;
let renderBooking;

function stateOf(event) {
  return event.kind === 'block' ? 'blocked' : event.status;
}

function label(parent, tag, text, className) {
  const item = document.createElement(tag);
  item.textContent = text;
  if (className) item.className = className;
  parent.append(item);
  return item;
}

function visibleEvents() {
  return (overview?.events ?? []).filter(event => !cabinFilter.value || event.cabin === cabinFilter.value);
}

function onDay(events, key) {
  return events.filter(event => event.starts_on <= key && event.ends_on >= key);
}

function minuteOfDay(instant) {
  const [hours, minutes] = timeFormatter.format(new Date(instant)).split(':').map(Number);
  return hours * 60 + minutes;
}

function showDate() {
  field('calendar-selected-date').textContent = dayFormatter.format(parseDate(selectedDay));
  daySchedule.replaceChildren();
  if (!overview) return;

  const events = onDay(visibleEvents(), selectedDay);
  const axis = label(daySchedule, 'div', '', 'day-axis');
  axis.setAttribute('aria-hidden', 'true');
  for (const time of ['00:00', '06:00', '12:00', '18:00', '24:00']) label(axis, 'span', time);

  for (const cabin of Object.keys(cabins)) {
    if (cabinFilter.value && cabin !== cabinFilter.value) continue;
    const bookings = events.filter(event => event.cabin === cabin);
    const lane = label(daySchedule, 'section', '', 'day-lane cabin-color');
    lane.dataset.cabin = cabin;
    label(lane, 'h4', cabin.toUpperCase());
    const timeline = label(lane, 'div', '', 'day-timeline');
    timeline.setAttribute('aria-hidden', 'true');
    for (const booking of bookings) {
      const start = booking.starts_on < selectedDay ? 0 : minuteOfDay(booking.starts_at);
      const end = booking.ends_on > selectedDay ? 1440 : minuteOfDay(booking.ends_at) || 1440;
      const track = label(timeline, 'div', '', 'day-track');
      const bar = label(track, 'span', '', 'day-bar ' + stateOf(booking));
      bar.style.left = (start / 14.4) + '%';
      bar.style.width = (Math.max(end - start, 1) / 14.4) + '%';
    }
    if (!bookings.length) label(lane, 'p', 'No bookings or blocks', 'owner-muted');
    if (bookings.length) {
      const entries = label(lane, 'div', '', 'day-bookings');
      bookings.forEach(booking => renderBooking(booking, entries));
    }
  }
}

function renderCalendar() {
  const first = parseDate(month);
  const afterMonth = new Date(first);
  afterMonth.setUTCMonth(first.getUTCMonth() + 1);
  const lastDay = new Date(afterMonth);
  lastDay.setUTCDate(0);
  const today = todayFormatter.format(new Date());
  field('calendar-month').textContent = monthFormatter.format(first);
  calendarDays.replaceChildren();
  const leadingSpaces = (first.getUTCDay() + 6) % 7;
  for (let space = 0; space < leadingSpaces; space++) {
    label(calendarDays, 'span', '').setAttribute('aria-hidden', 'true');
  }

  const events = visibleEvents();
  for (let day = 1; day <= lastDay.getUTCDate(); day++) {
    const date = new Date(first);
    date.setUTCDate(day);
    const key = dateKey(date);
    const dayEvents = onDay(events, key);
    const button = label(calendarDays, 'button', '', 'calendar-day');
    button.type = 'button';
    button.setAttribute('aria-label', dayFormatter.format(date) + ' · ' + dayEvents.length + ' bookings and blocks');
    button.setAttribute('aria-pressed', String(key === selectedDay));
    if (key === today) button.setAttribute('aria-current', 'date');
    label(button, 'span', String(day), 'calendar-day-number');
    for (const cabin of new Set(dayEvents.map(event => event.cabin))) {
      const chip = label(button, 'span', cabin.toUpperCase(), 'calendar-chip cabin-color');
      chip.dataset.cabin = cabin;
      const count = dayEvents.filter(event => event.cabin === cabin).length;
      if (count > 1) label(chip, 'span', ' ×' + count, 'calendar-chip-state');
    }
    button.addEventListener('click', () => {
      calendarDays.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-pressed', 'true');
      selectedDay = key;
      showDate();
    });
  }
  showDate();
}

const dollars = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:0,maximumFractionDigits:2});
const monthName = key => monthFormatter.format(parseDate(key));
const heading = field('analytics-heading');
const yearChart = createYearChart(rpc, zone);
heading.textContent = 'Booking analytics';
const toolbar = document.createElement('div');
toolbar.className = 'owner-toolbar';
heading.before(toolbar);
toolbar.append(heading);
const periodLabel = label(toolbar,'label','View period','form-row');
const period = label(periodLabel,'select','');
period.id = 'analytics-period';
label(period,'option','All time').value = '';
const group = field('analytics-value').parentElement;
const card = document.createElement('div');
group.after(card);
label(card,'dt','Average per confirmed stay');
const average = label(card,'dd','—');
group.parentElement.nextElementSibling.textContent = 'Confirmed stays include future reservations. Booking value is the agreed total, not payments received. Stays and requests count in their arrival month.';
field('analytics-occupancy').nextElementSibling.textContent = 'Occupancy counts confirmed guest hours within the selected period. Owner blocks reduce available hours. All time uses full calendar months.';
const caption = field('analytics-month');
caption.setAttribute('role','status');
let analytics = null;
let analyticsToken = '';
let generation = 0;

function setPeriods(first,last) {
  const selected = period.value;
  const cursor = parseDate(last);
  period.replaceChildren();
  label(period,'option','All time').value = '';
  for (let key = last; key >= first; key = dateKey(cursor)) {
    label(period,'option',monthName(key)).value = key;
    cursor.setUTCMonth(cursor.getUTCMonth()-1);
  }
  if (selected && (selected < first || selected > last)) {
    label(period,'option',monthName(selected)).value = selected;
  }
  period.value = selected;
}

async function loadAnalytics() {
  const id = ++generation;
  period.disabled = true;
  analytics = null;
  renderAnalytics();
  caption.textContent = 'Loading analytics…';
  try {
    const report = await rpc('owner_analytics',{month_start:period.value || null},analyticsToken);
    if (id !== generation) return;
    setPeriods(report.first_month,report.last_month);
    analytics = report;
    renderAnalytics();
  } catch (error) {
    if (id !== generation) return;
    caption.textContent = [401,403].includes(error.status) ? 'Sign in again to view analytics.' : 'Analytics unavailable. Use Refresh to retry.';
  } finally {
    if (id === generation) period.disabled = false;
  }
}
period.addEventListener('change',loadAnalytics);

function renderAnalytics() {
  const totals = analytics?.totals;
  const caption = field('analytics-month');
  caption.textContent = !analytics ? '' : period.value ? monthName(period.value)
    : 'All time · ' + monthName(analytics.first_month) + ' – ' + monthName(analytics.last_month);
  average.textContent = totals?.average_value == null ? '—' : dollars.format(totals.average_value);
  field('analytics-confirmed').textContent = totals?.confirmed ?? '—';
  field('analytics-pending').textContent = totals?.pending ?? '—';
  field('analytics-value').textContent = totals ? dollars.format(totals.confirmed_value) : '—';
  const cancellations = analytics?.cancellations ?? [];
  field('analytics-cancelled').textContent = analytics ? cancellations.length : '—';
  const report = field('analytics-cancellations');
  report.replaceChildren();
  if (analytics && !cancellations.length) label(report, 'li', 'No cancellations in this period.', 'owner-muted');
  for (const cancellation of cancellations) {
    const entry = label(report, 'li', '', 'cancellation-entry cabin-color');
    entry.dataset.cabin = cancellation.cabin;
    label(entry, 'strong', cancellation.cabin.toUpperCase() + ' · ' + cancellation.guest_name + ' · ' + reference(cancellation.id));
    label(entry, 'span', 'Cancelled ' + localTime(cancellation.cancelled_at), 'owner-muted');
    label(entry, 'span', 'Original stay ' + localTime(cancellation.starts_at) + ' – ' + localTime(cancellation.ends_at), 'owner-muted');
    label(entry, 'p', cancellation.reason || 'No reason recorded.', 'reservation-note');
  }
  const occupancy = field('analytics-occupancy');
  occupancy.replaceChildren();
  for (const cabin of analytics?.occupancy ?? []) {
    const row = label(occupancy, 'li', '', 'occupancy-row');
    const bungalow = cabin.cabin.toUpperCase();
    label(row, 'strong', bungalow);
    if (cabin.percent === null) {
      label(row, 'span', 'Fully blocked', 'owner-muted');
      continue;
    }
    const bar = label(row, 'progress', '');
    bar.max = 100;
    bar.value = cabin.percent;
    bar.setAttribute('aria-label', bungalow + ' occupancy');
    label(row, 'span', amountFormatter.format(cabin.percent) + '% · ' + amountFormatter.format(cabin.booked_hours) + ' hr');
  }
}

export function resetOverview() {
  ++generation;
  yearChart.reset();
  analyticsToken = '';
  analytics = null;
  period.replaceChildren();
  label(period,'option','All time').value = '';
  period.disabled = false;
  overview = null;
  selectedDay = todayFormatter.format(new Date());
  month = thisMonth();
  cabinFilter.value = '';
  calendarDays.replaceChildren();
  daySchedule.replaceChildren();
  field('calendar-selected-date').textContent = '';
  field('calendar-status').textContent = '';
  renderAnalytics();
}

export function changeOverviewMonth(direction) {
  const target = parseDate(direction === 0 ? thisMonth() : month);
  target.setUTCMonth(target.getUTCMonth() + direction);
  month = dateKey(target);
  selectedDay = month === thisMonth() ? todayFormatter.format(new Date()) : month;
  overview = null;
  renderCalendar();
}

export function selectOverviewDate(date) {
  const targetMonth = date.slice(0, 7) + '-01';
  if (targetMonth !== month) overview = null;
  month = targetMonth;
  selectedDay = date;
}

export async function stepOverviewDay(direction, token) {
  const target = parseDate(selectedDay);
  target.setUTCDate(target.getUTCDate() + direction);
  const previousMonth = month;
  selectOverviewDate(dateKey(target));
  if (month !== previousMonth) await refreshOverview(token, renderBooking);
  else renderCalendar();
}

export async function refreshOverview(token, bookingRenderer) {
  renderBooking = bookingRenderer;
  const status = field('calendar-status');
  status.textContent = 'Loading calendar…';
  try {
    overview = await rpc('owner_overview', { month_start: month }, token);
    status.textContent = '';
  } catch (error) {
    if (error.status === 401 || error.status === 403) throw error;
    overview = null;
    status.textContent = 'Calendar is temporarily unavailable. Use Refresh to try again.';
  }
  renderCalendar();
  analyticsToken = token;
  await Promise.all([loadAnalytics(), yearChart.refresh(token)]);
}

cabinFilter.addEventListener('change', renderCalendar);
