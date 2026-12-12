import { localTime, money, reference, rpc, zone } from './booking-api.js';

const field = id => document.getElementById(id);
const calendarDays = field('calendar-days');
const cabinFilter = field('calendar-cabin');
const selectedBookings = field('calendar-selected-bookings');
const monthFormatter = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormatter = new Intl.DateTimeFormat('en', { dateStyle: 'full', timeZone: 'UTC' });
const todayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, dateStyle: 'short' });
const amountFormatter = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const parseDate = key => new Date(key + 'T00:00:00Z');
const dateKey = date => date.toISOString().slice(0, 10);
const thisMonth = () => todayFormatter.format(new Date()).slice(0, 7) + '-01';

let month = thisMonth();
let selectedDay = todayFormatter.format(new Date());
let overview = null;

function stateOf(event) {
  return event.kind === 'block' ? 'blocked' : event.status;
}

function stateLabel(event) {
  return { blocked: 'Owner block', confirmed: 'Confirmed', pending: 'Pending' }[stateOf(event)];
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

function showDate() {
  field('calendar-selected-date').textContent = dayFormatter.format(parseDate(selectedDay));
  selectedBookings.replaceChildren();
  if (!overview) return;

  const events = onDay(visibleEvents(), selectedDay);
  if (!events.length) label(selectedBookings, 'li', 'No bookings or blocks for this date.', 'owner-muted');
  for (const event of events) {
    const entry = label(selectedBookings, 'li', '', 'calendar-detail-entry');
    const title = event.cabin.toUpperCase() + (event.kind === 'block' ? '' : ' · ' + event.guest_name);
    label(entry, 'strong', title);
    label(entry, 'span', localTime(event.starts_at) + ' – ' + localTime(event.ends_at));
    const detail = event.kind === 'block' ? 'Owner block' : stateLabel(event) + ' · ' + reference(event.id);
    label(entry, 'span', detail, 'calendar-chip ' + stateOf(event));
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
    for (const event of dayEvents.slice(0, 2)) {
      const chip = label(button, 'span', event.cabin.toUpperCase(), 'calendar-chip ' + stateOf(event));
      label(chip, 'span', ' · ' + stateLabel(event), 'calendar-chip-state');
    }
    if (dayEvents.length > 2) label(button, 'span', '+' + (dayEvents.length - 2), 'calendar-more');
    button.addEventListener('click', () => {
      calendarDays.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-pressed', 'true');
      selectedDay = key;
      showDate();
    });
  }
  showDate();
}

function renderAnalytics() {
  const totals = overview?.totals;
  field('analytics-month').textContent = monthFormatter.format(parseDate(month));
  field('analytics-confirmed').textContent = totals?.confirmed ?? '—';
  field('analytics-pending').textContent = totals?.pending ?? '—';
  field('analytics-value').textContent = totals ? money(totals.confirmed_value) : '—';
  const occupancy = field('analytics-occupancy');
  occupancy.replaceChildren();
  for (const cabin of overview?.occupancy ?? []) {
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
  overview = null;
  selectedDay = todayFormatter.format(new Date());
  month = thisMonth();
  cabinFilter.value = '';
  calendarDays.replaceChildren();
  selectedBookings.replaceChildren();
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
  renderAnalytics();
}

export async function refreshOverview(token) {
  const status = field('calendar-status');
  status.textContent = 'Loading calendar…';
  try {
    overview = await rpc('owner_overview', { month_start: month }, token);
    status.textContent = '';
  } catch (error) {
    if (error.status === 401 || error.status === 403) throw error;
    overview = null;
    status.textContent = 'Calendar and analytics are temporarily unavailable. Use Refresh to try again.';
  }
  renderCalendar();
  renderAnalytics();
}

cabinFilter.addEventListener('change', renderCalendar);
