const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const API_BASE = LOCAL_HOSTS.has(window.location.hostname) && window.location.port !== '5000'
  ? `${window.location.protocol}//${window.location.hostname}:5000/api`
  : '/api';
const bookings = [];
const events = [];
const accounts = [];
const maintenance = [];
const publicMaintenance = [];
let homeData = { todaysBookings: [], cancellations: [] };
let currentUser = null;
let authDestination = 'portal';
let pendingRejectBookingId = null;
let pendingBookingAction = null;

const $ = (id) => document.getElementById(id);

function toast(message) {
  const element = $('toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(window.toastTimer);
  window.toastTimer = setTimeout(() => element.classList.remove('show'), 3200);
}

function clearLoginError(role) {
  const element = $(`${role}LoginError`);
  element.textContent = '';
  element.classList.add('hidden');
}

function showLoginError(role, message) {
  const element = $(`${role}LoginError`);
  element.textContent = message;
  element.classList.remove('hidden');
}

function safe(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[character]));
}

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...options,
      credentials: 'include',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers
      }
    });
  } catch (error) {
    if (LOCAL_HOSTS.has(window.location.hostname) && window.location.port !== '5000') {
      throw new Error('Could not reach the local HallConnect API. Start the backend on port 5000.');
    }
    throw error;
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('The server returned an invalid response.');
  }
  if (!response.ok) {
    const error = new Error(result.error || 'The request could not be completed.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function statusBadge(status) {
  return `<span class="status ${safe(String(status).toLowerCase())}">${safe(status)}</span>`;
}

function formatTime(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(value || '');
  if (!match) return value || '';
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return value;
  return `${hours % 12 || 12}:${match[2]} ${hours < 12 ? 'AM' : 'PM'}`;
}

function formatCampusDateTime(value) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
}

function campusDateString(value) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(value);
  const values = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${values.year}-${values.month}-${values.day}`;
}

function eventHasEnded(event) {
  const endDate = event.endDate || event.date;
  const endTime = event.endTime || '23:59';
  return Date.now() >= new Date(`${endDate}T${endTime}:00+05:30`).getTime();
}

function getEventCategory(event) {
  return event.category || 'Campus event';
}

function escapeCalendarText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function toCalendarTimestamp(date, time) {
  const campusTime = new Date(`${date}T${time}:00+05:30`);
  if (Number.isNaN(campusTime.getTime())) return '';
  return campusTime.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function downloadEventCalendar(id) {
  const event = events.find((item) => item.id === id);
  if (!event) {
    toast('Event not found. Refresh the page and try again.');
    return;
  }
  const start = toCalendarTimestamp(event.date, event.startTime || '09:00');
  const end = toCalendarTimestamp(event.endDate || event.date, event.endTime || '23:59');
  if (!start || !end) {
    toast('This event does not have a valid date and time for a calendar reminder.');
    return;
  }
  const location = event.venue
    ? `${event.venue}, Vemana Institute of Technology, Bengaluru`
    : 'Vemana Institute of Technology, Bengaluru';
  const calendar = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//HallConnect//Campus Events//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${escapeCalendarText(event.id)}@hallconnect`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SUMMARY:${escapeCalendarText(event.title)}`,
    `DESCRIPTION:${escapeCalendarText(event.description)}`,
    `LOCATION:${escapeCalendarText(location)}`,
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');
  const file = new Blob([calendar], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${event.title.trim().replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'campus-event'}.ics`;
  link.click();
  URL.revokeObjectURL(url);
  toast('Calendar reminder downloaded.');
}

function renderBookingTable(list, admin = false) {
  if (!list.length) {
    return `<div class="empty">${admin && bookings.length
      ? 'No booking requests match these filters.'
      : 'No booking requests yet.'}</div>`;
  }

  const rows = list.map((booking) => {
    const date = booking.date || booking.eventDate || '';
    const time = booking.start && booking.end
      ? `${formatTime(booking.start)}–${formatTime(booking.end)}`
      : booking.timeSlot || '';
    const status = booking.status || 'Pending';
    const cancellationRequest = booking.cancellationRequest;
    const decisionMessage = admin && cancellationRequest?.status === 'Pending'
      ? `<div class="booking-notice"><strong>Student cancellation request:</strong> ${safe(cancellationRequest.reason)}</div>`
      : !admin && cancellationRequest?.status === 'Pending'
        ? `<div class="booking-notice">Cancellation request awaiting admin review: ${safe(cancellationRequest.reason)}</div>`
      : !admin && cancellationRequest?.status === 'Rejected'
        ? `<div class="booking-notice rejected-notice"><strong>Cancellation request declined:</strong> ${safe(cancellationRequest.adminNote || 'Contact the administrator for more information.')}</div>`
        : !admin && status === 'Approved'
          ? '<div class="booking-notice approved-notice">Booking confirmed by the admin.</div>'
          : !admin && status === 'Rejected'
            ? `<div class="booking-notice rejected-notice"><strong>Rejected by admin:</strong> ${safe(booking.rejectionNote || 'No reason was provided.')}</div>`
            : !admin && status === 'Cancelled'
              ? `<div class="booking-notice cancelled-notice"><strong>Booking cancelled:</strong> ${safe(booking.cancellationNote || 'This booking was cancelled.')}</div>`
              : '';
    let actions = '';
    if (admin && cancellationRequest?.status === 'Pending') {
      actions = `<button class="tiny-btn" onclick="decideCancellationRequest('${safe(booking.id)}','Approved')">Approve cancel</button><button class="tiny-btn danger" onclick="decideCancellationRequest('${safe(booking.id)}','Rejected')">Reject cancel</button>`;
    } else if (admin && status === 'Pending') {
      actions = `<button class="tiny-btn" onclick="decideBooking('${safe(booking.id)}','Approved')">Approve</button><button class="tiny-btn danger" onclick="decideBooking('${safe(booking.id)}','Rejected')">Reject</button>`;
    }
    if (admin && ['Pending', 'Approved'].includes(status) && cancellationRequest?.status !== 'Pending') {
      actions += `<button class="tiny-btn danger" onclick="decideBooking('${safe(booking.id)}','Cancelled')">Cancel booking</button>`;
    } else if (!admin && ['Pending', 'Approved'].includes(status) && cancellationRequest?.status !== 'Pending') {
      actions += `<button class="tiny-btn danger" onclick="cancelMyBooking('${safe(booking.id)}')">Request cancellation</button>`;
    }

    return `<tr><td><strong>${safe(booking.name || booking.applicantName || '')}</strong><br><small>${safe(booking.studentId || booking.department || '')} · ${safe(booking.branch || 'Branch not provided')} · ${safe(booking.academicYear || 'Year not provided')}</small><br><small>${safe(booking.eventType || '')} · ${safe(booking.purpose || '')}</small>${decisionMessage}</td><td>${safe(booking.hall)}<br><small>${safe(date)} · ${safe(booking.attendees || '')}${booking.attendees ? ' people' : ''}</small></td><td>${safe(time)}</td><td>${statusBadge(status)}${admin && cancellationRequest?.status === 'Pending' ? `<br>${statusBadge('Cancellation Pending')}` : ''}</td><td>${actions || '—'}</td></tr>`;
  });

  return `<div class="table-wrap booking-table-wrap"><table><thead><tr><th>Student / Event</th><th>Hall &amp; date</th><th>Time</th><th>Status</th><th>${admin ? 'Decision' : 'Action'}</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function renderAdminBookings() {
  const query = $('adminBookingSearch').value.trim().toLocaleLowerCase();
  const selectedStatus = $('adminBookingStatus').value;
  const filteredBookings = bookings.filter((booking) => {
    const searchableText = [
      booking.name,
      booking.applicantName,
      booking.studentId,
      booking.branch,
      booking.eventType,
      booking.purpose,
      booking.hall,
      booking.date,
      booking.eventDate
    ].filter(Boolean).join(' ').toLocaleLowerCase();
    return (!selectedStatus || booking.status === selectedStatus) &&
      (!query || searchableText.includes(query));
  });
  $('adminBookings').innerHTML = renderBookingTable(filteredBookings, true);
}

function renderMyBookings() {
  $('myBookings').innerHTML = renderBookingTable(bookings);
}

function fillStudentProfile() {
  if (!currentUser || currentUser.role !== 'student') return;
  $('studentName').value = currentUser.name;
  $('studentId').value = currentUser.studentId;
  $('studentEmail').value = currentUser.email;
}

function renderEvents() {
  const eventCategories = [...new Set(events.map(getEventCategory))].sort();
  const eventBranches = [...new Set(events.map((event) => event.organizingBranch).filter(Boolean))].sort();
  const categoryFilter = $('eventCategoryFilter');
  const branchFilter = $('eventBranchFilter');
  const currentCategory = categoryFilter.value;
  const currentBranch = branchFilter.value;
  const searchTerm = $('eventSearch').value.trim().toLocaleLowerCase();
  const timeline = $('eventTimelineFilter').value;
  categoryFilter.innerHTML = '<option value="">All event types</option>' +
    eventCategories.map((category) => `<option value="${safe(category)}">${safe(category)}</option>`).join('');
  branchFilter.innerHTML = '<option value="">All branches</option>' +
    eventBranches.map((branch) => `<option value="${safe(branch)}">${safe(branch)}</option>`).join('');
  categoryFilter.value = eventCategories.includes(currentCategory) ? currentCategory : '';
  branchFilter.value = eventBranches.includes(currentBranch) ? currentBranch : '';

  const filteredEvents = events.filter((event) =>
    (!categoryFilter.value || getEventCategory(event) === categoryFilter.value) &&
    (!branchFilter.value || (event.organizingBranch || '') === branchFilter.value) &&
    (timeline === 'all' || (timeline === 'past' ? eventHasEnded(event) : !eventHasEnded(event))) &&
    (!searchTerm || [
      event.title,
      event.description,
      event.venue,
      event.organizingBranch,
      getEventCategory(event)
    ].filter(Boolean).join(' ').toLocaleLowerCase().includes(searchTerm))
  );
  $('eventFilters').classList.toggle('hidden', events.length === 0);
  $('noEvents').classList.toggle('hidden', filteredEvents.length > 0);
  $('noEvents').textContent = events.length
    ? 'No events match your search and filters. Try changing them.'
    : 'No events published yet. Check back soon for campus updates.';
  $('eventsFeed').innerHTML = filteredEvents.map((event) => {
    const venue = event.venue || '';
    const mapUrl = venue
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${venue}, Vemana Institute of Technology, Bengaluru`)}`
      : '';
    const imageContent = event.image
      ? `<img src="${safe(event.image)}" alt="${safe(event.title)}" loading="lazy" decoding="async">`
      : '<svg class="event-placeholder" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M7 15l3-3 2 2 3-4 3 5M8 8h.01"></path></svg>';
    return `
    <article class="event-card">
      <div class="event-image">${imageContent}</div>
      <div class="event-content">
        <span class="tag event-category-tag">${safe(getEventCategory(event))}</span>
        <span class="tag event-date-tag">${eventHasEnded(event)
          ? `Event ended on ${safe(event.endDate || event.date)} at ${safe(formatTime(event.endTime || '23:59'))}`
          : safe(event.date || 'Campus update')}</span>
        <h3 style="margin:12px 0 7px">${safe(event.title)}</h3>
        <p>${safe(event.description)}</p>
        <div class="event-details">
          <span>${safe(formatTime(event.startTime || '09:00'))}–${safe(formatTime(event.endTime || '23:59'))}</span>
          <span>Venue: ${safe(venue || 'Campus venue to be confirmed')}</span>
          ${event.organizingBranch ? `<span>Branch: ${safe(event.organizingBranch)}</span>` : ''}
        </div>
        <div class="event-actions">
          ${mapUrl ? `<a class="btn btn-secondary" href="${mapUrl}" target="_blank" rel="noopener">Get directions ↗</a>` : ''}
          <button class="btn btn-primary" type="button" onclick="downloadEventCalendar('${safe(event.id)}')">Add to calendar</button>
        </div>
      </div>
    </article>`;
  }).join('');
  $('eventsFeed').querySelectorAll('.event-card').forEach((element) => {
    element.classList.add('scroll-reveal');
    if (window.motionObserver) window.motionObserver.observe(element);
    else element.classList.add('is-visible');
  });
}

function renderHomeUpdates() {
  const todayList = $('homeTodayBookings');
  const hasBookingsToday = homeData.todaysBookings.length > 0;
  const today = campusDateString(new Date());
  const todaysEvents = events.filter((event) =>
    (event.date || '') <= today && (event.endDate || event.date || '') >= today
  );
  const hasEventsToday = todaysEvents.length > 0;
  const todayCancellations = homeData.cancellations.filter((booking) => booking.date === today);
  const hasCancellations = todayCancellations.length > 0;
  $('homeTodaySection').classList.toggle('hidden', !hasBookingsToday);
  $('homeEventsSection').classList.toggle('hidden', !hasEventsToday);
  $('homeDailyUpdates').classList.toggle('hidden', !hasBookingsToday && !hasEventsToday && !hasCancellations);
  todayList.innerHTML = hasBookingsToday
    ? homeData.todaysBookings.map((booking) => `<article class="info-card home-booking-card">
        <span class="tag">${safe(booking.hall)}</span>
        <h3 style="margin:12px 0 6px">${safe(booking.purpose || 'Campus event')}</h3>
        <p class="home-booking-time">${safe(booking.date)} · ${safe(formatTime(booking.start))}–${safe(formatTime(booking.end))}</p>
        <p class="home-booking-organiser">By ${safe(booking.name || 'Student')} · ${safe(booking.branch || 'Branch not provided')} · ${safe(booking.academicYear || 'Year not provided')}</p>
      </article>`).join('')
    : '';
  $('homeTodayEvents').innerHTML = todaysEvents.map((event) => `<article class="info-card home-event-card">
      <span class="tag">${safe(getEventCategory(event))}</span>
      <h3 style="margin:12px 0 6px">${safe(event.title)}</h3>
      <p>${safe(event.description)}</p>
      <p class="home-booking-time">${safe(event.date)} · ${safe(formatTime(event.startTime || '09:00'))}–${safe(formatTime(event.endTime || '23:59'))}</p>
      <p class="home-booking-organiser">${safe(event.venue || 'Campus venue to be confirmed')}${event.organizingBranch ? ` · ${safe(event.organizingBranch)}` : ''}</p>
    </article>`).join('');

  const cancellations = $('homeCancellations');
  cancellations.innerHTML = hasCancellations
    ? `<div class="section-head" style="margin:28px 0 14px"><h3>Booking cancellation updates</h3></div>
      <div class="dashboard">${todayCancellations.map((booking) => {
        const cancelledToday = campusDateString(new Date(booking.cancelledAt)) === campusDateString(new Date());
        const cancelledWhen = cancelledToday ? 'cancelled today' : `cancelled on ${formatCampusDateTime(booking.cancelledAt)}`;
        return `<article class="booking-notice cancelled-notice">
          <strong>${safe(booking.event)} at ${safe(booking.hall)} was ${safe(cancelledWhen)}.</strong>
          <p>Booking date: ${safe(booking.date || 'Not specified')}</p>
          <p>Reason: ${safe(booking.reason)}</p>
        </article>`;
      }).join('')}</div>`
    : '';
}

function renderAdminAccounts() {
  $('adminAccounts').innerHTML = accounts.length
    ? `<div class="table-wrap"><table><thead><tr><th>Student</th><th>USN / ID</th><th>Email</th><th>Registered</th></tr></thead><tbody>${accounts.map((account) => `<tr><td>${safe(account.name)}</td><td>${safe(account.studentId)}</td><td>${safe(account.email)}</td><td>${safe((account.createdAt || '').slice(0, 10))}</td></tr>`).join('')}</tbody></table></div>`
    : '<div class="empty">No student accounts registered yet.</div>';
}

function renderMaintenance() {
  $('maintenanceList').classList.toggle('empty', maintenance.length === 0);
  $('maintenanceList').innerHTML = maintenance.length
    ? maintenance.map((item) => `<article class="maintenance-item"><div><strong>${safe(item.hall)} · ${safe(item.date)}</strong><p>${safe(formatTime(item.start))}–${safe(formatTime(item.end))} · ${safe(item.reason)}</p></div><button class="tiny-btn danger" type="button" onclick="removeMaintenance('${safe(item.id)}')">Remove</button></article>`).join('')
    : 'No maintenance scheduled.';
}

function renderMaintenanceNotices() {
  let noticeList = $('bookingMaintenanceNotices');
  if (!noticeList) {
    noticeList = document.createElement('section');
    noticeList.id = 'bookingMaintenanceNotices';
    noticeList.className = 'booking-maintenance-notices hidden';
    noticeList.setAttribute('aria-label', 'Scheduled hall maintenance');
    noticeList.setAttribute('aria-live', 'polite');
    document.querySelector('#booking .booking-hall-grid').insertAdjacentElement('afterend', noticeList);
  }
  noticeList.classList.toggle('hidden', publicMaintenance.length === 0);
  noticeList.innerHTML = publicMaintenance.length
    ? `<p class="maintenance-notice-intro">Admin-scheduled maintenance affects the following hall and times. Please choose the alternative hall or select a different time.</p>
      <div class="maintenance-notice-list">${publicMaintenance.map((item) => {
        const alternativeHall = item.hall === 'Auditorium' ? 'Seminar Hall' : 'Auditorium';
        return `<article class="maintenance-notice-item">
          <div><strong>${safe(item.hall)} is under maintenance</strong>
            <p>${safe(formatAvailabilityDate(item.date))} · ${safe(formatTime(item.start))}–${safe(formatTime(item.end))}</p>
            <small>Please choose ${safe(alternativeHall)} or check a different time.</small>
          </div>
          <button class="btn btn-secondary" type="button" data-alternative-hall="${safe(alternativeHall)}">Choose ${safe(alternativeHall)}</button>
        </article>`;
      }).join('')}</div>`
    : '';
}

function renderPortal() {
  $('portal').classList.toggle('admin-mode', currentUser?.role === 'admin');
  $('studentDashboard').classList.toggle('hidden', currentUser?.role === 'admin');
  $('adminDashboard').classList.toggle('hidden', currentUser?.role !== 'admin');
  $('portalBtn').textContent = currentUser
    ? currentUser.role === 'admin' ? 'Admin dashboard' : 'Student portal'
    : 'Sign in';
  $('switchRole').textContent = currentUser ? 'Log out' : 'Login';

  if (!currentUser) {
    $('portalTitle').textContent = 'Login required';
    $('portalDescription').textContent = 'Sign in to access your portal.';
    $('portalRoleTag').textContent = 'SIGN IN REQUIRED';
    $('sideTitle').textContent = 'Welcome to HallConnect';
    $('sideDescription').textContent = 'Log in to manage your campus plans.';
    $('studentPortalBookings').innerHTML = '<div class="empty">Please log in to continue.</div>';
    $('adminBookings').innerHTML = '<div class="empty">Administrator login required.</div>';
    return;
  }

  const isAdmin = currentUser.role === 'admin';
  $('portalTitle').textContent = isAdmin ? 'Admin dashboard' : 'Student portal';
  $('portalDescription').textContent = isAdmin
    ? 'Overview, decisions, cancellations, and campus updates.'
    : 'Submit requests and track booking decisions.';
  $('portalRoleTag').textContent = isAdmin ? 'ADMIN ACCESS' : 'STUDENT ACCESS';
  $('sideTitle').textContent = isAdmin ? 'Campus control desk' : `Welcome, ${currentUser.name}`;
  $('sideDescription').textContent = isAdmin
    ? 'Review requests and keep students updated.'
    : 'Your campus plans, organised.';
  $('switchRole').textContent = isAdmin ? 'Log out' : 'Log out';
  $('portalBtn').textContent = isAdmin ? 'Admin dashboard' : 'Student portal';
  $('studentPortalBookings').innerHTML = renderBookingTable(bookings);
  $('portalEventPreview').innerHTML = events.length
    ? events.slice(0, 3).map((event) => `<button type="button" class="event-preview-link" onclick="showPage('events')"><strong>${safe(event.title)}</strong><br><small style="color:var(--muted)">${safe(event.date)} · ${safe(event.venue || 'Campus')}</small></button>`).join('')
    : '<div class="empty">No published events yet.</div>';

  if (isAdmin) {
    const pendingCount = bookings.filter((booking) => booking.status === 'Pending').length;
    const approvedCount = bookings.filter((booking) => booking.status === 'Approved').length;
    $('kpiTotal').textContent = String(bookings.length);
    $('kpiPending').textContent = String(pendingCount);
    $('kpiApproved').textContent = String(approvedCount);
    renderAdminBookings();
    $('adminEventsList').innerHTML = events.length
      ? events.map((event) => `<div style="padding:12px 0;border-bottom:1px solid var(--line)"><strong>${safe(event.title)}</strong><br><small style="color:var(--muted)">${safe(getEventCategory(event))} · ${safe(event.organizingBranch || 'Campus-wide')} · ${safe(event.date)} · ${safe(event.venue || 'Campus')}</small><div class="event-admin-actions"><button class="tiny-btn" onclick="editEvent('${safe(event.id)}')">Edit</button><button class="tiny-btn danger" onclick="deleteEvent('${safe(event.id)}')">Remove</button></div></div>`).join('')
      : '<div class="empty">No events published yet.</div>';
    renderAdminAccounts();
    renderMaintenance();
  }
}

async function refreshPublicData() {
  const [eventList, scheduledMaintenance, homeUpdates] = await Promise.all([
    api('/events'),
    api('/maintenance/public'),
    api('/home')
  ]);
  events.splice(0, events.length, ...eventList);
  publicMaintenance.splice(0, publicMaintenance.length, ...scheduledMaintenance);
  homeData = homeUpdates;
}

async function refreshDataNow() {
  await refreshPublicData();
  bookings.length = 0;
  accounts.length = 0;

  if (currentUser) {
    const bookingList = await api('/bookings');
    bookings.push(...bookingList);
    if (currentUser.role === 'admin') {
      const accountList = await api('/admin/accounts');
      accounts.push(...accountList);
      const maintenanceList = await api('/maintenance');
      maintenance.splice(0, maintenance.length, ...maintenanceList);
    }
  }

  renderMyBookings();
  renderEvents();
  renderHomeUpdates();
  renderMaintenanceNotices();
  renderPortal();
}

let refreshQueue = Promise.resolve();

function refreshData() {
  refreshQueue = refreshQueue.catch(() => {}).then(refreshDataNow);
  return refreshQueue;
}

function showPage(name) {
  const pageName = name === 'location' ? 'about' : name;
  document.querySelectorAll('.page').forEach((page) => page.classList.toggle('active', page.id === pageName));
  document.querySelectorAll('[data-page]').forEach((button) => {
    const isActive = button.dataset.page === pageName;
    button.classList.toggle('active', isActive);
    if (isActive) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (pageName === 'booking') renderMyBookings();
  if (pageName === 'events') renderEvents();
  if (pageName === 'portal') renderPortal();
}

function pickHall(name) {
  $('availabilityHall').value = name;
  $('availabilityForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('availabilityDate').focus({ preventScroll: true });
  toast(`${name} selected. Check its availability to continue.`);
}

async function login(role, email, password) {
  const result = await api('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ role, email: email.trim(), password })
  });
  currentUser = result.user;
  closeAuthModal();
  $('portalBtn').textContent = currentUser.role === 'admin' ? 'Admin dashboard' : 'Student portal';
  fillStudentProfile();
  renderPortal();
  showPage(authDestination);
  try {
    await refreshData();
  } catch (error) {
    toast(`Signed in, but could not load portal data: ${error.message}`);
    return;
  }
  toast(currentUser.role === 'admin' ? 'Admin dashboard opened.' : `Welcome, ${currentUser.name}!`);
}

async function loginStudent() {
  clearLoginError('student');
  try {
    await login('student', $('studentLoginEmail').value, $('studentLoginPassword').value);
  } catch (error) {
    showLoginError('student', error.message);
  }
}

async function loginAdmin() {
  clearLoginError('admin');
  try {
    await login('admin', $('adminLoginEmail').value, $('adminLoginPassword').value);
  } catch (error) {
    showLoginError('admin', error.message);
  }
}

function showAuthModal(role, destination = 'portal') {
  clearLoginError('student');
  clearLoginError('admin');
  authDestination = destination;
  $('authModal').classList.remove('hidden');
  $('authTitle').textContent = role ? (role === 'student' ? 'Student login' : 'Administrator login') : 'Choose your portal';
  $('authRolePicker').classList.toggle('hidden', Boolean(role));
  $('studentAuthPanel').classList.toggle('hidden', role !== 'student');
  $('adminAuthPanel').classList.toggle('hidden', role !== 'admin');
  if (role === 'student') setStudentAuthView('login');
  requestAnimationFrame(() => {
    const focusTarget = role === 'student'
      ? $('studentLoginEmail')
      : role === 'admin'
        ? $('adminLoginEmail')
        : $('authRolePicker').querySelector('button');
    focusTarget.focus();
  });
}

function closeAuthModal() {
  $('authModal').classList.add('hidden');
}

function chooseAuthRole(role) {
  clearLoginError('student');
  clearLoginError('admin');
  $('authRolePicker').classList.add('hidden');
  $('studentAuthPanel').classList.toggle('hidden', role !== 'student');
  $('adminAuthPanel').classList.toggle('hidden', role !== 'admin');
  if (role === 'student') setStudentAuthView('login');
  else $('authTitle').textContent = 'Administrator login';
  requestAnimationFrame(() => (role === 'student' ? $('studentLoginEmail') : $('adminLoginEmail')).focus());
}

function setStudentAuthView(view) {
  clearLoginError('student');
  $('studentLoginForm').classList.toggle('hidden', view !== 'login');
  $('studentRegisterForm').classList.toggle('hidden', view !== 'register');
  $('studentLoginTab').classList.toggle('active', view === 'login');
  $('studentRegisterTab').classList.toggle('active', view === 'register');
  $('authTitle').textContent = view === 'register' ? 'Create student account' : 'Student login';
}

async function registerStudent() {
  const payload = {
    name: $('newStudentName').value.trim(),
    studentId: $('newStudentId').value.trim(),
    email: $('newStudentEmail').value.trim(),
    password: $('newStudentPassword').value
  };
  try {
    await api('/auth/register', { method: 'POST', body: JSON.stringify(payload) });
    try {
      await login('student', payload.email, payload.password);
      $('newStudentName').value = '';
      $('newStudentId').value = '';
      $('newStudentEmail').value = '';
      $('newStudentPassword').value = '';
    } catch (error) {
      $('studentLoginEmail').value = payload.email;
      $('studentLoginPassword').value = '';
      toast(`Account created, but automatic sign-in failed: ${error.message}. Please sign in.`);
    }
  } catch (error) {
    toast(error.message);
  }
}

async function logout() {
  try {
    await api('/auth/logout', { method: 'POST' });
    currentUser = null;
    bookings.length = 0;
    accounts.length = 0;
    $('portalBtn').textContent = 'Sign in';
    renderMyBookings();
    renderPortal();
    showPage('home');
    toast('You have been logged out.');
  } catch (error) {
    toast(error.message);
  }
}

async function decideBooking(id, status) {
  if (!currentUser || currentUser.role !== 'admin') {
    toast('Admin login is required to manage bookings.');
    showAuthModal('admin');
    return;
  }
  if (status === 'Rejected') {
    pendingRejectBookingId = id;
    $('rejectionReason').value = '';
    $('rejectModal').classList.remove('hidden');
    requestAnimationFrame(() => $('rejectionReason').focus());
    return;
  }

  if (status === 'Cancelled') {
    openBookingActionModal(id, 'adminCancellation');
    return;
  }
  await updateBookingDecision(id, status);
}

async function updateBookingDecision(id, status, rejectionNote = '', cancellationNote = '') {
  try {
    await api(`/bookings/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, rejectionNote, cancellationNote })
    });
    if (status === 'Rejected') {
      $('rejectModal').classList.add('hidden');
      $('rejectForm').reset();
      pendingRejectBookingId = null;
    }
    await refreshData();
    toast(`Booking request ${status.toLowerCase()}.`);
  } catch (error) {
    toast(error.message);
  }
}

async function submitBookingRejection(event) {
  event.preventDefault();
  const rejectionNote = $('rejectionReason').value.trim();
  if (!rejectionNote) {
    toast('A rejection reason is required.');
    $('rejectionReason').focus();
    return;
  }
  if (!pendingRejectBookingId) return;
  await updateBookingDecision(pendingRejectBookingId, 'Rejected', rejectionNote);
}

function closeRejectModal() {
  $('rejectModal').classList.add('hidden');
  $('rejectForm').reset();
  pendingRejectBookingId = null;
}

async function cancelMyBooking(id) {
  if (!currentUser) {
    toast('Please log in to cancel a booking.');
    showAuthModal('student');
    return;
  }
  openBookingActionModal(id, 'studentCancellation');
}

function openBookingActionModal(id, action) {
  pendingBookingAction = { id, action };
  const settings = {
    studentCancellation: {
      title: 'Request booking cancellation',
      description: 'Your request will be sent to the administrator for approval.',
      label: 'Reason for cancellation *',
      placeholder: 'Explain why you need to cancel this booking.',
      button: 'Send cancellation request'
    },
    adminCancellation: {
      title: 'Cancel this booking',
      description: 'Provide a valid reason that will be shared with the student.',
      label: 'Cancellation reason *',
      placeholder: 'Explain why the booking is being cancelled.',
      button: 'Cancel booking'
    },
    rejectCancellation: {
      title: 'Decline cancellation request',
      description: 'Explain why the request cannot be approved. The student will receive this message.',
      label: 'Response to student *',
      placeholder: 'Explain why the booking must remain active.',
      button: 'Send response'
    }
  }[action];
  $('bookingActionTitle').textContent = settings.title;
  $('bookingActionDescription').textContent = settings.description;
  $('bookingActionReasonLabel').textContent = settings.label;
  $('bookingActionReason').placeholder = settings.placeholder;
  $('bookingActionSubmit').textContent = settings.button;
  $('bookingActionReason').value = '';
  $('bookingActionModal').classList.remove('hidden');
  requestAnimationFrame(() => $('bookingActionReason').focus());
}

function closeBookingActionModal() {
  $('bookingActionModal').classList.add('hidden');
  $('bookingActionForm').reset();
  pendingBookingAction = null;
}

async function submitBookingAction(event) {
  event.preventDefault();
  if (!pendingBookingAction) return;
  const { id, action } = pendingBookingAction;
  const reason = $('bookingActionReason').value.trim();
  if (!reason) {
    toast('A valid reason is required.');
    $('bookingActionReason').focus();
    return;
  }
  try {
    if (action === 'studentCancellation') {
      await api(`/bookings/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ note: reason })
      });
    } else if (action === 'adminCancellation') {
      await api(`/bookings/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Cancelled', cancellationNote: reason })
      });
    } else {
      await api(`/bookings/${encodeURIComponent(id)}/cancellation/decision`, {
        method: 'POST',
        body: JSON.stringify({ status: 'Rejected', responseNote: reason })
      });
    }
    closeBookingActionModal();
    await refreshData();
    toast(action === 'studentCancellation'
      ? 'Cancellation request sent to the admin.'
      : action === 'adminCancellation'
        ? 'Booking cancelled with a reason recorded for the student.'
        : 'Cancellation declined and your response sent to the student.');
  } catch (error) {
    toast(error.message);
  }
}

async function decideCancellationRequest(id, status) {
  if (status === 'Rejected') {
    openBookingActionModal(id, 'rejectCancellation');
    return;
  }
  try {
    await api(`/bookings/${encodeURIComponent(id)}/cancellation/decision`, {
      method: 'POST',
      body: JSON.stringify({ status: 'Approved' })
    });
    await refreshData();
    toast('Booking cancelled successfully.');
  } catch (error) {
    toast(error.message);
  }
}

async function deleteEvent(id) {
  if (!currentUser || currentUser.role !== 'admin') {
    toast('Admin login is required to manage events.');
    showAuthModal('admin');
    return;
  }
  if (!window.confirm('Remove this event from the campus site?')) return;
  try {
    await api(`/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await refreshData();
    toast('Event removed.');
  } catch (error) {
    toast(error.message);
  }
}

function editEvent(id) {
  if (!currentUser || currentUser.role !== 'admin') {
    toast('Admin login is required to edit events.');
    showAuthModal('admin');
    return;
  }
  const event = events.find((item) => item.id === id);
  if (!event) {
    toast('Event not found. Refresh the page and try again.');
    return;
  }
  $('eventId').value = event.id;
  $('eventTitle').value = event.title;
  $('eventDate').value = event.date;
  $('eventDate').removeAttribute('min');
  $('eventStartTime').value = event.startTime || '09:00';
  $('eventEndDate').removeAttribute('min');
  $('eventEndDate').value = event.endDate || event.date;
  $('eventEndTime').value = event.endTime || '23:59';
  $('eventCategory').value = event.category || 'Campus event';
  $('eventBranch').value = event.organizingBranch || '';
  $('eventVenue').value = event.venue || '';
  $('eventDescription').value = event.description;
  $('eventImage').value = '';
  $('eventFormTitle').textContent = 'Edit published event';
  $('eventSubmit').textContent = 'Save event changes';
  $('eventCancelEdit').classList.remove('hidden');
  $('eventForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function resetEventForm() {
  $('eventForm').reset();
  $('eventId').value = '';
  $('eventDate').min = localDate;
  $('eventStartTime').value = '09:00';
  $('eventEndDate').min = localDate;
  $('eventCategory').value = 'Campus event';
  $('eventBranch').value = '';
  $('eventFormTitle').textContent = 'Publish a campus event';
  $('eventSubmit').textContent = 'Publish event';
  $('eventCancelEdit').classList.add('hidden');
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read that image. Please try again.'));
    reader.readAsDataURL(file);
  });
}

document.querySelectorAll('[data-page]').forEach((button) => {
  button.addEventListener('click', () => showPage(button.dataset.page));
});
$('eventSearch').addEventListener('input', renderEvents);
$('eventTimelineFilter').addEventListener('change', renderEvents);
$('eventCategoryFilter').addEventListener('change', renderEvents);
$('eventBranchFilter').addEventListener('change', renderEvents);
$('adminBookingSearch').addEventListener('input', renderAdminBookings);
$('adminBookingStatus').addEventListener('change', renderAdminBookings);
$('eventDate').addEventListener('change', () => {
  $('eventEndDate').min = $('eventDate').value || localDate;
  if ($('eventEndDate').value < $('eventDate').value) {
    $('eventEndDate').value = $('eventDate').value;
  }
});

$('portalBtn').addEventListener('click', () => currentUser ? showPage('portal') : showAuthModal());
document.querySelectorAll('[data-password-toggle]').forEach((button) => {
  button.addEventListener('click', () => {
    const passwordInput = $(button.dataset.passwordToggle);
    const isVisible = passwordInput.type === 'password';
    passwordInput.type = isVisible ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(isVisible));
    button.setAttribute('aria-label', isVisible ? 'Hide password' : 'Show password');
  });
});
$('authModal').addEventListener('click', (event) => {
  if (event.target === $('authModal')) closeAuthModal();
});
$('authClose').addEventListener('click', closeAuthModal);
$('authChooseStudent').addEventListener('click', () => chooseAuthRole('student'));
$('authChooseAdmin').addEventListener('click', () => chooseAuthRole('admin'));
$('authBack').addEventListener('click', () => {
  clearLoginError('student');
  $('studentAuthPanel').classList.add('hidden');
  $('adminAuthPanel').classList.add('hidden');
  $('authRolePicker').classList.remove('hidden');
  $('authTitle').textContent = 'Choose your portal';
});
$('authBackAdmin').addEventListener('click', () => {
  clearLoginError('admin');
  $('adminAuthPanel').classList.add('hidden');
  $('authRolePicker').classList.remove('hidden');
  $('authTitle').textContent = 'Choose your portal';
});
$('studentLoginTab').addEventListener('click', () => setStudentAuthView('login'));
$('studentRegisterTab').addEventListener('click', () => setStudentAuthView('register'));
$('studentLoginForm').addEventListener('submit', (event) => {
  event.preventDefault();
  loginStudent();
});
$('studentRegisterForm').addEventListener('submit', (event) => {
  event.preventDefault();
  registerStudent();
});
$('adminLoginForm').addEventListener('submit', (event) => {
  event.preventDefault();
  loginAdmin();
});
$('studentLoginForm').addEventListener('input', () => clearLoginError('student'));
$('adminLoginForm').addEventListener('input', () => clearLoginError('admin'));
$('authModal').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeAuthModal();
});
$('rejectForm').addEventListener('submit', submitBookingRejection);
$('rejectClose').addEventListener('click', closeRejectModal);
$('rejectCancel').addEventListener('click', closeRejectModal);
$('rejectModal').addEventListener('click', (event) => {
  if (event.target === $('rejectModal')) closeRejectModal();
});
$('rejectModal').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeRejectModal();
});
$('bookingActionForm').addEventListener('submit', submitBookingAction);
$('bookingActionClose').addEventListener('click', closeBookingActionModal);
$('bookingActionCancel').addEventListener('click', closeBookingActionModal);
$('bookingActionModal').addEventListener('click', (event) => {
  if (event.target === $('bookingActionModal')) closeBookingActionModal();
});
$('bookingActionModal').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeBookingActionModal();
});
$('switchRole').addEventListener('click', () => {
  if (currentUser) {
    logout();
  } else {
    showAuthModal();
  }
});

$('bookingForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentUser || currentUser.role !== 'student') {
    toast('Please log in as a student before booking.');
    if (!currentUser) showAuthModal('student', 'booking');
    return;
  }
  const start = getTimeValue('start');
  const end = getTimeValue('end');
  const startMinutes = timeToMinutes($('startHour').value, $('startMinute').value, $('startPeriod').value);
  const endMinutes = timeToMinutes($('endHour').value, $('endMinute').value, $('endPeriod').value);
  if (startMinutes === null || endMinutes === null) {
    toast('Please select a start and end time, including AM or PM.');
    return;
  }
  if (endMinutes <= startMinutes) {
    toast('End time must be later than start time.');
    return;
  }

  const payload = {
    hall: $('hall').value,
    eventType: $('eventType').value,
    branch: $('bookingBranch').value.trim(),
    academicYear: $('academicYear').value,
    date: $('bookingDate').value,
    attendees: $('attendees').value,
    start,
    end,
    purpose: $('eventPurpose').value.trim()
  };

  try {
    await api('/bookings', { method: 'POST', body: JSON.stringify(payload) });
    event.target.reset();
    fillStudentProfile();
    await refreshData();
    toast('Request sent! It is now pending admin review.');
  } catch (error) {
    toast(error.message);
  }
});

let verifiedAvailability = null;

function hideBookingDetails() {
  verifiedAvailability = null;
  $('bookingDetails').classList.add('hidden');
  $('availabilityDecision').classList.add('hidden');
  $('tryAlternativeHall').classList.add('hidden');
}

function invalidateAvailability() {
  if (!verifiedAvailability) return;
  hideBookingDetails();
  const result = $('availabilityResult');
  result.className = 'availability-result show unavailable';
  result.textContent = 'Your selection changed. Check availability again before continuing.';
}

$('availabilityForm').addEventListener('input', invalidateAvailability);
$('availabilityForm').addEventListener('change', invalidateAvailability);
$('availabilityDate').addEventListener('input', () => {
  $('availabilityCalendar').value = parseAvailabilityDate($('availabilityDate').value.trim()) || '';
});
$('availabilityCalendar').addEventListener('change', () => {
  if (!$('availabilityCalendar').value) return;
  $('availabilityDate').value = formatAvailabilityDate($('availabilityCalendar').value);
  $('availabilityDate').dispatchEvent(new Event('input', { bubbles: true }));
});

$('availabilityForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  hideBookingDetails();
  const result = $('availabilityResult');
  result.className = 'availability-result show';
  result.textContent = 'Checking availability…';
  const date = parseAvailabilityDate($('availabilityDate').value.trim());
  if (!date) {
    result.classList.add('unavailable');
    result.textContent = 'Enter a valid date in DD-MM-YYYY format. The date must be today or later.';
    return;
  }
  const checkedSlot = {
    hall: $('availabilityHall').value,
    date,
    start: getAvailabilityTimeValue('availabilityStart'),
    end: getAvailabilityTimeValue('availabilityEnd')
  };
  const startMinutes = checkedSlot.start
    ? Number(checkedSlot.start.slice(0, 2)) * 60 + Number(checkedSlot.start.slice(3, 5))
    : null;
  const endMinutes = checkedSlot.end
    ? Number(checkedSlot.end.slice(0, 2)) * 60 + Number(checkedSlot.end.slice(3, 5))
    : null;
  if (startMinutes === null || endMinutes === null) {
    result.classList.add('unavailable');
    result.textContent = 'Enter valid start and end times, including AM or PM.';
    return;
  }
  if (endMinutes <= startMinutes) {
    result.classList.add('unavailable');
    result.textContent = 'End time must be later than start time.';
    return;
  }
  try {
    const params = new URLSearchParams(checkedSlot);
    const availability = await api(`/availability?${params}`);
    const slotIsCurrent = Object.entries(checkedSlot).every(([key, value]) => {
      const field = key === 'hall' ? 'availabilityHall'
        : key === 'date' ? 'availabilityDate'
          : key === 'start' ? 'availabilityStart' : 'availabilityEnd';
      return key === 'start' || key === 'end'
        ? getAvailabilityTimeValue(field) === value
        : key === 'date'
          ? parseAvailabilityDate($(field).value.trim()) === value
          : $(field).value === value;
    });
    if (!slotIsCurrent) {
      result.classList.add('unavailable');
      result.textContent = 'Your availability selection changed. Check the updated time again.';
      return;
    }
    result.classList.add(availability.available ? 'available' : 'unavailable');
    if (availability.available) {
      verifiedAvailability = checkedSlot;
      result.textContent = 'This hall is available for your selected time.';
      $('availabilityDecision').classList.remove('hidden');
    } else {
      result.textContent = 'Sorry, but this hall is booked for that time. Please check with the alternative hall.';
      $('tryAlternativeHall').classList.remove('hidden');
    }
  } catch (error) {
    result.classList.add('unavailable');
    result.textContent = error.message;
  }
});

function continueWithAvailableBooking() {
  if (!verifiedAvailability) return;
  $('hall').value = verifiedAvailability.hall;
  $('bookingDate').value = verifiedAvailability.date;
  const setTime = (prefix, value) => {
    const [hourText, minute] = value.split(':');
    const hour = Number(hourText);
    $(`${prefix}Hour`).value = String(hour % 12 || 12).padStart(2, '0');
    $(`${prefix}Minute`).value = minute;
    $(`${prefix}Period`).value = hour < 12 ? 'AM' : 'PM';
  };
  setTime('start', verifiedAvailability.start);
  setTime('end', verifiedAvailability.end);
  $('bookingDetails').classList.remove('hidden');
  $('availabilityDecision').classList.add('hidden');
  $('bookingDetails').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('confirmBookingYes').addEventListener('click', continueWithAvailableBooking);
$('confirmBookingNo').addEventListener('click', () => {
  $('availabilityDecision').classList.add('hidden');
  const result = $('availabilityResult');
  result.className = 'availability-result show neutral';
  result.textContent = 'No problem. We are ready whenever you need to book.';
});

$('tryAlternativeHall').addEventListener('click', () => {
  $('availabilityHall').value = $('availabilityHall').value === 'Auditorium'
    ? 'Seminar Hall'
    : 'Auditorium';
  $('tryAlternativeHall').classList.add('hidden');
  const result = $('availabilityResult');
  result.className = 'availability-result show neutral';
  result.textContent = 'Alternative hall selected. Check availability again for this hall.';
  $('availabilityHall').focus();
});

$('booking').addEventListener('click', (event) => {
  const button = event.target.closest('[data-alternative-hall]');
  if (!button) return;
  $('availabilityHall').value = button.dataset.alternativeHall;
  $('availabilityForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('availabilityHall').focus({ preventScroll: true });
});

$('bookingForm').addEventListener('change', (event) => {
  const availabilityField = {
    hall: 'availabilityHall',
    bookingDate: 'availabilityDate'
  }[event.target.id];
  if (availabilityField) {
    $(availabilityField).value = availabilityField === 'availabilityDate'
      ? formatAvailabilityDate(event.target.value)
      : event.target.value;
    if (availabilityField === 'availabilityDate') {
      $('availabilityCalendar').value = event.target.value;
    }
  }
  if (['hall', 'bookingDate', 'startHour', 'startMinute', 'startPeriod', 'endHour', 'endMinute', 'endPeriod'].includes(event.target.id)) {
    hideBookingDetails();
    const result = $('availabilityResult');
    result.className = 'availability-result show unavailable';
    result.textContent = 'Booking details changed. Check availability again before continuing.';
    $('availabilityForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
});

$('maintenanceForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/maintenance', {
      method: 'POST',
      body: JSON.stringify({
        hall: $('maintenanceHall').value,
        date: $('maintenanceDate').value,
        start: $('maintenanceStart').value,
        end: $('maintenanceEnd').value,
        reason: $('maintenanceReason').value.trim()
      })
    });
    event.target.reset();
    await refreshData();
    toast('Maintenance scheduled. The selected time is now unavailable for booking.');
  } catch (error) {
    toast(error.message);
  }
});

async function removeMaintenance(id) {
  if (!currentUser || currentUser.role !== 'admin') {
    toast('Admin login is required to manage maintenance.');
    showAuthModal('admin');
    return;
  }
  if (!window.confirm('Remove this maintenance block and make the time available again?')) return;
  try {
    await api(`/maintenance/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await refreshData();
    toast('Maintenance schedule removed.');
  } catch (error) {
    toast(error.message);
  }
}

$('eventForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentUser || currentUser.role !== 'admin') {
    toast('Admin login is required to publish events.');
    showAuthModal('admin');
    return;
  }
  const file = $('eventImage').files[0];
  if (file && !file.type.startsWith('image/')) {
    toast('Please select an image file.');
    return;
  }
  if (file && file.size > 5 * 1024 * 1024) {
    toast('Please use an image no larger than 5 MB.');
    return;
  }
  if ($('eventEndDate').value < $('eventDate').value) {
    toast('Event end date cannot be before its start date.');
    $('eventEndDate').focus();
    return;
  }

  try {
    const payload = {
      title: $('eventTitle').value.trim(),
      date: $('eventDate').value,
      startTime: $('eventStartTime').value,
      endDate: $('eventEndDate').value,
      endTime: $('eventEndTime').value,
      venue: $('eventVenue').value.trim(),
      description: $('eventDescription').value.trim(),
      category: $('eventCategory').value,
      organizingBranch: $('eventBranch').value
    };
    if (file) payload.image = await readImage(file);
    const eventId = $('eventId').value;
    await api(eventId ? `/events/${encodeURIComponent(eventId)}` : '/events', {
      method: eventId ? 'PUT' : 'POST',
      body: JSON.stringify(payload)
    });

    resetEventForm();
    await refreshData();
    toast(eventId ? 'Event updated.' : 'Event published and visible on the Events page.');
  } catch (error) {
    toast(error.message);
  }
});

function downloadExcelFile(endpoint, fallbackMessage) {
  if (!currentUser || currentUser.role !== 'admin') {
    toast('Administrator sign-in is required to download this file.');
    return;
  }

  try {
    const link = document.createElement('a');
    link.href = `${API_BASE}${endpoint}`;
    link.tabIndex = -1;
    link.setAttribute('aria-hidden', 'true');
    link.style.position = 'fixed';
    link.style.left = '-10000px';
    document.body.append(link);
    link.click();
    link.remove();
    toast('Download requested. Check your browser Downloads or Files app.');
  } catch (error) {
    toast(`${fallbackMessage} ${error.message}`);
  }
}

function downloadBookingsExcel() {
  return downloadExcelFile(
    '/admin/bookings.xlsx',
    'Could not export booking details.'
  );
}

function downloadAccountsExcel() {
  return downloadExcelFile(
    '/admin/accounts.xlsx',
    'Could not export student login details.'
  );
}

function populateTimeSelectors() {
  for (const prefix of ['start', 'end']) {
    const hourSelect = $(`${prefix}Hour`);
    const minuteSelect = $(`${prefix}Minute`);
    hourSelect.innerHTML = '<option value="">Hour</option>' +
      Array.from({ length: 12 }, (_, index) => {
        const value = String(index + 1).padStart(2, '0');
        return `<option value="${value}">${index + 1}</option>`;
      }).join('');
    minuteSelect.innerHTML = '<option value="">Min</option>' +
      Array.from({ length: 60 }, (_, minute) => {
        const value = String(minute).padStart(2, '0');
        return `<option value="${value}">${value}</option>`;
      }).join('');
  }
}

function timeToMinutes(hour, minute, period) {
  if (!hour || !minute || !period) return null;
  let hours = Number(hour) % 12;
  if (period === 'PM') hours += 12;
  return hours * 60 + Number(minute);
}

function parseAvailabilityDate(value) {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value);
  if (!match) return null;
  const [, dayText, monthText, yearText] = match;
  const day = Number(dayText);
  const month = Number(monthText);
  const year = Number(yearText);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  const isoDate = `${yearText}-${monthText}-${dayText}`;
  return isoDate >= localDate ? isoDate : null;
}

function formatAvailabilityDate(isoDate) {
  const [year, month, day] = isoDate.split('-');
  return `${day}-${month}-${year}`;
}

function getAvailabilityTimeValue(prefix) {
  const hourValue = $(`${prefix}Hour`).value;
  const minuteValue = $(`${prefix}Minute`).value;
  if (!hourValue || !minuteValue) return null;
  const hour = Number(hourValue);
  const minute = Number(minuteValue);
  const period = $(`${prefix}Period`).value;
  if (!Number.isInteger(hour) || hour < 1 || hour > 12 ||
      !Number.isInteger(minute) || minute < 0 || minute > 59 ||
      !['AM', 'PM'].includes(period)) {
    return null;
  }
  const minuteOfDay = (hour % 12 + (period === 'PM' ? 12 : 0)) * 60 + minute;
  return `${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
}

function getTimeValue(prefix) {
  const hour = $(`${prefix}Hour`).value;
  const minute = $(`${prefix}Minute`).value;
  const period = $(`${prefix}Period`).value;
  const minuteOfDay = timeToMinutes(hour, minute, period);
  if (minuteOfDay === null) return '';
  return `${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
}

function initializeMotion() {
  const progress = document.createElement('div');
  progress.className = 'scroll-progress';
  progress.setAttribute('aria-hidden', 'true');
  document.body.append(progress);

  let frame = 0;
  const updateProgress = () => {
    frame = 0;
    const scrollableHeight = document.documentElement.scrollHeight - window.innerHeight;
    const progressValue = scrollableHeight > 0 ? window.scrollY / scrollableHeight : 0;
    progress.style.setProperty('--scroll-progress', String(Math.min(1, Math.max(0, progressValue))));
  };
  window.addEventListener('scroll', () => {
    if (!frame) frame = window.requestAnimationFrame(updateProgress);
  }, { passive: true });
  window.addEventListener('resize', updateProgress, { passive: true });
  updateProgress();

  const revealTargets = document.querySelectorAll(
    '.section-head,.feature,.hall-card,.panel,.info-card,.quote,.location-card,.event-card,.stat,.sidepanel'
  );
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !('IntersectionObserver' in window)) {
    return;
  }

  const observer = new IntersectionObserver((entries, currentObserver) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      currentObserver.unobserve(entry.target);
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -24px 0px' });

  window.motionObserver = observer;
  revealTargets.forEach((element) => {
    element.classList.add('scroll-reveal');
    observer.observe(element);
  });
}

window.showPage = showPage;
window.pickHall = pickHall;
window.loginStudent = loginStudent;
window.loginAdmin = loginAdmin;
window.registerStudent = registerStudent;
window.showAuthModal = showAuthModal;
window.chooseAuthRole = chooseAuthRole;
window.logout = logout;
window.decideBooking = decideBooking;
window.decideCancellationRequest = decideCancellationRequest;
window.cancelMyBooking = cancelMyBooking;
window.downloadEventCalendar = downloadEventCalendar;
window.deleteEvent = deleteEvent;
window.editEvent = editEvent;
window.removeMaintenance = removeMaintenance;

const today = new Date();
const localDate = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
$('availabilityDate').type = 'text';
$('availabilityDate').inputMode = 'text';
$('availabilityDate').placeholder = 'DD-MM-YYYY';
$('availabilityDate').pattern = '\\d{2}-\\d{2}-\\d{4}';
$('availabilityDate').title = 'Enter date as DD-MM-YYYY, for example 25-12-2026';
$('availabilityDate').setAttribute('aria-describedby', 'availabilityDateHelp');
$('availabilityDate').insertAdjacentHTML('afterend', '<small id="availabilityDateHelp" class="field-help">Type DD-MM-YYYY or choose a date from the calendar.</small>');
$('availabilityCalendar').min = localDate;
$('bookingDate').min = localDate;
$('eventDate').min = localDate;
$('eventEndDate').min = localDate;
$('maintenanceDate').min = localDate;
populateTimeSelectors();
$('eventCancelEdit').addEventListener('click', resetEventForm);
$('exportBookings').addEventListener('click', downloadBookingsExcel);
$('exportAccounts').addEventListener('click', downloadAccountsExcel);

initializeMotion();

async function startApp() {
  try {
    const session = await api('/auth/me');
    currentUser = session.user;
    if (currentUser) {
      $('portalBtn').textContent = currentUser.role === 'admin' ? 'Admin dashboard' : 'Student portal';
    }
    fillStudentProfile();
  } catch (error) {
    if (error.status !== 401) {
      toast(`Could not check your login: ${error.message}`);
    }
  }

  try {
    await refreshData();
    if (new URLSearchParams(window.location.search).get('portal') === 'admin') {
      if (currentUser?.role === 'admin') showPage('portal');
      else showAuthModal('admin');
    }
  } catch (error) {
    toast(`Could not load HallConnect data: ${error.message}`);
  }
}

startApp();
const synchronizeCampusData = () => {
  if (document.visibilityState !== 'visible') return;
  refreshData().catch((error) => {
    console.error('Could not synchronize campus data.', error);
  });
};
window.setInterval(synchronizeCampusData, 30 * 1000);
document.addEventListener('visibilitychange', synchronizeCampusData);
