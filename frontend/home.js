const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const API_BASE = LOCAL_HOSTS.has(window.location.hostname) && window.location.port !== '5000'
  ? `${window.location.protocol}//${window.location.hostname}:5000/api`
  : '/api';
const apiStatus = document.getElementById('apiStatus');
const installAppButton = document.getElementById('installAppButton');
let currentUser = null;
let authFlowOpen = false;
let authPanelDismissed = true;
let selectedAuthRole = null;
let signinScrollPosition = 0;
let bodyScrollLockStyles = null;
let deferredInstallPrompt = null;
let campusEvents = [];
let campusSchedule = [];
let todaysCampusData = { todaysBookings: [], cancellations: [] };
let studentBookings = [];
let adminBookings = [];
let studentNotifications = [];
let maintenanceRecords = [];
let adminEvents = [];
let publicEventSignature = '';
let availabilityCheckVersion = 0;
let availabilityCheckTimer = null;
let publicAvailabilityCheckVersion = 0;
let publicAvailabilityCheckTimer = null;
let pendingAvailabilitySelection = null;

const PAGE_VIEWS_BY_HASH = {
  '#home': 'home',
  '#halls': 'halls',
  '#bookings': 'bookings',
  '#about': 'about',
  '#privacy': 'privacy',
  '#terms': 'terms'
};

function showPageView(hash) {
  const activeView = PAGE_VIEWS_BY_HASH[hash];
  if (!activeView) return;

  document.querySelectorAll('[data-page-view]').forEach((view) => {
    view.hidden = view.dataset.pageView !== activeView;
  });

  document.querySelectorAll('nav [data-page-target]').forEach((link) => {
    const isActive = link.dataset.pageTarget === activeView;
    link.classList.toggle('active', isActive);
    if (isActive) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  });
}

document.querySelectorAll(
  'a[href="#home"], a[href="#halls"], a[href="#bookings"], a[href="#about"], a[href="#privacy"], a[href="#terms"]'
)
  .forEach((link) => {
    link.addEventListener('click', () => showPageView(link.hash));
  });

window.addEventListener('hashchange', () => showPageView(window.location.hash));

const initialPageHash = PAGE_VIEWS_BY_HASH[window.location.hash]
  ? window.location.hash
  : '#home';
showPageView(initialPageHash);
if (initialPageHash !== '#home') {
  document.getElementById(PAGE_VIEWS_BY_HASH[initialPageHash]).scrollIntoView();
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  installAppButton.hidden = false;
});

installAppButton.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  await deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installAppButton.hidden = true;
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  installAppButton.hidden = true;
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' })
    .then((registration) => registration.update())
    .catch((error) => {
      console.error('Could not update the app service worker.', error);
    });
}

function setApiStatus(state, message) {
  apiStatus.dataset.state = state;
  apiStatus.textContent = message;
}

document.querySelectorAll('[data-password-toggle]').forEach((toggle) => {
  const input = document.getElementById(toggle.getAttribute('aria-controls'));
  const slash = toggle.querySelector('.password-eye-slash');
  toggle.addEventListener('click', () => {
    const showPassword = input.type === 'password';
    input.type = showPassword ? 'text' : 'password';
    toggle.setAttribute('aria-label', showPassword ? 'Hide password' : 'Show password');
    toggle.setAttribute('aria-pressed', String(showPassword));
    slash.hidden = !showPassword;
  });
});

async function apiRequest(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  } catch {
    throw new Error('Could not reach HallConnect. Confirm the backend is running.');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('The server returned an invalid response.');
  }

  if (!response.ok) {
    throw new Error(result.error || `The API returned HTTP ${response.status}.`);
  }

  return result;
}

function renderHalls(halls) {
  if (!Array.isArray(halls)) {
    throw new Error('The halls endpoint returned an invalid response.');
  }

  const cards = new Map(
    Array.from(document.querySelectorAll('[data-hall-card]'), (card) => [
      card.dataset.hallCard,
      card
    ])
  );
  const bookingHall = document.getElementById('bookingHall');
  const bookingSubmit = document.getElementById('bookingSubmit');
  const hallOptions = [new Option('Choose a hall', '')];
  let updatedCount = 0;

  for (const hall of halls) {
    if (!hall || typeof hall.id !== 'string' || typeof hall.name !== 'string' ||
        typeof hall.description !== 'string' || typeof hall.capacityLabel !== 'string' ||
        !Array.isArray(hall.features) || !hall.features.every((feature) => typeof feature === 'string')) {
      throw new Error('The halls endpoint returned invalid hall data.');
    }

    const option = new Option(
      /hall/i.test(hall.name) ? hall.name : `${hall.name} Hall`,
      hall.name
    );
    hallOptions.push(option);

    const card = cards.get(hall.id);
    if (!card) continue;

    const displayName = /hall/i.test(hall.name) ? hall.name : `${hall.name} Hall`;
    card.querySelector('[data-hall-name]').textContent = displayName;
    card.querySelector('[data-hall-description]').textContent = hall.description;
    card.querySelector('[data-hall-capacity]').textContent = hall.capacityLabel;
    card.querySelector('[data-hall-features]').textContent = hall.features.join(', ');
    card.querySelector('.hall-image').alt = `Vemana ${displayName}`;
    updatedCount += 1;
  }

  bookingHall.replaceChildren(...hallOptions);
  bookingHall.disabled = updatedCount === 0;
  bookingSubmit.disabled = updatedCount === 0;
  return updatedCount;
}

document.querySelector('.hall-container').addEventListener('click', (event) => {
  const link = event.target.closest('.details-btn');
  if (!link) return;
  const card = link.closest('[data-hall-card]');
  const hallName = card?.querySelector('[data-hall-name]')?.textContent.trim();
  const hall = hallName?.includes('Auditorium') ? 'Auditorium'
    : hallName?.includes('Seminar Hall') ? 'Seminar Hall' : '';
  if (!hall) return;
  document.getElementById('publicAvailabilityHall').value = hall;
  document.getElementById('bookingHall').value = hall;
});

async function loadPublicHomeData() {
  setApiStatus('checking', 'Checking backend connection...');

  try {
    const [health, halls, home, schedule, events, maintenance] = await Promise.all([
      apiRequest('/health'),
      apiRequest('/halls'),
      apiRequest('/home'),
      apiRequest('/schedule'),
      apiRequest('/events'),
      apiRequest('/maintenance/public')
    ]);

    if (!health || health.status !== 'ok') {
      throw new Error('The backend health check did not pass.');
    }

    const updatedCount = renderHalls(halls);
    todaysCampusData = home;
    campusSchedule = schedule;
    campusEvents = events;
    maintenanceRecords = maintenance;
    publicEventSignature = getEventSignature(events);
    renderCampusEvents();
    renderCampusSchedule();
    if (updatedCount === 0) {
      setApiStatus('warning', 'Backend connected, but no matching hall data was returned.');
      return;
    }

    setApiStatus('connected', `Connected to backend. ${updatedCount} halls loaded.`);
  } catch (error) {
    console.error('Could not load public HallConnect data.', error);
    setApiStatus('error', 'Backend unavailable. Showing the saved hall details.');
  }
}

function getEventSignature(events) {
  return events.map((event) => `${event.id}:${event.updatedAt || event.createdAt || ''}`).join('|');
}

async function refreshPublicSchedule() {
  const [home, schedule, maintenance, eventMetadata] = await Promise.all([
    apiRequest('/home'),
    apiRequest('/schedule'),
    apiRequest('/maintenance/public'),
    apiRequest('/events?metadata=1')
  ]);
  if (getEventSignature(eventMetadata) !== publicEventSignature) {
    campusEvents = await apiRequest('/events');
    publicEventSignature = getEventSignature(campusEvents);
    renderCampusEvents();
  }
  todaysCampusData = home;
  campusSchedule = schedule;
  maintenanceRecords = maintenance;
  renderCampusSchedule();
}

function createTextElement(tagName, className, value) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.textContent = value === undefined || value === null ? '' : String(value);
  return element;
}

function renderCampusEvents() {
  const container = document.getElementById('homeEvents');
  const search = document.getElementById('eventSearch').value.trim().toLocaleLowerCase();
  const categoryFilter = document.getElementById('eventCategoryFilter');
  const branchFilter = document.getElementById('eventBranchFilter');
  const timeline = document.getElementById('eventTimelineFilter').value;
  const categories = [...new Set(campusEvents.map((event) => event.category || 'Campus event'))].sort();
  const branches = [...new Set(campusEvents.map((event) => event.organizingBranch).filter(Boolean))].sort();
  const selectedCategory = categoryFilter.value;
  const selectedBranch = branchFilter.value;
  categoryFilter.replaceChildren(new Option('All event types', ''));
  branchFilter.replaceChildren(new Option('All branches', ''));
  categories.forEach((value) => categoryFilter.add(new Option(value, value)));
  branches.forEach((value) => branchFilter.add(new Option(value, value)));
  categoryFilter.value = categories.includes(selectedCategory) ? selectedCategory : '';
  branchFilter.value = branches.includes(selectedBranch) ? selectedBranch : '';

  const now = Date.now();
  const filtered = campusEvents.filter((event) => {
    const endDate = event.endDate || event.date;
    const ended = now >= new Date(`${endDate}T${event.endTime || '23:59'}:00+05:30`).getTime();
    const searchable = [
      event.title, event.description, event.venue, event.organizingBranch, event.category
    ].filter(Boolean).join(' ').toLocaleLowerCase();
    return (!categoryFilter.value || (event.category || 'Campus event') === categoryFilter.value) &&
      (!branchFilter.value || (event.organizingBranch || '') === branchFilter.value) &&
      (timeline === 'all' || (timeline === 'past' ? ended : !ended)) &&
      (!search || searchable.includes(search));
  });

  container.replaceChildren();
  filtered.forEach((event) => {
    const card = createTextElement('article', 'booking-record', '');
    if (typeof event.image === 'string' && event.image.startsWith('data:image/')) {
      const image = document.createElement('img');
      image.src = event.image;
      image.alt = event.title || 'Campus event poster';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.style.maxWidth = '100%';
      image.style.height = 'auto';
      card.append(image);
    }
    card.append(
      createTextElement('h4', '', event.title || 'Campus event'),
      createTextElement('p', '', `${event.category || 'Campus event'} · ${event.date || 'Date to be confirmed'}`),
      createTextElement('p', '', event.description || ''),
      createTextElement('p', '', `${formatTime12Hour(event.startTime || '09:00')}–${formatTime12Hour(event.endTime || '23:59')} · ${event.venue || 'Campus venue to be confirmed'}`)
    );
    if (event.organizingBranch) {
      card.append(createTextElement('p', '', `Organising branch: ${event.organizingBranch}`));
    }
    if (event.venue) {
      const directions = document.createElement('a');
      directions.className = 'about-link';
      directions.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${event.venue}, Vemana Institute of Technology, Bengaluru`)}`;
      directions.target = '_blank';
      directions.rel = 'noopener noreferrer';
      directions.textContent = 'Get directions';
      card.append(directions);
    }
    container.append(card);
  });
  const empty = document.getElementById('noCampusEvents');
  empty.hidden = filtered.length > 0;
  empty.textContent = campusEvents.length
    ? 'No events match your search and filters.'
    : 'No events published yet. Check back soon.';
}

function renderCampusSchedule() {
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const dateValues = Object.fromEntries(dateParts.map(({ type, value }) => [type, value]));
  const today = `${dateValues.year}-${dateValues.month}-${dateValues.day}`;
  const bookings = todaysCampusData.todaysBookings || [];
  const eventsToday = campusEvents.filter((event) =>
    event.date <= today && (event.endDate || event.date) >= today
  );
  const bookingContainer = document.getElementById('homeTodayBookings');
  const eventContainer = document.getElementById('homeTodayEvents');
  bookingContainer.replaceChildren();
  eventContainer.replaceChildren();
  bookings.forEach((booking) => {
    const card = createTextElement('article', 'booking-record', '');
    card.append(
      createTextElement('h4', '', booking.purpose || 'Campus booking'),
      createTextElement('p', '', `${booking.hall} · ${formatTime12Hour(booking.start)}–${formatTime12Hour(booking.end)}`),
      createTextElement('p', '', `Organised by ${booking.name || 'Student'} · ${booking.branch || 'Branch not provided'}`)
    );
    bookingContainer.append(card);
  });
  eventsToday.forEach((event) => {
    const card = createTextElement('article', 'booking-record', '');
    card.append(
      createTextElement('h4', '', event.title),
      createTextElement('p', '', `${formatTime12Hour(event.startTime || '09:00')}–${formatTime12Hour(event.endTime || '23:59')} · ${event.venue || 'Campus venue to be confirmed'}`),
      createTextElement('p', '', event.description || '')
    );
    eventContainer.append(card);
  });
  if (!bookings.length) bookingContainer.append(createTextElement('p', '', 'No approved hall bookings scheduled today.'));
  if (!eventsToday.length) eventContainer.append(createTextElement('p', '', 'No campus events scheduled today.'));

  const schedule = document.getElementById('homeScheduleList');
  schedule.replaceChildren();
  campusSchedule.forEach((item) => {
    const card = createTextElement('article', 'booking-record', '');
    const time = item.start && item.end
      ? ` · ${formatTime12Hour(item.start)}–${formatTime12Hour(item.end)}`
      : '';
    card.append(
      createTextElement('h4', '', item.title),
      createTextElement('p', '', `${item.type === 'booking' ? 'Approved hall booking' : item.type === 'maintenance' ? 'Hall maintenance' : 'Campus event'} · ${item.date}${item.endDate && item.endDate !== item.date ? `–${item.endDate}` : ''}${time}`),
      createTextElement('p', '', [item.hall, item.branch, item.organizer && `Organised by ${item.organizer}`].filter(Boolean).join(' · '))
    );
    schedule.append(card);
  });
  if (!campusSchedule.length) schedule.append(createTextElement('p', '', 'No upcoming events, bookings, or maintenance schedules.'));
}

function setFormMessage(id, state, message) {
  const element = document.getElementById(id);
  element.dataset.state = state;
  element.textContent = message;
}

function renderSession() {
  const isSignedIn = Boolean(currentUser);
  const isStudent = isSignedIn && currentUser.role === 'student';
  const isAdmin = isSignedIn && currentUser.role === 'admin';
  const signin = document.getElementById('signin');
  const shouldShowSignin = !authPanelDismissed && (isSignedIn || authFlowOpen);
  if (shouldShowSignin && signin.hidden) {
    signinScrollPosition = window.scrollY;
    bodyScrollLockStyles = {
      position: document.body.style.position,
      top: document.body.style.top,
      width: document.body.style.width
    };
    document.body.style.position = 'fixed';
    document.body.style.top = `-${signinScrollPosition}px`;
    document.body.style.width = '100%';
  } else if (!shouldShowSignin && !signin.hidden) {
    document.body.style.position = bodyScrollLockStyles.position;
    document.body.style.top = bodyScrollLockStyles.top;
    document.body.style.width = bodyScrollLockStyles.width;
    bodyScrollLockStyles = null;
    requestAnimationFrame(() => window.scrollTo(0, signinScrollPosition));
  }
  signin.hidden = !shouldShowSignin;
  document.body.classList.toggle('signin-open', shouldShowSignin);
  document.getElementById('authHeading').textContent = isSignedIn ? 'Your account' : 'Sign in';
  document.getElementById('authIntro').hidden = isSignedIn;
  document.getElementById('authRoleChooser').hidden = isSignedIn || selectedAuthRole !== null;
  document.getElementById('studentAuthView').hidden = isSignedIn || selectedAuthRole !== 'student';
  document.getElementById('adminAuthView').hidden = isSignedIn || selectedAuthRole !== 'admin';
  document.getElementById('accountPanel').hidden = !isSignedIn;
  document.getElementById('bookingPanel').hidden = !isStudent;
  document.getElementById('bookingAccessNotice').hidden = isSignedIn;
  document.getElementById('myBookingsPanel').hidden = !isStudent;
  document.getElementById('adminDashboard').hidden = !isAdmin;
  document.getElementById('studentProfilePanel').hidden = !isStudent;
  document.getElementById('studentNotificationsPanel').hidden = !isStudent;

  if (!isSignedIn) {
    document.getElementById('accountName').textContent = '';
    document.getElementById('accountEmail').textContent = '';
    setFormMessage('authMessage', '', '');
    return;
  }

  document.getElementById('accountName').textContent = currentUser.name;
  document.getElementById('accountEmail').textContent = currentUser.email;
  if (isStudent) {
    renderStudentProfile();
    const branchInput = document.getElementById('bookingBranch');
    const yearInput = document.getElementById('academicYear');
    if (!branchInput.value) branchInput.value = currentUser.branch || '';
    if (!yearInput.value) yearInput.value = currentUser.academicYear || '';
  }
  if (isStudent) {
    setFormMessage('authMessage', 'success', `Signed in as ${currentUser.name}.`);
  } else if (isAdmin) {
    setFormMessage('authMessage', 'success', 'Signed in as administrator.');
  } else {
    setFormMessage('authMessage', 'error', 'A student account is required to request a booking.');
  }
}

document.getElementById('signInLink').addEventListener('click', (event) => {
  event.preventDefault();
  authPanelDismissed = false;
  if (!currentUser) authFlowOpen = true;
  selectedAuthRole = null;
  renderSession();
  document.getElementById(currentUser ? 'closeSignIn' : 'chooseStudentAuth').focus();
});

document.querySelectorAll('[data-auth-role]').forEach((button) => {
  button.addEventListener('click', () => {
    selectedAuthRole = button.dataset.authRole;
    if (selectedAuthRole === 'student') {
      document.getElementById('loginForm').hidden = false;
      document.getElementById('registerForm').hidden = true;
    }
    renderSession();
    document.getElementById(
      selectedAuthRole === 'student' ? 'loginEmail' : 'adminLoginEmail'
    ).focus();
  });
});

document.querySelectorAll('[data-auth-back]').forEach((button) => {
  button.addEventListener('click', () => {
    if (selectedAuthRole === 'student') {
      document.getElementById('loginForm').hidden = false;
      document.getElementById('registerForm').hidden = true;
    }
    selectedAuthRole = null;
    renderSession();
    document.getElementById('chooseStudentAuth').focus();
  });
});

document.getElementById('showRegisterForm').addEventListener('click', () => {
  document.getElementById('loginForm').hidden = true;
  document.getElementById('registerForm').hidden = false;
  document.getElementById('registerName').focus();
});

document.getElementById('backToStudentLogin').addEventListener('click', () => {
  document.getElementById('registerForm').hidden = true;
  document.getElementById('loginForm').hidden = false;
  document.getElementById('loginEmail').focus();
});

function closeSignIn() {
  authFlowOpen = false;
  authPanelDismissed = true;
  selectedAuthRole = null;
  renderSession();
  document.getElementById('signInLink').focus({ preventScroll: true });
}

document.getElementById('closeSignIn').addEventListener('click', closeSignIn);

document.getElementById('signin').addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closeSignIn();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !document.getElementById('signin').hidden) {
    closeSignIn();
  }
});

function renderBookings(bookings) {
  if (!Array.isArray(bookings)) {
    throw new Error('The bookings endpoint returned an invalid response.');
  }

  studentBookings = bookings;
  const container = document.getElementById('myBookingsList');
  container.replaceChildren();
  const search = document.getElementById('bookingHistorySearch').value.trim().toLocaleLowerCase();
  const selectedStatus = document.getElementById('bookingHistoryStatus').value;
  const filtered = bookings.filter((booking) => {
    const text = [
      booking.purpose, booking.eventType, booking.hall, booking.date,
      booking.eventDate, booking.status, booking.rejectionNote, booking.decisionNote
    ].filter(Boolean).join(' ').toLocaleLowerCase();
    return (!selectedStatus || booking.status === selectedStatus) &&
      (!search || text.includes(search));
  });
  if (filtered.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = bookings.length
      ? 'No booking requests match your search and status filter.'
      : 'You have no booking requests yet.';
    container.append(empty);
    return;
  }

  const wrapper = document.createElement('div');
  wrapper.className = 'booking-table-wrap';

  for (const booking of filtered) {
    if (!booking || typeof booking !== 'object') {
      throw new Error('The bookings endpoint returned invalid booking data.');
    }

    const statusText = booking.status || 'Pending';
    const startTime = booking.start || booking.startTime ||
      (typeof booking.timeSlot === 'string' ? booking.timeSlot.split(/\s*[-–]\s*/, 2)[0] : '');
    const endTime = booking.end || booking.endTime ||
      (typeof booking.timeSlot === 'string' ? booking.timeSlot.split(/\s*[-–]\s*/, 2)[1] : '');
    const displayedTime = startTime && endTime
      ? `${formatTime12Hour(startTime)}–${formatTime12Hour(endTime)}`
      : booking.timeSlot || 'Not provided';

    let response = 'Waiting for admin review';
    if (statusText === 'Approved') response = 'Booking approved by the admin';
    if (statusText === 'Rejected') response = booking.rejectionNote || 'No rejection reason provided';
    if (statusText === 'Cancelled') response = booking.cancellationNote || 'Booking cancelled';
    if (statusText === 'Approved' && booking.decisionNote) response = booking.decisionNote;

    const table = document.createElement('table');
    table.className = 'booking-table booking-table-vertical';

    const tbody = document.createElement('tbody');
    const values = [
      ['Event', booking.purpose || booking.eventType || 'Hall booking'],
      ['Hall', booking.hall || 'Not provided'],
      ['Date', booking.date || booking.eventDate || 'Not provided'],
      ['Time', displayedTime],
      ['Status', statusText],
      ['Reason / response', response],
      ['Cancellation request', booking.cancellationRequest
        ? `${booking.cancellationRequest.status}${booking.cancellationRequest.adminNote ? `: ${booking.cancellationRequest.adminNote}` : ''}`
        : 'None']
    ];

    values.forEach(([label, value]) => {
      const row = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = label;
      const td = document.createElement('td');

      if (label === 'Status') {
        const status = document.createElement('span');
        status.className = 'booking-status';
        status.dataset.status = statusText.toLowerCase();
        status.textContent = statusText;
        td.append(status);
      } else {
        td.textContent = String(value);
      }

      if (label === 'Reason / response') td.className = 'booking-table-reason';
      row.append(th, td);
      tbody.append(row);
    });

    table.append(tbody);
    wrapper.append(table);

    if (['Pending', 'Approved'].includes(statusText) &&
        booking.cancellationRequest?.status !== 'Pending') {
      const cancelButton = createTextElement('button', 'action-button secondary-button', 'Request cancellation');
      cancelButton.type = 'button';
      cancelButton.dataset.cancelBooking = booking.id;
      wrapper.append(cancelButton);
    }
    if (Array.isArray(booking.decisionHistory) && booking.decisionHistory.length) {
      const history = document.createElement('details');
      const summary = createTextElement('summary', '', 'Complete booking history');
      const historyList = document.createElement('ul');
      booking.decisionHistory.forEach((entry) => {
        const item = document.createElement('li');
        const timestamp = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : '';
        item.textContent = [timestamp, entry.status, entry.note].filter(Boolean).join(' · ');
        historyList.append(item);
      });
      history.append(summary, historyList);
      wrapper.append(history);
    }
  }

  container.append(wrapper);
}

async function refreshBookings() {
  const bookings = await apiRequest('/bookings');
  renderBookings(bookings);
}

function renderStudentProfile() {
  const container = document.getElementById('studentProfileDetails');
  container.replaceChildren();
  const profile = [
    ['Name', currentUser.name],
    ['Student ID', currentUser.studentId],
    ['Email', currentUser.email],
    ['Branch / department', currentUser.branch || 'Not added to a booking yet'],
    ['Academic year', currentUser.academicYear || 'Not added to a booking yet'],
    ['Account type', 'Student']
  ];
  profile.forEach(([label, value]) => {
    const card = createTextElement('article', 'booking-record', '');
    card.append(
      createTextElement('strong', '', label),
      createTextElement('p', '', value || 'Not provided')
    );
    container.append(card);
  });
}

function renderStudentNotifications() {
  const container = document.getElementById('studentNotifications');
  const filter = document.getElementById('notificationFilter').value;
  const filtered = studentNotifications.filter((item) =>
    filter === 'all' || (filter === 'read' ? Boolean(item.readAt) : !item.readAt)
  );
  container.replaceChildren();
  if (!filtered.length) {
    container.append(createTextElement('p', '', studentNotifications.length
      ? 'No notifications match this filter.'
      : 'No notifications yet.'));
    return;
  }
  filtered.forEach((notification) => {
    const card = createTextElement('article', 'booking-record', '');
    card.append(
      createTextElement('h4', '', notification.title || 'HallConnect update'),
      createTextElement('p', '', notification.message || ''),
      createTextElement('p', '', notification.createdAt
        ? new Date(notification.createdAt).toLocaleString()
        : '')
    );
    const button = createTextElement(
      'button',
      'action-button secondary-button',
      notification.readAt ? 'Mark unread' : 'Mark read'
    );
    button.type = 'button';
    button.dataset.notificationId = notification.id;
    button.dataset.notificationRead = String(!notification.readAt);
    card.append(button);
    container.append(card);
  });
}

async function refreshStudentNotifications() {
  studentNotifications = await apiRequest('/notifications');
  renderStudentNotifications();
}

async function refreshStudentDashboard() {
  const [bookings] = await Promise.all([
    apiRequest('/bookings'),
    refreshStudentNotifications()
  ]);
  renderBookings(bookings);
}

window.setInterval(async () => {
  if (currentUser?.role === 'student') {
    try {
      await refreshStudentDashboard();
    } catch (error) {
      if (error.status === 401) {
        currentUser = null;
        studentBookings = [];
        studentNotifications = [];
        renderBookings([]);
        renderStudentNotifications();
        renderSession();
        return;
      }
      console.error('Could not refresh the student dashboard.', error);
    }
  }
}, 15000);

function renderAdminBookings(bookings) {
  if (!Array.isArray(bookings)) {
    throw new Error('The admin bookings endpoint returned an invalid response.');
  }

  const container = document.getElementById('adminBookingList');
  adminBookings = bookings;
  container.replaceChildren();
  const search = document.getElementById('adminBookingSearch').value.trim().toLocaleLowerCase();
  const selectedStatus = document.getElementById('adminBookingStatus').value;
  const filtered = bookings.filter((booking) => {
    const text = [
      booking.name, booking.applicantName, booking.studentId, booking.branch,
      booking.eventType, booking.purpose, booking.hall, booking.date, booking.eventDate
    ].filter(Boolean).join(' ').toLocaleLowerCase();
    return (!selectedStatus || booking.status === selectedStatus) &&
      (!search || text.includes(search));
  });
  if (filtered.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = bookings.length
      ? 'No booking requests match your search and status filter.'
      : 'No booking requests have been submitted.';
    container.append(empty);
    return;
  }

  for (const booking of filtered) {
    if (!booking || typeof booking !== 'object') {
      throw new Error('The admin bookings endpoint returned invalid booking data.');
    }

    const record = document.createElement('article');
    record.className = 'booking-record admin-booking-record';
    record.dataset.bookingId = String(booking.id || '');

    const title = document.createElement('h4');
    title.textContent = booking.eventType || 'Hall booking request';

    const makeDetailSection = (heading, fields) => {
      const section = document.createElement('section');
      section.className = 'admin-booking-section';

      const sectionHeading = document.createElement('h5');
      sectionHeading.textContent = heading;

      const details = document.createElement('dl');
      details.className = 'admin-booking-details';
      for (const [label, value] of fields) {
        const row = document.createElement('div');
        row.className = 'admin-booking-detail';

        const term = document.createElement('dt');
        term.textContent = label;

        const description = document.createElement('dd');
        description.textContent = value === undefined || value === null || value === ''
          ? 'Not provided'
          : String(value);
        if (label === 'Status' && String(value).toLowerCase() === 'cancelled') {
          description.className = 'admin-booking-status admin-booking-status-cancelled';
        }
        if (label === 'Cancellation reason') {
          row.classList.add('admin-booking-detail-cancellation');
        }

        row.append(term, description);
        details.append(row);
      }

      section.append(sectionHeading, details);
      return section;
    };

    const status = booking.status || 'Pending';
    const timeSlotParts = typeof booking.timeSlot === 'string'
      ? booking.timeSlot.split(/\s*[-–]\s*/, 2)
      : [];
    const studentDetails = makeDetailSection('Student details', [
      ['Name', booking.name || booking.applicantName],
      ['Student ID', booking.studentId || booking.department],
      ['Email', booking.email || booking.ownerEmail],
      ['Branch', booking.branch],
      ['Academic year', booking.academicYear]
    ]);
    const bookingFields = [
      ['Hall', booking.hall],
      ['Event type', booking.eventType],
      ['Date', booking.date || booking.eventDate],
      ['Start time', formatTime12Hour(booking.start || booking.startTime || timeSlotParts[0])],
      ['End time', formatTime12Hour(booking.end || booking.endTime || timeSlotParts[1])],
      ['Attendees', booking.attendees],
      ['Purpose', booking.purpose],
      ['Status', status]
    ];
    if (booking.rejectionNote) bookingFields.push(['Rejection reason', booking.rejectionNote]);
    if (booking.decisionNote) bookingFields.push(['Decision note', booking.decisionNote]);
    if (booking.cancellationNote) bookingFields.push(['Cancellation reason', booking.cancellationNote]);
    if (booking.cancellationRequest) {
      bookingFields.push(['Cancellation request', booking.cancellationRequest.status]);
      bookingFields.push(['Cancellation request reason', booking.cancellationRequest.reason]);
      if (booking.cancellationRequest.adminNote) {
        bookingFields.push(['Cancellation response', booking.cancellationRequest.adminNote]);
      }
    }

    record.append(
      title,
      studentDetails,
      makeDetailSection('Booking details', bookingFields)
    );

    if (booking.cancellationRequest?.status === 'Pending') {
      const actions = document.createElement('div');
      actions.className = 'admin-booking-actions';
      for (const [statusChoice, text] of [['Approved', 'Approve cancellation'], ['Rejected', 'Decline cancellation']]) {
        const button = createTextElement('button', 'action-button secondary-button', text);
        button.type = 'button';
        button.dataset.cancellationAction = statusChoice;
        actions.append(button);
      }
      record.append(actions);
    } else if (status === 'Pending') {
      const actions = document.createElement('div');
      actions.className = 'admin-booking-actions';

      const approveButton = createTextElement('button', 'action-button admin-decision-button admin-accept-button', 'Accept');
      approveButton.type = 'button';
      approveButton.dataset.adminAction = 'Approved';

      const rejectionLabel = document.createElement('label');
      rejectionLabel.className = 'form-field admin-rejection-field';
      rejectionLabel.textContent = 'Reason required to reject';

      const rejectionNote = document.createElement('textarea');
      rejectionNote.maxLength = 1000;
      rejectionNote.dataset.rejectionNote = '';
      rejectionNote.setAttribute('aria-label', 'Reason required to reject this booking');
      rejectionLabel.append(rejectionNote);

      const rejectButton = createTextElement('button', 'action-button admin-decision-button admin-reject-button', 'Reject');
      rejectButton.type = 'button';
      rejectButton.dataset.adminAction = 'Rejected';

      const decisionOptions = document.createElement('div');
      decisionOptions.className = 'admin-decision-options';
      decisionOptions.append(approveButton, rejectButton);
      actions.append(rejectionLabel, decisionOptions);
      record.append(actions);
    }
    if (['Pending', 'Approved'].includes(status) &&
        booking.cancellationRequest?.status !== 'Pending') {
      const cancelButton = createTextElement('button', 'action-button secondary-button', 'Cancel booking');
      cancelButton.type = 'button';
      cancelButton.dataset.adminCancelBooking = '';
      record.append(cancelButton);
    }

    container.append(record);
  }
}

function renderAdminMaintenance() {
  const container = document.getElementById('maintenanceList');
  container.replaceChildren();
  if (!maintenanceRecords.length) {
    container.append(createTextElement('p', '', 'No maintenance scheduled.'));
    return;
  }
  maintenanceRecords.forEach((item) => {
    const card = createTextElement('article', 'booking-record', '');
    card.append(
      createTextElement('h4', '', `${item.hall} · ${item.date}`),
      createTextElement('p', '', `${formatTime12Hour(item.start)}–${formatTime12Hour(item.end)} · ${item.reason}`)
    );
    const remove = createTextElement('button', 'action-button secondary-button', 'Remove');
    remove.type = 'button';
    remove.dataset.removeMaintenance = item.id;
    card.append(remove);
    container.append(card);
  });
}

function renderAdminEvents() {
  const container = document.getElementById('adminEventsList');
  container.replaceChildren();
  if (!adminEvents.length) {
    container.append(createTextElement('p', '', 'No events published yet.'));
    return;
  }
  adminEvents.forEach((event) => {
    const card = createTextElement('article', 'booking-record', '');
    card.append(
      createTextElement('h4', '', event.title),
      createTextElement('p', '', `${event.date} · ${event.category || 'Campus event'} · ${event.venue || 'Venue to be confirmed'}`)
    );
    const edit = createTextElement('button', 'action-button secondary-button', 'Edit event');
    edit.type = 'button';
    edit.dataset.editEvent = event.id;
    const remove = createTextElement('button', 'action-button secondary-button', 'Remove event');
    remove.type = 'button';
    remove.dataset.deleteEvent = event.id;
    card.append(edit, remove);
    container.append(card);
  });
}

function renderAdminAccounts(accounts) {
  if (!Array.isArray(accounts)) {
    throw new Error('The admin accounts endpoint returned an invalid response.');
  }

  const container = document.getElementById('adminAccountList');
  container.replaceChildren();
  if (accounts.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = 'No student accounts have been registered.';
    container.append(empty);
    return;
  }

  for (const account of accounts) {
    if (!account || typeof account !== 'object') {
      throw new Error('The admin accounts endpoint returned invalid account data.');
    }
    if (typeof account.id !== 'string' || !account.id) {
      throw new Error('The admin accounts endpoint returned an account without a valid ID.');
    }

    const entry = document.createElement('article');
    entry.className = 'admin-account';
    entry.dataset.accountId = account.id;
    const accountDetails = document.createElement('div');
    accountDetails.className = 'admin-account-details';
    const name = document.createElement('strong');
    name.textContent = account.name || 'Student';
    const details = document.createElement('p');
    details.textContent = [account.studentId, account.email].filter(Boolean).join(' · ');
    const registered = document.createElement('small');
    registered.textContent = account.createdAt ? `Registered ${account.createdAt.slice(0, 10)}` : '';
    accountDetails.append(name, details, registered);

    const deleteButton = document.createElement('button');
    deleteButton.className = 'action-button admin-account-delete';
    deleteButton.type = 'button';
    deleteButton.dataset.adminDeleteAccount = account.id;
    deleteButton.setAttribute('aria-label', `Delete data for ${account.name || 'this student'}`);
    deleteButton.textContent = 'Delete data';

    entry.append(accountDetails, deleteButton);
    container.append(entry);
  }
}

async function refreshAdminDashboard() {
  const [bookings, accounts, maintenance, events] = await Promise.all([
    apiRequest('/bookings'),
    apiRequest('/admin/accounts'),
    apiRequest('/maintenance'),
    apiRequest('/events')
  ]);
  renderAdminBookings(bookings);
  renderAdminAccounts(accounts);
  maintenanceRecords = maintenance;
  adminEvents = events;
  renderAdminMaintenance();
  renderAdminEvents();
  document.getElementById('adminBookingCount').textContent = String(bookings.length);
  document.getElementById('adminPendingCount').textContent = String(
    bookings.filter((booking) => booking.status === 'Pending').length
  );
  document.getElementById('adminAccountCount').textContent = String(accounts.length);
  setFormMessage('adminDashboardMessage', 'success', 'Dashboard data loaded.');
}

async function restoreSession() {
  setFormMessage('authMessage', '', 'Checking your sign-in status...');
  try {
    const session = await apiRequest('/auth/me');
    currentUser = session.user;
    renderSession();
    if (currentUser && currentUser.role === 'student') {
      try {
        await refreshStudentDashboard();
      } catch (error) {
        console.error('Could not load student dashboard data.', error);
        setFormMessage('bookingMessage', 'error', error.message);
      }
    } else if (currentUser && currentUser.role === 'admin') {
      try {
        await refreshAdminDashboard();
      } catch (error) {
        console.error('Could not load the admin dashboard.', error);
        setFormMessage('adminDashboardMessage', 'error', error.message);
      }
    }
  } catch (error) {
    console.error('Could not check the current sign-in session.', error);
    currentUser = null;
    renderSession();
    setFormMessage('authMessage', 'error', error.message);
  }
}

document.getElementById('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  setFormMessage('authMessage', '', 'Signing in...');

  try {
    const formData = new FormData(form);
    const result = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: formData.get('email'),
        password: formData.get('password'),
        role: 'student'
      }
    });
    if (!result.user || result.user.role !== 'student') {
      throw new Error('The server did not return a student session.');
    }

    currentUser = result.user;
    authFlowOpen = false;
    selectedAuthRole = null;
    form.reset();
    renderSession();
    applyPendingAvailability();
    try {
      await refreshStudentDashboard();
    } catch (error) {
      console.error('Could not load student bookings.', error);
      setFormMessage('bookingMessage', 'error', error.message);
    }
  } catch (error) {
    setFormMessage('authMessage', 'error', error.message);
  } finally {
    submitButton.disabled = false;
  }
});

document.getElementById('adminLoginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  setFormMessage('authMessage', '', 'Signing in as administrator...');

  try {
    const formData = new FormData(form);
    const result = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: formData.get('email'),
        password: formData.get('password'),
        role: 'admin'
      }
    });
    if (!result.user || result.user.role !== 'admin') {
      throw new Error('The server did not return an administrator session.');
    }

    currentUser = result.user;
    authFlowOpen = false;
    selectedAuthRole = null;
    form.reset();
    renderSession();
    try {
      await refreshAdminDashboard();
    } catch (error) {
      console.error('Signed in, but could not load the admin dashboard.', error);
      setFormMessage('adminDashboardMessage', 'error', error.message);
    }
  } catch (error) {
    setFormMessage('authMessage', 'error', error.message);
  } finally {
    submitButton.disabled = false;
  }
});

document.getElementById('registerForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  const formData = new FormData(form);
  const email = String(formData.get('email')).trim();
  submitButton.disabled = true;
  setFormMessage('authMessage', '', 'Creating your account...');

  try {
    const result = await apiRequest('/auth/register', {
      method: 'POST',
      body: {
        name: String(formData.get('name')).trim(),
        studentId: String(formData.get('studentId')).trim(),
        email,
        password: formData.get('password')
      }
    });
    form.reset();
    document.getElementById('registerForm').hidden = true;
    document.getElementById('loginForm').hidden = false;
    document.getElementById('loginEmail').value = email;
    setFormMessage('authMessage', 'success', result.message || 'Account created. Sign in to continue.');
  } catch (error) {
    setFormMessage('authMessage', 'error', error.message);
  } finally {
    submitButton.disabled = false;
  }
});

document.getElementById('logoutButton').addEventListener('click', async () => {
  const button = document.getElementById('logoutButton');
  button.disabled = true;
  try {
    await apiRequest('/auth/logout', { method: 'POST' });
    currentUser = null;
    studentBookings = [];
    studentNotifications = [];
    authFlowOpen = false;
    selectedAuthRole = null;
    renderSession();
    renderBookings([]);
    renderAdminBookings([]);
    renderAdminAccounts([]);
    document.getElementById('adminBookingCount').textContent = '0';
    document.getElementById('adminPendingCount').textContent = '0';
    document.getElementById('adminAccountCount').textContent = '0';
    setFormMessage('authMessage', 'success', 'You have signed out.');
  } catch (error) {
    setFormMessage('authMessage', 'error', error.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('refreshAdminDashboard').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await refreshAdminDashboard();
  } catch (error) {
    console.error('Could not refresh the admin dashboard.', error);
    setFormMessage('adminDashboardMessage', 'error', error.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('adminBookingList').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-admin-action]');
  if (!button || !currentUser || currentUser.role !== 'admin') return;

  const record = button.closest('[data-booking-id]');
  const bookingId = record && record.dataset.bookingId;
  if (!bookingId) {
    setFormMessage('adminDashboardMessage', 'error', 'This booking has no valid ID. Refresh the dashboard and try again.');
    return;
  }

  const status = button.dataset.adminAction;
  const payload = { status };
  if (status === 'Rejected') {
    const existingReason = record.querySelector('[data-rejection-note]').value.trim();
    const rejectionNote = window.prompt('Reason required to reject this booking:', existingReason);
    if (!rejectionNote || !rejectionNote.trim()) {
      if (rejectionNote !== null) setFormMessage('adminDashboardMessage', 'error', 'Enter a reason before rejecting a booking.');
      return;
    }
    payload.rejectionNote = rejectionNote.trim();
  } else {
    const decisionNote = window.prompt('Optional note for this booking decision:', '');
    if (decisionNote === null) return;
    payload.decisionNote = decisionNote.trim();
  }

  button.disabled = true;
  try {
    const result = await apiRequest(`/bookings/${encodeURIComponent(bookingId)}`, {
      method: 'PATCH',
      body: payload
    });
    try {
      await refreshAdminDashboard();
      setFormMessage('adminDashboardMessage', 'success', result.message || 'Booking updated.');
    } catch (error) {
      console.error('Booking was updated, but the dashboard could not refresh.', error);
      setFormMessage('adminDashboardMessage', 'error', `Booking updated. Dashboard refresh failed: ${error.message}`);
    }
  } catch (error) {
    setFormMessage('adminDashboardMessage', 'error', error.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('adminAccountList').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-admin-delete-account]');
  if (!button || !currentUser || currentUser.role !== 'admin') return;

  const accountId = button.dataset.adminDeleteAccount;
  if (!accountId) {
    setFormMessage('adminDashboardMessage', 'error', 'This student account has no valid ID. Refresh the dashboard and try again.');
    return;
  }

  const accountName = button.closest('.admin-account')
    ?.querySelector('.admin-account-details strong')?.textContent || 'this student';
  if (!window.confirm(`Permanently delete ${accountName}'s account and all of their booking records? This cannot be undone.`)) {
    return;
  }

  button.disabled = true;
  try {
    const result = await apiRequest(`/admin/accounts/${encodeURIComponent(accountId)}`, {
      method: 'DELETE'
    });
    try {
      await refreshAdminDashboard();
      setFormMessage('adminDashboardMessage', 'success', result.message || 'Student data deleted.');
    } catch (error) {
      console.error('Student data was deleted, but the dashboard could not refresh.', error);
      setFormMessage('adminDashboardMessage', 'error', `Student data deleted. Dashboard refresh failed: ${error.message}`);
    }
  } catch (error) {
    setFormMessage('adminDashboardMessage', 'error', error.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('adminBookingList').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-admin-cancel-booking]');
  if (!button || !currentUser || currentUser.role !== 'admin') return;
  const bookingId = button.closest('[data-booking-id]')?.dataset.bookingId;
  const cancellationNote = window.prompt('Reason for cancelling this booking:');
  if (!bookingId || !cancellationNote || !cancellationNote.trim()) return;
  button.disabled = true;
  try {
    await apiRequest(`/bookings/${encodeURIComponent(bookingId)}`, {
      method: 'PATCH',
      body: { status: 'Cancelled', cancellationNote: cancellationNote.trim() }
    });
    await refreshAdminDashboard();
    setFormMessage('adminDashboardMessage', 'success', 'Booking cancelled and the student notified.');
  } catch (error) {
    setFormMessage('adminDashboardMessage', 'error', error.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('adminBookingList').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-cancellation-action]');
  if (!button || !currentUser || currentUser.role !== 'admin') return;
  const bookingId = button.closest('[data-booking-id]')?.dataset.bookingId;
  const status = button.dataset.cancellationAction;
  const responseNote = status === 'Rejected'
    ? window.prompt('Reason for declining the cancellation request:')
    : '';
  if (!bookingId || responseNote === null || (status === 'Rejected' && !responseNote.trim())) return;
  button.disabled = true;
  try {
    await apiRequest(`/bookings/${encodeURIComponent(bookingId)}/cancellation/decision`, {
      method: 'POST',
      body: { status, responseNote }
    });
    await refreshAdminDashboard();
    setFormMessage('adminDashboardMessage', 'success', 'Cancellation request decision saved.');
  } catch (error) {
    setFormMessage('adminDashboardMessage', 'error', error.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('myBookingsList').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-cancel-booking]');
  if (!button || !currentUser || currentUser.role !== 'student') return;
  const bookingId = button.dataset.cancelBooking;
  const note = window.prompt('Reason for requesting this booking cancellation:');
  if (!note || !note.trim()) return;
  button.disabled = true;
  try {
    const result = await apiRequest(`/bookings/${encodeURIComponent(bookingId)}/cancel`, {
      method: 'POST',
      body: { note: note.trim() }
    });
    await refreshStudentDashboard();
    setFormMessage('bookingMessage', 'success', result.message || 'Cancellation request sent for admin review.');
  } catch (error) {
    setFormMessage('bookingMessage', 'error', error.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('studentNotifications').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-notification-id]');
  if (!button || !currentUser || currentUser.role !== 'student') return;
  button.disabled = true;
  try {
    await apiRequest(`/notifications/${encodeURIComponent(button.dataset.notificationId)}`, {
      method: 'PATCH',
      body: { isRead: button.dataset.notificationRead === 'true' }
    });
    await refreshStudentNotifications();
  } catch (error) {
    setFormMessage('bookingMessage', 'error', error.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('notificationFilter').addEventListener('change', renderStudentNotifications);
document.getElementById('bookingHistorySearch').addEventListener('input', () => renderBookings(studentBookings));
document.getElementById('bookingHistoryStatus').addEventListener('change', () => renderBookings(studentBookings));
document.getElementById('eventSearch').addEventListener('input', renderCampusEvents);
document.getElementById('eventCategoryFilter').addEventListener('change', renderCampusEvents);
document.getElementById('eventBranchFilter').addEventListener('change', renderCampusEvents);
document.getElementById('eventTimelineFilter').addEventListener('change', renderCampusEvents);
document.getElementById('adminBookingSearch').addEventListener('input', () => renderAdminBookings(adminBookings));
document.getElementById('adminBookingStatus').addEventListener('change', () => renderAdminBookings(adminBookings));

document.getElementById('maintenanceForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentUser || currentUser.role !== 'admin') return;
  const form = event.currentTarget;
  try {
    await apiRequest('/maintenance', {
      method: 'POST',
      body: {
        hall: document.getElementById('maintenanceHall').value,
        date: document.getElementById('maintenanceDate').value,
        start: document.getElementById('maintenanceStart').value,
        end: document.getElementById('maintenanceEnd').value,
        reason: document.getElementById('maintenanceReason').value.trim()
      }
    });
    form.reset();
    setFormMessage('maintenanceMessage', 'success', 'Maintenance scheduled. Booking conflicts are blocked.');
    await Promise.all([refreshAdminDashboard(), loadPublicHomeData()]);
  } catch (error) {
    setFormMessage('maintenanceMessage', 'error', error.message);
  }
});

document.getElementById('maintenanceList').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-remove-maintenance]');
  if (!button || !currentUser || currentUser.role !== 'admin') return;
  if (!window.confirm('Remove this maintenance schedule and make the time available again?')) return;
  button.disabled = true;
  try {
    await apiRequest(`/maintenance/${encodeURIComponent(button.dataset.removeMaintenance)}`, {
      method: 'DELETE'
    });
    await Promise.all([refreshAdminDashboard(), loadPublicHomeData()]);
  } catch (error) {
    setFormMessage('maintenanceMessage', 'error', error.message);
  } finally {
    button.disabled = false;
  }
});

function readEventImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the selected event image.'));
    reader.readAsDataURL(file);
  });
}

function resetEventForm() {
  const form = document.getElementById('eventForm');
  form.reset();
  document.getElementById('eventId').value = '';
  document.getElementById('eventStartTime').value = '09:00';
  document.getElementById('eventEndTime').value = '23:59';
  document.getElementById('eventCategory').value = 'Campus event';
  document.getElementById('eventSubmit').textContent = 'Publish event';
  document.getElementById('eventCancelEdit').hidden = true;
}

function editCampusEvent(id) {
  const item = adminEvents.find((event) => event.id === id);
  if (!item) {
    setFormMessage('eventMessage', 'error', 'Event not found. Refresh the dashboard and try again.');
    return;
  }
  document.getElementById('eventId').value = item.id;
  document.getElementById('eventTitle').value = item.title;
  document.getElementById('eventDate').value = item.date;
  document.getElementById('eventStartTime').value = item.startTime || '09:00';
  document.getElementById('eventEndDate').value = item.endDate || item.date;
  document.getElementById('eventEndTime').value = item.endTime || '23:59';
  document.getElementById('eventCategory').value = item.category || 'Campus event';
  document.getElementById('eventBranch').value = item.organizingBranch || '';
  document.getElementById('eventVenue').value = item.venue || '';
  document.getElementById('eventDescription').value = item.description || '';
  document.getElementById('eventImage').value = '';
  document.getElementById('eventSubmit').textContent = 'Save event changes';
  document.getElementById('eventCancelEdit').hidden = false;
  document.getElementById('eventForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

document.getElementById('eventForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentUser || currentUser.role !== 'admin') return;
  const file = document.getElementById('eventImage').files[0];
  if (file && !file.type.startsWith('image/')) {
    setFormMessage('eventMessage', 'error', 'Choose an image file for the event poster.');
    return;
  }
  if (file && file.size > 5 * 1024 * 1024) {
    setFormMessage('eventMessage', 'error', 'Event images must be no larger than 5 MB.');
    return;
  }
  const startDate = document.getElementById('eventDate').value;
  const endDate = document.getElementById('eventEndDate').value;
  const startTime = document.getElementById('eventStartTime').value;
  const endTime = document.getElementById('eventEndTime').value;
  if (endDate < startDate) {
    setFormMessage('eventMessage', 'error', 'Event end date cannot be before its start date.');
    return;
  }
  if (endDate === startDate && endTime <= startTime) {
    setFormMessage('eventMessage', 'error', 'Event end time must be later than its start time.');
    return;
  }
  const payload = {
    title: document.getElementById('eventTitle').value.trim(),
    date: startDate,
    startTime,
    endDate,
    endTime,
    venue: document.getElementById('eventVenue').value.trim(),
    description: document.getElementById('eventDescription').value.trim(),
    category: document.getElementById('eventCategory').value.trim(),
    organizingBranch: document.getElementById('eventBranch').value.trim()
  };
  try {
    if (file) payload.image = await readEventImage(file);
    const id = document.getElementById('eventId').value;
    await apiRequest(id ? `/events/${encodeURIComponent(id)}` : '/events', {
      method: id ? 'PUT' : 'POST',
      body: payload
    });
    resetEventForm();
    setFormMessage('eventMessage', 'success', id ? 'Event updated.' : 'Event published and visible on the campus events list.');
    await Promise.all([refreshAdminDashboard(), loadPublicHomeData()]);
  } catch (error) {
    setFormMessage('eventMessage', 'error', error.message);
  }
});

document.getElementById('eventCancelEdit').addEventListener('click', resetEventForm);
document.getElementById('adminEventsList').addEventListener('click', async (event) => {
  const edit = event.target.closest('button[data-edit-event]');
  if (edit) {
    editCampusEvent(edit.dataset.editEvent);
    return;
  }
  const remove = event.target.closest('button[data-delete-event]');
  if (!remove || !window.confirm('Remove this event from the campus site?')) return;
  remove.disabled = true;
  try {
    await apiRequest(`/events/${encodeURIComponent(remove.dataset.deleteEvent)}`, { method: 'DELETE' });
    await Promise.all([refreshAdminDashboard(), loadPublicHomeData()]);
  } catch (error) {
    setFormMessage('eventMessage', 'error', error.message);
  } finally {
    remove.disabled = false;
  }
});

async function downloadExcelFile(endpoint, fallbackName) {
  if (!currentUser || currentUser.role !== 'admin') {
    setFormMessage('adminDashboardMessage', 'error', 'Administrator sign-in is required to download this file.');
    return;
  }
  try {
    const response = await fetch(`${API_BASE}${endpoint}`, { credentials: 'include' });
    if (!response.ok) {
      let errorMessage = `Download failed with HTTP ${response.status}.`;
      try {
        const result = await response.json();
        errorMessage = result.error || errorMessage;
      } catch {
        // Keep the HTTP error when the API did not return JSON.
      }
      throw new Error(errorMessage);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const disposition = response.headers.get('Content-Disposition') || '';
    const filename = /filename="?([^";]+)"?/i.exec(disposition)?.[1] || fallbackName;
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    setFormMessage('adminDashboardMessage', 'success', 'Excel export downloaded.');
  } catch (error) {
    setFormMessage('adminDashboardMessage', 'error', error.message);
  }
}

document.getElementById('exportBookings').addEventListener('click', () =>
  downloadExcelFile('/admin/bookings.xlsx', 'hallconnect-bookings.xlsx')
);
document.getElementById('exportAccounts').addEventListener('click', () =>
  downloadExcelFile('/admin/accounts.xlsx', 'hallconnect-student-accounts.xlsx')
);

const localToday = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
  .toISOString().slice(0, 10);
document.getElementById('bookingDate').min = localToday;
document.getElementById('publicAvailabilityDate').min = localToday;
document.getElementById('maintenanceDate').min = localToday;
document.getElementById('eventDate').min = localToday;
document.getElementById('eventEndDate').min = localToday;
document.getElementById('eventDate').addEventListener('change', () => {
  const start = document.getElementById('eventDate').value;
  const endDate = document.getElementById('eventEndDate');
  endDate.min = start || localToday;
  if (endDate.value && endDate.value < start) endDate.value = start;
});

function formatTime12Hour(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return value || '';
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return value;
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

function populateBookingTimePicker(prefix) {
  const hourSelect = document.getElementById(`${prefix}Hour`);
  const minuteSelect = document.getElementById(`${prefix}Minute`);

  for (let hour = 1; hour <= 12; hour += 1) {
    hourSelect.add(new Option(String(hour), String(hour)));
  }
  for (let minute = 0; minute < 60; minute += 1) {
    const value = String(minute).padStart(2, '0');
    minuteSelect.add(new Option(value, value));
  }

  const syncHiddenTime = () => {
    const hour = Number(document.getElementById(`${prefix}Hour`).value);
    const minute = document.getElementById(`${prefix}Minute`).value;
    const period = document.getElementById(`${prefix}Period`).value;
    const hiddenInput = document.getElementById(prefix === 'bookingStart' ? 'bookingStart' : 'bookingEnd');

    if (!hour || !minute || !period) {
      hiddenInput.value = '';
      hiddenInput.required = true;
      return;
    }

    let hour24 = hour % 12;
    if (period === 'PM') hour24 += 12;
    hiddenInput.value = `${String(hour24).padStart(2, '0')}:${minute}`;
  };

  [hourSelect, minuteSelect, document.getElementById(`${prefix}Period`)].forEach((select) => {
    select.addEventListener('change', syncHiddenTime);
  });
}

populateBookingTimePicker('bookingStart');
populateBookingTimePicker('bookingEnd');

async function checkPublicAvailability() {
  const slot = {
    hall: document.getElementById('publicAvailabilityHall').value,
    date: document.getElementById('publicAvailabilityDate').value,
    start: document.getElementById('publicAvailabilityStart').value,
    end: document.getElementById('publicAvailabilityEnd').value
  };
  const continueButton = document.getElementById('continueFromAvailability');
  const requestId = ++publicAvailabilityCheckVersion;
  pendingAvailabilitySelection = null;
  continueButton.hidden = true;
  if (!slot.hall || !slot.date || !slot.start || !slot.end) {
    setFormMessage('publicAvailabilityMessage', '', '');
    return null;
  }
  if (slot.end <= slot.start) {
    setFormMessage('publicAvailabilityMessage', 'error', 'End time must be later than start time.');
    return { available: false };
  }

  setFormMessage('publicAvailabilityMessage', '', 'Checking hall availability...');
  try {
    const query = new URLSearchParams(slot);
    const result = await apiRequest(`/availability?${query}`);
    if (requestId !== publicAvailabilityCheckVersion) return null;
    if (!result || typeof result.available !== 'boolean') {
      throw new Error('The availability endpoint returned an invalid response.');
    }
    setFormMessage(
      'publicAvailabilityMessage',
      result.available ? 'success' : 'error',
      result.message || (result.available
        ? 'This hall is available for the selected time.'
        : 'This hall is not available for the selected time.')
    );
    if (result.available) {
      pendingAvailabilitySelection = slot;
      continueButton.hidden = false;
    }
    return result;
  } catch (error) {
    if (requestId === publicAvailabilityCheckVersion) {
      setFormMessage('publicAvailabilityMessage', 'error', error.message);
    }
    return { available: false };
  }
}

function schedulePublicAvailabilityCheck() {
  publicAvailabilityCheckVersion += 1;
  clearTimeout(publicAvailabilityCheckTimer);
  pendingAvailabilitySelection = null;
  document.getElementById('continueFromAvailability').hidden = true;
  setFormMessage('publicAvailabilityMessage', '', 'Checking hall availability...');
  publicAvailabilityCheckTimer = setTimeout(() => {
    checkPublicAvailability();
  }, 300);
}

document.getElementById('publicAvailabilityForm').addEventListener('change', schedulePublicAvailabilityCheck);
document.getElementById('publicAvailabilityForm').addEventListener('input', schedulePublicAvailabilityCheck);
document.getElementById('publicAvailabilityForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = await checkPublicAvailability();
  if (!result?.available) return;
  document.getElementById('continueFromAvailability').focus();
});

function applyPendingAvailability() {
  if (!pendingAvailabilitySelection || !currentUser || currentUser.role !== 'student') return;
  const slot = pendingAvailabilitySelection;
  pendingAvailabilitySelection = null;
  document.getElementById('bookingHall').value = slot.hall;
  document.getElementById('bookingDate').value = slot.date;
  const setTime = (prefix, value) => {
    const [hourText, minute] = value.split(':');
    const hour = Number(hourText);
    document.getElementById(`${prefix}Hour`).value = String(hour % 12 || 12);
    document.getElementById(`${prefix}Minute`).value = minute;
    document.getElementById(`${prefix}Period`).value = hour < 12 ? 'AM' : 'PM';
    document.getElementById(`${prefix}Hour`).dispatchEvent(new Event('change', { bubbles: true }));
  };
  setTime('bookingStart', slot.start);
  setTime('bookingEnd', slot.end);
  document.getElementById('bookingDate').dispatchEvent(new Event('change', { bubbles: true }));
  window.setTimeout(() => {
    document.getElementById('bookingForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 100);
}

document.getElementById('continueFromAvailability').addEventListener('click', () => {
  if (!pendingAvailabilitySelection) return;
  if (currentUser?.role === 'admin') {
    setFormMessage('publicAvailabilityMessage', 'error', 'Sign in with a student account to request this booking.');
    return;
  }
  window.location.hash = '#bookings';
  if (currentUser?.role === 'student') {
    applyPendingAvailability();
    return;
  }
  authPanelDismissed = false;
  authFlowOpen = true;
  selectedAuthRole = 'student';
  document.getElementById('loginForm').hidden = false;
  document.getElementById('registerForm').hidden = true;
  renderSession();
  document.getElementById('loginEmail').focus();
});

async function checkBookingAvailability() {
  const hall = document.getElementById('bookingHall').value;
  const date = document.getElementById('bookingDate').value;
  const start = document.getElementById('bookingStart').value;
  const end = document.getElementById('bookingEnd').value;
  const message = document.getElementById('bookingAvailabilityMessage');
  const requestId = ++availabilityCheckVersion;
  if (!hall || !date || !start || !end) {
    setFormMessage('bookingAvailabilityMessage', '', '');
    return null;
  }
  if (end <= start) {
    setFormMessage('bookingAvailabilityMessage', 'error', 'End time must be later than start time.');
    return { available: false };
  }

  setFormMessage('bookingAvailabilityMessage', '', 'Checking hall availability...');
  try {
    const query = new URLSearchParams({ hall, date, start, end });
    const availability = await apiRequest(`/availability?${query}`);
    if (requestId !== availabilityCheckVersion) return null;
    if (!availability || typeof availability.available !== 'boolean') {
      throw new Error('The availability endpoint returned an invalid response.');
    }
    setFormMessage(
      'bookingAvailabilityMessage',
      availability.available ? 'success' : 'error',
      availability.message || (availability.available
        ? 'This hall is available for the selected time.'
        : 'This hall is not available for the selected time.')
    );
    return availability;
  } catch (error) {
    if (requestId === availabilityCheckVersion) {
      setFormMessage('bookingAvailabilityMessage', 'error', error.message);
    }
    return { available: false };
  }
}

function scheduleAvailabilityCheck() {
  availabilityCheckVersion += 1;
  clearTimeout(availabilityCheckTimer);
  setFormMessage('bookingAvailabilityMessage', '', 'Checking hall availability...');
  availabilityCheckTimer = setTimeout(() => {
    checkBookingAvailability();
  }, 300);
}

document.getElementById('bookingForm').addEventListener('change', (event) => {
  if (['bookingHall', 'bookingDate', 'bookingStartHour', 'bookingStartMinute',
    'bookingStartPeriod', 'bookingEndHour', 'bookingEndMinute', 'bookingEndPeriod']
    .includes(event.target.id)) {
    scheduleAvailabilityCheck();
  }
});

document.getElementById('bookingForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentUser || currentUser.role !== 'student') {
    setFormMessage('bookingMessage', 'error', 'Sign in with a student account before booking.');
    return;
  }

  const form = event.currentTarget;
  const submitButton = document.getElementById('bookingSubmit');
  const formData = new FormData(form);
  const payload = {
    hall: formData.get('hall'),
    eventType: formData.get('eventType'),
    date: formData.get('date'),
    attendees: Number(formData.get('attendees')),
    start: formData.get('start'),
    end: formData.get('end'),
    purpose: String(formData.get('purpose')).trim(),
    branch: String(formData.get('branch')).trim(),
    academicYear: formData.get('academicYear')
  };

  if (!payload.start || !payload.end) {
    setFormMessage('bookingMessage', 'error', 'Choose both the start and end time with AM or PM.');
    return;
  }

  if (payload.end <= payload.start) {
    setFormMessage('bookingMessage', 'error', 'End time must be later than start time.');
    return;
  }

  submitButton.disabled = true;
  setFormMessage('bookingMessage', '', 'Checking availability...');
  try {
    const availability = await checkBookingAvailability();
    if (!availability || typeof availability.available !== 'boolean') {
      throw new Error('The availability endpoint returned an invalid response.');
    }
    if (!availability.available) {
      setFormMessage('bookingMessage', 'error', availability.message || 'That hall is not available at the selected time.');
      return;
    }

    const result = await apiRequest('/bookings', {
      method: 'POST',
      body: payload
    });
    if (result.profile) currentUser = result.profile;
    form.reset();
    document.getElementById('bookingDate').min = localToday;
    renderSession();
    setFormMessage('bookingMessage', 'success', result.message || 'Booking request submitted for admin review.');
    try {
      await refreshStudentDashboard();
      await loadPublicHomeData();
    } catch (error) {
      console.error('Booking was submitted, but the list could not be refreshed.', error);
      setFormMessage('bookingMessage', 'success', `Booking submitted. Could not refresh the booking list: ${error.message}`);
    }
  } catch (error) {
    setFormMessage('bookingMessage', 'error', error.message);
  } finally {
    submitButton.disabled = document.getElementById('bookingHall').disabled;
  }
});

loadPublicHomeData();
restoreSession();
window.setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  refreshPublicSchedule().catch((error) => {
    console.error('Could not refresh the campus schedule.', error);
  });
}, 60000);
