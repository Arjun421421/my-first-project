const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const crypto = require('crypto');
const { promisify } = require('util');
const ExcelJS = require('exceljs');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 5000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const HOME_PAGE = path.join(__dirname, '..', 'index.html');
const FRONTEND_URL = (process.env.FRONTEND_URL || 'https://warm-centaur-065fb3.netlify.app').replace(/\/+$/, '');
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@vemana.edu.in').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const BOOKABLE_HALLS = new Set(['Auditorium', 'Seminar Hall']);
const MAX_EVENT_IMAGE_BYTES = 5 * 1024 * 1024;
const DATABASE_URL = process.env.DATABASE_URL;
const SESSION_COOKIE = 'hallconnect_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const sessions = new Map();
let dataMutationQueue = Promise.resolve();
const scrypt = promisify(crypto.scrypt);

if (process.env.NODE_ENV === 'production' &&
    (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12)) {
  throw new Error('Production requires ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters.');
}
if (process.env.NODE_ENV === 'production' && !DATABASE_URL) {
  throw new Error('Production requires DATABASE_URL for persistent application data.');
}

const pool = DATABASE_URL
  ? new Pool({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: true },
    max: 3
  })
  : null;

app.set('trust proxy', 1);
const allowedOrigins = new Set([
  'https://warm-centaur-065fb3.netlify.app',
  'https://community-hall-booking-api-oenc.onrender.com',
  FRONTEND_URL,
  process.env.FRONTEND_ORIGIN
].filter(Boolean));

app.use(cors({
  origin(origin, callback) {
    const isLocalOrigin = typeof origin === 'string' &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    callback(null, !origin || isLocalOrigin || allowedOrigins.has(origin));
  },
  credentials: true
}));
app.use(express.json({ limit: '7mb' }));

app.get('/api/health', async (req, res) => {
  if (pool) await pool.query('SELECT 1');
  res.json({ status: 'ok' });
});

function initialData() {
  return {
    halls: [
      {
        id: 'auditorium',
        name: 'Auditorium',
        capacityLabel: 'Large capacity',
        features: ['Stage / AV'],
        description: 'Talks, seminars, conferences and major campus events.'
      },
      {
        id: 'seminar-hall',
        name: 'Seminar Hall',
        capacityLabel: 'Medium capacity',
        features: ['Presentation-ready'],
        description: 'Workshops, presentations, guest lectures and club meets.'
      }
    ],
    announcements: [],
    bookings: [],
    maintenance: [],
    maintenanceHistory: [],
    events: [],
    notifications: [],
    users: []
  };
}

function normalizeData(data) {
  return {
    ...initialData(),
    ...data
  };
}

async function loadData() {
  if (pool) {
    await pool.query(
      'INSERT INTO hallconnect_state (id, value) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO NOTHING',
      ['main', JSON.stringify(initialData())]
    );
    const { rows } = await pool.query('SELECT value FROM hallconnect_state WHERE id = $1', ['main']);
    return normalizeData(rows[0].value);
  }

  if (!fs.existsSync(DATA_FILE)) {
    const initial = initialData();
    fs.writeFileSync(DATA_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  const fileContent = fs.readFileSync(DATA_FILE, 'utf-8');
  return normalizeData(JSON.parse(fileContent));
}

async function saveData(data) {
  if (pool) {
    await pool.query(
      'INSERT INTO hallconnect_state (id, value) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value',
      ['main', JSON.stringify(data)]
    );
    return;
  }
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

async function mutateData(mutator) {
  const commit = async () => {
    const data = await loadData();
    const result = await mutator(data);
    await saveData(data);
    return result;
  };

  if (!pool) {
    const operation = dataMutationQueue.then(commit, commit);
    dataMutationQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO hallconnect_state (id, value) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO NOTHING',
      ['main', JSON.stringify(initialData())]
    );
    const { rows } = await client.query(
      'SELECT value FROM hallconnect_state WHERE id = $1 FOR UPDATE',
      ['main']
    );
    const data = normalizeData(rows[0].value);
    settleTimeSensitiveRecords(data);
    const result = await mutator(data);
    await client.query(
      'UPDATE hallconnect_state SET value = $2::jsonb WHERE id = $1',
      ['main', JSON.stringify(data)]
    );
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function initializeStorage() {
  if (!pool) {
    await mutateData((data) => settleTimeSensitiveRecords(data));
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS hallconnect_state (
      id TEXT PRIMARY KEY,
      value JSONB NOT NULL
    )
  `);
  await mutateData((data) => settleTimeSensitiveRecords(data));
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((part) => {
    const separator = part.indexOf('=');
    if (separator < 0) return ['', ''];
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    try {
      return [name, decodeURIComponent(value)];
    } catch {
      return [name, ''];
    }
  }).filter(([name]) => name));
}

function setSessionCookie(res, token) {
  const secure = res.req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

function requireAuth(req, res, next) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const session = token && sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) {
    if (token) sessions.delete(token);
    return res.status(401).json({ error: 'Please log in to continue.' });
  }

  session.expiresAt = Date.now() + SESSION_TTL_MS;
  req.user = session.user;
  setSessionCookie(res, token);
  next();
}

function requireStudent(req, res, next) {
  if (req.user.role !== 'student') {
    return res.status(403).json({ error: 'Student access is required.' });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrator access is required.' });
  }
  next();
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    studentId: user.studentId,
    email: user.email,
    role: user.role,
    branch: user.branch || '',
    academicYear: user.academicYear || '',
    createdAt: user.createdAt
  };
}

function addNotification(data, notification) {
  data.notifications = Array.isArray(data.notifications) ? data.notifications : [];
  data.notifications.push({
    id: crypto.randomUUID(),
    ...notification,
    createdAt: new Date().toISOString(),
    readAt: null
  });
}

function notifyStudents(data, notification) {
  for (const student of data.users.filter((user) => user.role === 'student')) {
    addNotification(data, { ...notification, recipientId: student.id });
  }
}

async function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = await scrypt(password, salt, 64);
  return { salt, passwordHash: hash.toString('hex') };
}

async function verifyPassword(password, user) {
  const { salt, passwordHash } = user;
  if (!salt || !passwordHash) return false;
  const actual = await hashPassword(password, salt);
  const expectedBuffer = Buffer.from(passwordHash, 'hex');
  const actualBuffer = Buffer.from(actual.passwordHash, 'hex');
  return expectedBuffer.length === actualBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, actualBuffer);
}

function validEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function makeSession(user) {
  const now = Date.now();
  for (const [token, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(token);
  }
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { user, expiresAt: now + SESSION_TTL_MS });
  return token;
}

app.post('/api/auth/register', async (req, res) => {
  const { name, studentId, email, password } = req.body;
  if (typeof name !== 'string' || !name.trim() ||
      name.trim().length > 120 ||
      typeof studentId !== 'string' || !studentId.trim() ||
      studentId.trim().length > 80 ||
      !validEmail(email) || email.length > 254 ||
      typeof password !== 'string' || password.length < 6 || password.length > 128) {
    return res.status(400).json({ error: 'Enter your name, student ID, valid email, and a password of at least 6 characters.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (normalizedEmail === ADMIN_EMAIL) {
    return res.status(409).json({ error: 'An account with that email already exists.' });
  }

  const credentials = await hashPassword(password);
  const user = {
    id: crypto.randomUUID(),
    name: name.trim(),
    studentId: studentId.trim(),
    email: normalizedEmail,
    role: 'student',
    ...credentials,
    createdAt: new Date().toISOString()
  };
  const created = await mutateData((data) => {
    if (data.users.some((candidate) =>
      candidate.email.toLowerCase() === normalizedEmail ||
      String(candidate.studentId || '').toLowerCase() === user.studentId.toLowerCase()
    )) {
      return false;
    }
    data.users.push(user);
    return true;
  });
  if (!created) {
    return res.status(409).json({ error: 'An account with that email or student ID already exists.' });
  }
  res.status(201).json({ message: 'Student account created. Please log in.' });
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password, role } = req.body;
  if (!validEmail(email) || email.length > 254 ||
      typeof password !== 'string' || password.length > 128 ||
      !['student', 'admin'].includes(role)) {
    return res.status(400).json({ error: 'Enter a valid email and password.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  let user;
  if (role === 'admin') {
    const adminCredentials = await hashPassword(ADMIN_PASSWORD, 'hallconnect-admin-credential');
    const matchesEmail = normalizedEmail === ADMIN_EMAIL;
    const matchesPassword = await verifyPassword(password, adminCredentials);
    if (matchesEmail && matchesPassword) {
      user = { id: 'admin', email: ADMIN_EMAIL, name: 'Administrator', role: 'admin' };
    }
  } else {
    const storedUser = (await loadData()).users.find((candidate) =>
      candidate.email.toLowerCase() === normalizedEmail
    );
    if (storedUser && await verifyPassword(password, storedUser)) {
      user = publicUser(storedUser);
    }
  }

  if (!user) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }

  setSessionCookie(res, makeSession(user));
  res.json({ user });
});

app.get('/api/auth/me', (req, res) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const session = token && sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) {
    if (token) sessions.delete(token);
    return res.json({ user: null });
  }

  session.expiresAt = Date.now() + SESSION_TTL_MS;
  setSessionCookie(res, token);
  res.json({ user: session.user });
});

app.post('/api/auth/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) sessions.delete(token);
  clearSessionCookie(res);
  res.json({ message: 'Logged out.' });
});

app.get('/api/halls', async (req, res) => {
  const data = await loadData();
  res.json(data.halls.filter((hall) => BOOKABLE_HALLS.has(hall.name)));
});

app.get('/api/announcements', async (req, res) => {
  const data = await loadData();
  res.json([...data.announcements].reverse());
});

function campusDateTime(date, time = '23:59') {
  return new Date(`${date}T${time}:00+05:30`);
}

function campusDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function isUpcomingSlot(date, time, now = new Date()) {
  return date > campusDate(now) ||
    (date === campusDate(now) && campusDateTime(date, time) > now);
}

function eventEndAt(event) {
  return campusDateTime(event.endDate || event.date, event.endTime || '23:59');
}

function settleTimeSensitiveRecords(data, now = new Date()) {
  let changed = false;
  data.maintenanceHistory = Array.isArray(data.maintenanceHistory) ? data.maintenanceHistory : [];
  const remainingMaintenance = [];
  for (const item of data.maintenance) {
    const startAt = campusDateTime(item.date, item.start);
    const endAt = campusDateTime(item.date, item.end);
    if (now >= startAt && !item.startedAt) {
      item.startedAt = startAt.toISOString();
      changed = true;
    }
    if (now >= endAt) {
      data.maintenanceHistory.push({
        ...item,
        startedAt: item.startedAt || startAt.toISOString(),
        endedAt: endAt.toISOString(),
        completedAt: now.toISOString(),
        status: 'Completed'
      });
      changed = true;
      continue;
    }
    remainingMaintenance.push(item);
  }
  if (remainingMaintenance.length !== data.maintenance.length) {
    data.maintenance = remainingMaintenance;
  }

  const retainedEvents = data.events.filter((event) => {
    const expired = now.getTime() >= eventEndAt(event).getTime() + 3 * 24 * 60 * 60 * 1000;
    if (expired) changed = true;
    return !expired;
  });
  if (retainedEvents.length !== data.events.length) data.events = retainedEvents;
  return changed;
}

app.get('/api/home', async (req, res) => {
  const data = await loadData();
  const today = campusDate();
  const todaysBookings = data.bookings
    .filter((booking) => booking.status === 'Approved' && (booking.date || booking.eventDate) === today)
    .map((booking) => ({
      hall: booking.hall,
      purpose: booking.purpose,
      date: booking.date || booking.eventDate,
      start: booking.start,
      end: booking.end,
      name: booking.name || booking.applicantName,
      branch: booking.branch || '',
      academicYear: booking.academicYear || ''
    }));
  const cancellations = data.bookings
    .filter((booking) => booking.status === 'Cancelled' &&
      booking.cancelledAt && (booking.date || booking.eventDate) === today)
    .map((booking) => ({
      event: booking.purpose || booking.eventType || 'Campus booking',
      hall: booking.hall,
      date: booking.date || booking.eventDate,
      cancelledAt: booking.cancelledAt,
      reason: booking.cancellationNote || 'The booking was cancelled.'
    }));
  res.json({ todaysBookings, cancellations });
});

app.get('/api/schedule', async (req, res) => {
  const data = await loadData();
  const today = campusDate();
  const bookings = data.bookings
    .filter((booking) => booking.status === 'Approved' &&
      (booking.date || booking.eventDate) >= today)
    .map((booking) => ({
      type: 'booking',
      id: booking.id,
      title: booking.purpose || booking.eventType || 'Campus booking',
      hall: booking.hall,
      date: booking.date || booking.eventDate,
      start: booking.start || booking.startTime || '',
      end: booking.end || booking.endTime || '',
      organizer: booking.name || booking.applicantName || '',
      branch: booking.branch || ''
    }));
  const events = data.events
    .filter((event) => (event.endDate || event.date) >= today)
    .map((event) => ({
      type: 'event',
      id: event.id,
      title: event.title,
      hall: event.venue || '',
      date: event.date,
      endDate: event.endDate || event.date,
      start: event.startTime || '09:00',
      end: event.endTime || '23:59',
      branch: event.organizingBranch || ''
    }));
  const maintenance = data.maintenance
    .filter((item) => item.date >= today && campusDateTime(item.date, item.end) > new Date())
    .map((item) => ({
      type: 'maintenance',
      id: item.id,
      title: item.reason,
      hall: item.hall,
      date: item.date,
      start: item.start,
      end: item.end
    }));
  res.json([...bookings, ...events, ...maintenance].sort((a, b) =>
    `${a.date}T${a.start}`.localeCompare(`${b.date}T${b.start}`)
  ));
});

app.post('/api/announcements', requireAuth, requireAdmin, async (req, res) => {
  const { title, message, hall } = req.body;
  if (!title || !message) {
    return res.status(400).json({ error: 'Title and message are required' });
  }

  const newPost = {
    id: Date.now().toString(),
    title,
    message,
    hall: hall || 'All Halls',
    createdAt: new Date().toLocaleString()
  };

  await mutateData((data) => {
    data.announcements.push(newPost);
  });

  res.status(201).json({ message: 'Announcement posted successfully', post: newPost });
});

app.get('/api/bookings', requireAuth, async (req, res) => {
  const data = await loadData();
  const visibleBookings = req.user.role === 'admin'
    ? data.bookings
    : data.bookings.filter((booking) =>
      booking.ownerId === req.user.id ||
      (!booking.ownerId && booking.ownerEmail === req.user.email)
    );
  res.json([...visibleBookings].reverse());
});

app.get('/api/notifications', requireAuth, requireStudent, async (req, res) => {
  const data = await loadData();
  const notifications = (Array.isArray(data.notifications) ? data.notifications : [])
    .filter((notification) => notification.recipientId === req.user.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json(notifications);
});

app.patch('/api/notifications/:id', requireAuth, requireStudent, async (req, res) => {
  if (typeof req.body.isRead !== 'boolean') {
    return res.status(400).json({ error: 'Choose whether the notification is read or unread.' });
  }
  const result = await mutateData((data) => {
    const notification = (Array.isArray(data.notifications) ? data.notifications : [])
      .find((item) => item.id === req.params.id && item.recipientId === req.user.id);
    if (!notification) return null;
    notification.readAt = req.body.isRead ? new Date().toISOString() : null;
    return notification;
  });
  if (!result) {
    return res.status(404).json({ error: 'Notification not found.' });
  }
  res.json({ notification: result });
});

function timeRangesOverlap(start, end, otherStart, otherEnd) {
  return start < otherEnd && otherStart < end;
}

function findBookingConflict(data, hall, date, start, end, excludedBookingId = '') {
  return data.bookings.find((booking) => {
    if (booking.id === excludedBookingId ||
        booking.hall !== hall ||
        (booking.date || booking.eventDate) !== date ||
        ['Rejected', 'Cancelled'].includes(booking.status)) {
      return false;
    }

    const existingStart = timeToMinutes(booking.start || booking.startTime);
    const existingEnd = timeToMinutes(booking.end || booking.endTime);
    if (existingStart !== null && existingEnd !== null) {
      return timeRangesOverlap(start, end, existingStart, existingEnd);
    }
    const requestedTimeSlot = `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')} - ${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
    return booking.timeSlot === requestedTimeSlot;
  });
}

function findMaintenanceConflict(data, hall, date, start, end) {
  return data.maintenance.find((item) => {
    if (item.hall !== hall || item.date !== date) return false;
    const maintenanceStart = timeToMinutes(item.start);
    const maintenanceEnd = timeToMinutes(item.end);
    return maintenanceStart !== null && maintenanceEnd !== null &&
      timeRangesOverlap(start, end, maintenanceStart, maintenanceEnd);
  });
}

app.get('/api/availability', async (req, res) => {
  const { hall, date, start, end } = req.query;
  const startMinutes = timeToMinutes(start);
  const endMinutes = timeToMinutes(end);
  if (typeof hall !== 'string' || !BOOKABLE_HALLS.has(hall) ||
      !validDate(date) || !isUpcomingSlot(date, start) ||
      startMinutes === null || endMinutes === null ||
      endMinutes <= startMinutes) {
    return res.status(400).json({ error: 'Choose a valid hall, date, and time range.' });
  }

  const data = await loadData();
  if (findMaintenanceConflict(data, hall, date, startMinutes, endMinutes)) {
    return res.json({
      available: false,
      reason: 'maintenance',
      message: 'This hall is blocked for maintenance during that time.'
    });
  }
  if (findBookingConflict(data, hall, date, startMinutes, endMinutes)) {
    return res.json({
      available: false,
      reason: 'booking',
      message: 'This hall already has a booking request during that time.'
    });
  }
  res.json({ available: true, message: 'This hall is available for the selected time.' });
});

app.get('/api/maintenance/public', async (req, res) => {
  const data = await loadData();
  const today = campusDate();
  const upcomingMaintenance = data.maintenance
    .filter((item) => validDate(item.date) && item.date >= today &&
      campusDateTime(item.date, item.end) > new Date())
    .map(({ hall, date, start, end }) => ({ hall, date, start, end }))
    .sort((a, b) => `${a.date}T${a.start}`.localeCompare(`${b.date}T${b.start}`));
  res.json(upcomingMaintenance);
});

app.get('/api/maintenance', requireAuth, requireAdmin, async (req, res) => {
  const data = await loadData();
  res.json([...data.maintenance].sort((a, b) =>
    `${a.date}T${a.start}`.localeCompare(`${b.date}T${b.start}`)
  ));
});

app.post('/api/maintenance', requireAuth, requireAdmin, async (req, res) => {
  const { hall, date, start, end, reason } = req.body;
  const startMinutes = timeToMinutes(start);
  const endMinutes = timeToMinutes(end);
  if (typeof hall !== 'string' || !BOOKABLE_HALLS.has(hall) ||
      !validDate(date) || !isUpcomingSlot(date, start) ||
      startMinutes === null || endMinutes === null ||
      endMinutes <= startMinutes || typeof reason !== 'string' ||
      !reason.trim() || reason.trim().length > 500) {
    return res.status(400).json({ error: 'Enter a valid hall, date, time range, and maintenance reason.' });
  }

  const maintenance = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    hall,
    date,
    start,
    end,
    reason: reason.trim(),
    createdAt: new Date().toISOString(),
    createdBy: req.user.email
  };
  const result = await mutateData((data) => {
    if (findBookingConflict(data, hall, date, startMinutes, endMinutes)) {
      return { status: 409, error: 'Maintenance cannot overlap an existing booking request.' };
    }
    if (findMaintenanceConflict(data, hall, date, startMinutes, endMinutes)) {
      return { status: 409, error: 'This hall already has maintenance scheduled during that time.' };
    }
    data.maintenance.push(maintenance);
    notifyStudents(data, {
      type: 'maintenance',
      title: 'Hall maintenance scheduled',
      message: `${hall} is unavailable on ${date} from ${start} to ${end}: ${maintenance.reason}`
    });
    return { status: 201, maintenance };
  });
  if (result.status !== 201) {
    return res.status(result.status).json({ error: result.error });
  }
  res.status(201).json({ message: 'Maintenance scheduled.', maintenance: result.maintenance });
});

app.delete('/api/maintenance/:id', requireAuth, requireAdmin, async (req, res) => {
  const result = await mutateData((data) => {
    const index = data.maintenance.findIndex((item) => item.id === req.params.id);
    if (index === -1) return null;
    const [item] = data.maintenance.splice(index, 1);
    return item;
  });
  if (!result) {
    return res.status(404).json({ error: 'Maintenance schedule not found.' });
  }
  res.json({ message: 'Maintenance schedule removed.', maintenance: result });
});

app.post('/api/bookings', requireAuth, requireStudent, async (req, res) => {
  const {
    hall,
    eventType,
    date,
    attendees,
    start,
    end,
    purpose,
    branch,
    academicYear
  } = req.body;

  if (typeof hall !== 'string' || !hall.trim() ||
      typeof eventType !== 'string' || !eventType.trim() ||
      hall.trim().length > 120 || eventType.trim().length > 120 ||
      !validDate(date) || typeof start !== 'string' || typeof end !== 'string' ||
      !isUpcomingSlot(date, start) ||
      typeof purpose !== 'string' || !purpose.trim() || purpose.length > 2000 ||
      typeof branch !== 'string' || !branch.trim() || branch.trim().length > 100 ||
      typeof academicYear !== 'string' || !['1st Year', '2nd Year', '3rd Year', '4th Year'].includes(academicYear)) {
    return res.status(400).json({ error: 'Please fill all required booking fields.' });
  }

  const attendeeCount = Number(attendees);
  const startMinutes = timeToMinutes(start);
  const endMinutes = timeToMinutes(end);
  if (!Number.isInteger(attendeeCount) || attendeeCount < 1 ||
      startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
    return res.status(400).json({ error: 'Please provide a valid attendee count and time range.' });
  }

  const newBooking = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    name: req.user.name,
    studentId: req.user.studentId,
    email: req.user.email,
    ownerId: req.user.id,
    ownerEmail: req.user.email,
    hall,
    eventType,
    branch: branch.trim(),
    academicYear,
    date,
    attendees: attendeeCount,
    start,
    end,
    purpose: purpose.trim(),
    status: 'Pending',
    createdAt: new Date().toISOString(),
    applicantName: req.user.name,
    department: req.user.studentId,
    eventDate: date,
    timeSlot: `${start} - ${end}`,
    decisionHistory: [{
      status: 'Pending',
      timestamp: new Date().toISOString(),
      actorName: req.user.name,
      actorRole: req.user.role,
      actorEmail: req.user.email,
      note: 'Booking request submitted.'
    }]
  };
  const result = await mutateData((data) => {
    if (!BOOKABLE_HALLS.has(hall)) {
      return { status: 400, error: 'Please choose a hall listed by HallConnect.' };
    }
    if (findMaintenanceConflict(data, hall, date, startMinutes, endMinutes)) {
      return { status: 409, error: 'This hall is blocked for maintenance during that time.' };
    }
    if (findBookingConflict(data, hall, date, startMinutes, endMinutes)) {
      return { status: 409, error: 'This hall is already requested during that time.' };
    }
    const user = data.users.find((candidate) => candidate.id === req.user.id);
    if (user) {
      user.branch = branch.trim();
      user.academicYear = academicYear;
    }
    data.bookings.push(newBooking);
    return {
      status: 201,
      booking: newBooking,
      profile: user ? publicUser(user) : req.user
    };
  });
  if (result.status !== 201) {
    return res.status(result.status).json({ error: result.error });
  }
  if (result.profile !== req.user) {
    for (const session of sessions.values()) {
      if (session.user.id === result.profile.id) {
        Object.assign(session.user, result.profile);
      }
    }
  }
  res.status(201).json({
    message: 'Booking request submitted',
    booking: result.booking,
    profile: result.profile
  });
});

app.patch('/api/bookings/:id', requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  const rejectionNote = typeof req.body.rejectionNote === 'string'
    ? req.body.rejectionNote.trim()
    : '';
  const decisionNote = typeof req.body.decisionNote === 'string'
    ? req.body.decisionNote.trim()
    : '';
  const cancellationNote = typeof req.body.cancellationNote === 'string'
    ? req.body.cancellationNote.trim()
    : '';

  if (!['Approved', 'Rejected', 'Cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Status must be Approved, Rejected, or Cancelled.' });
  }
  if (status === 'Rejected' && (!rejectionNote || rejectionNote.length > 1000)) {
    return res.status(400).json({ error: 'A rejection reason of 1 to 1000 characters is required.' });
  }
  if (decisionNote.length > 1000) {
    return res.status(400).json({ error: 'The booking decision note cannot exceed 1000 characters.' });
  }
  if (status === 'Cancelled' && (!cancellationNote || cancellationNote.length > 1000)) {
    return res.status(400).json({ error: 'A cancellation reason of 1 to 1000 characters is required.' });
  }

  const result = await mutateData((data) => {
    const booking = data.bookings.find((item) => item.id === id);
    if (!booking) return { status: 404, error: 'Booking not found.' };
    if (status === 'Cancelled') {
      if (!['Pending', 'Approved'].includes(booking.status)) {
        return { status: 409, error: 'Only pending or approved bookings can be cancelled.' };
      }
    } else if (booking.status !== 'Pending') {
      return { status: 409, error: 'Only pending booking requests can be approved or rejected.' };
    }
    if (booking.cancellationRequest?.status === 'Pending') {
      return { status: 409, error: 'Resolve the pending student cancellation request first.' };
    }
    if (status === 'Approved') {
      const startMinutes = timeToMinutes(booking.start || booking.startTime);
      const endMinutes = timeToMinutes(booking.end || booking.endTime);
      if (startMinutes !== null && endMinutes !== null &&
          (findBookingConflict(
            data,
            booking.hall,
            booking.date || booking.eventDate,
            startMinutes,
            endMinutes,
            booking.id
          ) || findMaintenanceConflict(
            data,
            booking.hall,
            booking.date || booking.eventDate,
            startMinutes,
            endMinutes
          ))) {
        return { status: 409, error: 'This booking conflicts with another booking or maintenance schedule.' };
      }
    }

    const decisionAt = new Date().toISOString();
    const note = status === 'Rejected'
      ? rejectionNote
      : status === 'Cancelled'
        ? cancellationNote
        : decisionNote || 'Booking confirmed by the admin.';
    booking.status = status;
    booking.rejectionNote = status === 'Rejected' ? rejectionNote : '';
    booking.decisionNote = status === 'Approved' ? decisionNote : '';
    if (status === 'Cancelled') {
      booking.cancellationNote = cancellationNote;
      booking.cancelledAt = decisionAt;
    }
    booking.decidedAt = decisionAt;
    booking.decisionHistory = Array.isArray(booking.decisionHistory) ? booking.decisionHistory : [];
    booking.decisionHistory.push({
      status,
      timestamp: booking.decidedAt,
      actorName: req.user.name,
      actorRole: req.user.role,
      actorEmail: req.user.email,
      note
    });
    const owner = data.users.find((user) =>
      user.id === booking.ownerId ||
      (!booking.ownerId && user.email.toLowerCase() === String(booking.ownerEmail || '').toLowerCase())
    );
    if (owner?.role === 'student') {
      addNotification(data, {
        recipientId: owner.id,
        type: 'booking-decision',
        title: `Booking ${status.toLowerCase()}`,
        message: status === 'Approved'
          ? `Your ${booking.hall} booking for ${booking.date || booking.eventDate} was approved${decisionNote ? `: ${decisionNote}` : '.'}`
          : status === 'Rejected'
            ? `Your ${booking.hall} booking request was rejected: ${rejectionNote}`
            : `Your ${booking.hall} booking was cancelled: ${cancellationNote}`,
        bookingId: booking.id
      });
    }
    return { status: 200, booking };
  });
  if (result.status !== 200) {
    return res.status(result.status).json({ error: result.error });
  }
  res.json({ message: `Booking status changed to ${status}`, booking: result.booking });
});

app.post('/api/bookings/:id/cancel', requireAuth, async (req, res) => {
  const note = typeof req.body.note === 'string' ? req.body.note.trim() : '';
  if (!note || note.length > 1000) {
    return res.status(400).json({ error: 'A cancellation reason of 1 to 1000 characters is required.' });
  }
  const result = await mutateData((data) => {
    const booking = data.bookings.find((item) => item.id === req.params.id);
    if (!booking) return { status: 404, error: 'Booking request not found.' };
    const isOwner = booking.ownerId === req.user.id ||
      (!booking.ownerId && booking.ownerEmail === req.user.email);
    if (!isOwner || req.user.role !== 'student') {
      return { status: 403 };
    }
    if (!['Pending', 'Approved'].includes(booking.status)) {
      return { status: 409, error: 'Only pending or approved bookings can be cancelled.' };
    }
    if (booking.cancellationRequest?.status === 'Pending') {
      return { status: 409, error: 'A cancellation request is already awaiting admin review.' };
    }
    const requestedAt = new Date().toISOString();
    booking.cancellationRequest = {
      status: 'Pending',
      reason: note,
      requestedAt
    };
    booking.decisionHistory = Array.isArray(booking.decisionHistory) ? booking.decisionHistory : [];
    booking.decisionHistory.push({
      status: 'Cancellation requested',
      timestamp: requestedAt,
      actorName: req.user.name,
      actorRole: req.user.role,
      actorEmail: req.user.email,
      note
    });
    return { status: 200, booking };
  });
  if (result.status !== 200) {
    return res.status(result.status).json({
      error: result.error || (result.status === 403
        ? 'You cannot cancel this booking request.'
        : 'Booking request not found.')
    });
  }
  res.json({ message: 'Cancellation request submitted for admin review.', booking: result.booking });
});

app.post('/api/bookings/:id/cancellation/decision', requireAuth, requireAdmin, async (req, res) => {
  const { status } = req.body;
  const responseNote = typeof req.body.responseNote === 'string' ? req.body.responseNote.trim() : '';
  if (!['Approved', 'Rejected'].includes(status)) {
    return res.status(400).json({ error: 'Cancellation decision must be Approved or Rejected.' });
  }
  if (status === 'Rejected' && (!responseNote || responseNote.length > 1000)) {
    return res.status(400).json({ error: 'A response of 1 to 1000 characters is required when rejecting a cancellation.' });
  }

  const result = await mutateData((data) => {
    const booking = data.bookings.find((item) => item.id === req.params.id);
    if (!booking) return { status: 404, error: 'Booking request not found.' };
    if (booking.cancellationRequest?.status !== 'Pending') {
      return { status: 409, error: 'There is no pending cancellation request for this booking.' };
    }

    const decidedAt = new Date().toISOString();
    booking.cancellationRequest.status = status;
    booking.cancellationRequest.decidedAt = decidedAt;
    booking.cancellationRequest.adminNote = status === 'Rejected' ? responseNote : '';
    if (status === 'Approved') {
      booking.status = 'Cancelled';
      booking.cancellationNote = booking.cancellationRequest.reason;
      booking.cancelledAt = decidedAt;
    }
    booking.decisionHistory = Array.isArray(booking.decisionHistory) ? booking.decisionHistory : [];
    booking.decisionHistory.push({
      status: status === 'Approved' ? 'Cancelled' : 'Cancellation request rejected',
      timestamp: decidedAt,
      actorName: req.user.name,
      actorRole: req.user.role,
      actorEmail: req.user.email,
      note: status === 'Approved'
        ? booking.cancellationRequest.reason
        : responseNote
    });
    const owner = data.users.find((user) =>
      user.id === booking.ownerId ||
      (!booking.ownerId && user.email.toLowerCase() === String(booking.ownerEmail || '').toLowerCase())
    );
    if (owner?.role === 'student') {
      addNotification(data, {
        recipientId: owner.id,
        type: 'booking-decision',
        title: status === 'Approved' ? 'Booking cancelled' : 'Cancellation request declined',
        message: status === 'Approved'
          ? `Your cancellation request for ${booking.hall} on ${booking.date || booking.eventDate} was approved.`
          : `Your cancellation request was declined: ${responseNote}`,
        bookingId: booking.id
      });
    }
    return { status: 200, booking };
  });
  if (result.status !== 200) {
    return res.status(result.status).json({ error: result.error });
  }
  res.json({
    message: status === 'Approved' ? 'Booking cancelled successfully.' : 'Cancellation request rejected.',
    booking: result.booking
  });
});

app.get('/api/events', async (req, res) => {
  const data = await loadData();
  const events = [...data.events].reverse();
  res.json(req.query.metadata === '1'
    ? events.map(({ image, ...event }) => event)
    : events);
});

app.post('/api/events', requireAuth, requireAdmin, async (req, res) => {
  const {
    title,
    date,
    startTime,
    endDate,
    endTime,
    venue,
    description,
    category = 'Campus event',
    organizingBranch = '',
    image = ''
  } = req.body;
  if (typeof title !== 'string' || !title.trim() ||
      title.trim().length > 200 ||
      !validDate(date) ||
      (startTime !== undefined && timeToMinutes(startTime) === null) ||
      (endDate !== undefined && (!validDate(endDate) || endDate < date)) ||
      (endTime !== undefined && timeToMinutes(endTime) === null) ||
      typeof description !== 'string' || !description.trim() || description.length > 5000 ||
      (typeof venue === 'string' && venue.length > 200) ||
      typeof category !== 'string' || !category.trim() || category.trim().length > 80 ||
      typeof organizingBranch !== 'string' || organizingBranch.length > 120) {
    return res.status(400).json({ error: 'Enter a valid event title, date, end date/time, and description.' });
  }
  if ((endDate || date) === date &&
      timeToMinutes(endTime || '23:59') <= timeToMinutes(startTime || '09:00')) {
    return res.status(400).json({ error: 'Event end time must be later than its start time.' });
  }
  if (!isValidEventImage(image)) {
    return res.status(400).json({ error: 'Event image must be a valid image no larger than 5 MB.' });
  }

  const event = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    title: title.trim(),
    date,
    startTime: startTime || '09:00',
    endDate: endDate || date,
    endTime: endTime || '23:59',
    venue: typeof venue === 'string' ? venue.trim() : '',
    category: category.trim(),
    organizingBranch: organizingBranch.trim(),
    description: description.trim(),
    image,
    createdAt: new Date().toISOString(),
    editHistory: []
  };
  await mutateData((data) => {
    data.events.push(event);
    notifyStudents(data, {
      type: 'campus-event',
      title: 'New campus event',
      message: `${event.title} is scheduled for ${event.date}${event.venue ? ` at ${event.venue}` : ''}.`,
      eventId: event.id
    });
  });
  res.status(201).json({ message: 'Event published.', event });
});

app.put('/api/events/:id', requireAuth, requireAdmin, async (req, res) => {
  const {
    title,
    date,
    startTime,
    endDate,
    endTime,
    venue,
    description,
    category = 'Campus event',
    organizingBranch = '',
    image
  } = req.body;
  if (typeof title !== 'string' || !title.trim() ||
      title.trim().length > 200 ||
      !validDate(date) ||
      (startTime !== undefined && timeToMinutes(startTime) === null) ||
      (endDate !== undefined && (!validDate(endDate) || endDate < date)) ||
      (endTime !== undefined && timeToMinutes(endTime) === null) ||
      typeof description !== 'string' || !description.trim() || description.length > 5000 ||
      typeof venue !== 'string' || venue.length > 200 ||
      typeof category !== 'string' || !category.trim() || category.trim().length > 80 ||
      typeof organizingBranch !== 'string' || organizingBranch.length > 120) {
    return res.status(400).json({ error: 'Enter a valid event title, date, end date/time, venue, and description.' });
  }
  if ((endDate || date) === date &&
      timeToMinutes(endTime || '23:59') <= timeToMinutes(startTime || '09:00')) {
    return res.status(400).json({ error: 'Event end time must be later than its start time.' });
  }
  if (image !== undefined && !isValidEventImage(image)) {
    return res.status(400).json({ error: 'Event image must be a valid image no larger than 5 MB.' });
  }

  const updated = await mutateData((data) => {
    const event = data.events.find((item) => item.id === req.params.id);
    if (!event) return null;

    event.title = title.trim();
    event.date = date;
    event.startTime = startTime || '09:00';
    event.endDate = endDate || date;
    event.endTime = endTime || '23:59';
    event.venue = venue.trim();
    event.category = category.trim();
    event.organizingBranch = organizingBranch.trim();
    event.description = description.trim();
    if (image !== undefined) event.image = image;
    event.updatedAt = new Date().toISOString();
    event.editHistory = Array.isArray(event.editHistory) ? event.editHistory : [];
    event.editHistory.push({
      timestamp: event.updatedAt,
      actorName: req.user.name,
      actorEmail: req.user.email
    });
    return event;
  });
  if (!updated) {
    return res.status(404).json({ error: 'Event not found.' });
  }
  res.json({ message: 'Event updated.', event: updated });
});

app.delete('/api/events/:id', requireAuth, requireAdmin, async (req, res) => {
  const removed = await mutateData((data) => {
    const eventIndex = data.events.findIndex((event) => event.id === req.params.id);
    if (eventIndex === -1) return null;
    return data.events.splice(eventIndex, 1)[0];
  });
  if (!removed) {
    return res.status(404).json({ error: 'Event not found.' });
  }
  res.json({ message: 'Event removed.', event: removed });
});

app.get('/api/admin/bookings.xlsx', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const data = await loadData();
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'HallConnect';
    workbook.created = new Date();

    const bookingSheet = workbook.addWorksheet('Bookings', { views: [{ state: 'frozen', ySplit: 1 }] });
    bookingSheet.columns = [
      { header: 'Record type', key: 'recordType', width: 18 },
      { header: 'Booking ID', key: 'id', width: 22 },
      { header: 'Student name', key: 'name', width: 24 },
      { header: 'Student ID', key: 'studentId', width: 18 },
      { header: 'Student email', key: 'email', width: 30 },
      { header: 'Branch / department', key: 'branch', width: 24 },
      { header: 'Academic year', key: 'academicYear', width: 16 },
      { header: 'Hall', key: 'hall', width: 24 },
      { header: 'Event type', key: 'eventType', width: 22 },
      { header: 'Event date', key: 'date', width: 16 },
      { header: 'Start time', key: 'start', width: 16 },
      { header: 'End time', key: 'end', width: 16 },
      { header: 'Attendees', key: 'attendees', width: 13 },
      { header: 'Purpose / requirements', key: 'purpose', width: 45 },
      { header: 'Current status', key: 'status', width: 16 },
      { header: 'Rejection reason', key: 'rejectionNote', width: 45 },
      { header: 'Cancellation reason', key: 'cancellationNote', width: 40 },
      { header: 'Submitted at', key: 'createdAt', width: 26 },
      { header: 'Last decided at', key: 'decidedAt', width: 26 },
      { header: 'Cancelled at', key: 'cancelledAt', width: 26 },
      { header: 'Cancellation request reason', key: 'cancellationRequestReason', width: 45 },
      { header: 'Cancellation request status', key: 'cancellationRequestStatus', width: 24 },
      { header: 'Admin response to cancellation', key: 'cancellationAdminNote', width: 45 },
      { header: 'Maintenance started at', key: 'maintenanceStartedAt', width: 26 },
      { header: 'Maintenance ended at', key: 'maintenanceEndedAt', width: 26 },
      { header: 'Maintenance reason', key: 'maintenanceReason', width: 45 }
    ];
    styleWorksheetHeader(bookingSheet);
    for (const booking of data.bookings) {
      bookingSheet.addRow({
        recordType: 'Booking',
        id: booking.id,
        name: booking.name || booking.applicantName || '',
        studentId: booking.studentId || booking.department || '',
        email: booking.email || booking.ownerEmail || '',
        branch: booking.branch || '',
        academicYear: booking.academicYear || '',
        hall: booking.hall || '',
        eventType: booking.eventType || '',
        date: booking.date || booking.eventDate || '',
        start: formatBookingTime(booking.start || ''),
        end: formatBookingTime(booking.end || ''),
        attendees: booking.attendees ?? '',
        purpose: booking.purpose || '',
        status: booking.status || 'Pending',
        rejectionNote: booking.rejectionNote || '',
        cancellationNote: booking.cancellationNote || '',
        createdAt: booking.createdAt || '',
        decidedAt: booking.decidedAt || '',
        cancelledAt: booking.cancelledAt || '',
        cancellationRequestReason: booking.cancellationRequest?.reason || '',
        cancellationRequestStatus: booking.cancellationRequest?.status || '',
        cancellationAdminNote: booking.cancellationRequest?.adminNote || ''
      });
    }
    for (const item of data.maintenance) {
      bookingSheet.addRow({
        recordType: item.startedAt ? 'Maintenance (Started)' : 'Maintenance (Scheduled)',
        hall: item.hall || '',
        date: item.date || '',
        start: formatBookingTime(item.start || ''),
        end: formatBookingTime(item.end || ''),
        status: item.startedAt ? 'In progress' : 'Scheduled',
        createdAt: item.createdAt || '',
        maintenanceStartedAt: item.startedAt || '',
        maintenanceReason: item.reason || ''
      });
    }
    for (const item of data.maintenanceHistory) {
      bookingSheet.addRow({
        recordType: 'Maintenance',
        hall: item.hall || '',
        date: item.date || '',
        start: formatBookingTime(item.start || ''),
        end: formatBookingTime(item.end || ''),
        status: item.status || 'Completed',
        createdAt: item.createdAt || '',
        maintenanceStartedAt: item.startedAt || '',
        maintenanceEndedAt: item.endedAt || '',
        maintenanceReason: item.reason || ''
      });
    }
    bookingSheet.autoFilter = { from: 'A1', to: `${bookingSheet.getColumn(26).letter}1` };

    const historySheet = workbook.addWorksheet('Decision history', { views: [{ state: 'frozen', ySplit: 1 }] });
    historySheet.columns = [
      { header: 'Booking ID', key: 'bookingId', width: 22 },
      { header: 'Student name', key: 'studentName', width: 24 },
      { header: 'Branch / department', key: 'branch', width: 24 },
      { header: 'Academic year', key: 'academicYear', width: 16 },
      { header: 'Student email', key: 'studentEmail', width: 30 },
      { header: 'Hall', key: 'hall', width: 24 },
      { header: 'Event date', key: 'date', width: 16 },
      { header: 'Status / action', key: 'status', width: 20 },
      { header: 'Timestamp', key: 'timestamp', width: 28 },
      { header: 'Actor', key: 'actorName', width: 24 },
      { header: 'Actor role', key: 'actorRole', width: 16 },
      { header: 'Actor email', key: 'actorEmail', width: 30 },
      { header: 'Decision / cancellation note', key: 'note', width: 55 }
    ];
    styleWorksheetHeader(historySheet);
    for (const booking of data.bookings) {
      const history = Array.isArray(booking.decisionHistory) ? booking.decisionHistory : [];
      const rows = history.length ? history : [{
        status: booking.status || 'Pending',
        timestamp: '',
        actorName: 'Unknown (legacy record)',
        actorRole: '',
        actorEmail: '',
        note: booking.rejectionNote || booking.cancellationNote || 'No historical decision details were stored.'
      }];
      for (const item of rows) {
        historySheet.addRow({
          bookingId: booking.id,
          studentName: booking.name || booking.applicantName || '',
          branch: booking.branch || '',
          academicYear: booking.academicYear || '',
          studentEmail: booking.email || booking.ownerEmail || '',
          hall: booking.hall || '',
          date: booking.date || booking.eventDate || '',
          status: item.status || '',
          timestamp: item.timestamp || '',
          actorName: item.actorName || '',
          actorRole: item.actorRole || '',
          actorEmail: item.actorEmail || '',
          note: item.note || ''
        });
      }
    }
    historySheet.autoFilter = { from: 'A1', to: 'M1' };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="hallconnect-bookings-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    next(error);
  }
});

app.get('/api/admin/accounts', requireAuth, requireAdmin, async (req, res) => {
  const data = await loadData();
  res.json(data.users.map((user) => ({
    id: user.id,
    name: user.name,
    studentId: user.studentId,
    email: user.email,
    createdAt: user.createdAt
  })));
});

app.delete('/api/admin/accounts/:id', requireAuth, requireAdmin, async (req, res) => {
  const result = await mutateData((data) => {
    const accountIndex = data.users.findIndex((user) =>
      user.id === req.params.id && user.role === 'student'
    );
    if (accountIndex === -1) return null;

    const [account] = data.users.splice(accountIndex, 1);
    const email = typeof account.email === 'string' ? account.email.trim().toLowerCase() : '';
    const bookingsBeforeDeletion = data.bookings.length;
    data.bookings = data.bookings.filter((booking) => {
      if (booking.ownerId === account.id) return false;
      return Boolean(booking.ownerId) || !email ||
        typeof booking.ownerEmail !== 'string' ||
        booking.ownerEmail.trim().toLowerCase() !== email;
    });
    const deletedBookings = bookingsBeforeDeletion - data.bookings.length;
    data.notifications = (Array.isArray(data.notifications) ? data.notifications : [])
      .filter((notification) => notification.recipientId !== account.id);
    return { account, deletedBookings };
  });
  if (!result) {
    return res.status(404).json({ error: 'Student account not found.' });
  }

  for (const [token, session] of sessions) {
    if (session.user.id === result.account.id) sessions.delete(token);
  }

  res.json({
    message: `Student account and ${result.deletedBookings} booking record${result.deletedBookings === 1 ? '' : 's'} deleted.`,
    deletedBookings: result.deletedBookings
  });
});

app.get('/api/admin/accounts.xlsx', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const data = await loadData();
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'HallConnect';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Student logins', { views: [{ state: 'frozen', ySplit: 3 }] });
    sheet.mergeCells('A1:E1');
    sheet.getCell('A1').value = 'Student passwords are securely hashed and cannot be viewed or exported.';
    sheet.getCell('A1').font = { bold: true, color: { argb: 'FF164B3B' } };
    sheet.getCell('A1').alignment = { wrapText: true };
    sheet.getRow(1).height = 30;
    sheet.addRow([]);
    sheet.columns = [
      { key: 'name', width: 28 },
      { key: 'studentId', width: 22 },
      { key: 'email', width: 36 },
      { key: 'createdAt', width: 28 },
      { key: 'password', width: 48 }
    ];
    const header = sheet.getRow(3);
    header.values = ['Student name', 'Student ID', 'Login email', 'Account created', 'Password'];
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF164B3B' } };
    header.alignment = { vertical: 'middle', wrapText: true };
    header.height = 28;

    for (const user of data.users) {
      sheet.addRow({
        name: user.name,
        studentId: user.studentId,
        email: user.email,
        createdAt: user.createdAt || '',
        password: 'Not available: stored as a secure one-way hash'
      });
    }
    sheet.autoFilter = { from: 'A3', to: 'E3' };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="hallconnect-student-login-details-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    next(error);
  }
});

app.get('/admin.html', (req, res) => {
  if (fs.existsSync(HOME_PAGE)) {
    return res.redirect('/?portal=admin');
  }
  return res.redirect(`${FRONTEND_URL}/?portal=admin`);
});

app.get('/', (req, res) => {
  if (fs.existsSync(HOME_PAGE)) {
    return res.sendFile(HOME_PAGE);
  }
  return res.json({
    status: 'ok',
    service: 'HallConnect API',
    frontend: FRONTEND_URL,
    message: 'The web app is hosted separately. Open the frontend URL to use HallConnect.'
  });
});

app.get('/index.html', (req, res) => {
  if (fs.existsSync(HOME_PAGE)) {
    return res.sendFile(HOME_PAGE);
  }
  return res.status(404).json({
    error: 'The HallConnect web app is hosted separately.',
    frontend: FRONTEND_URL
  });
});

app.get('/frontend/hallconnect.js', (req, res) => {
  const clientScript = path.join(FRONTEND_DIR, 'hallconnect.js');
  if (!fs.existsSync(clientScript)) {
    return res.status(404).json({
      error: 'The HallConnect frontend assets are hosted separately.',
      frontend: FRONTEND_URL
    });
  }
  return res.sendFile(clientScript);
});

app.use('/frontend', express.static(FRONTEND_DIR));
app.use('/assets', express.static(path.join(__dirname, '..', 'assets')));
app.use(express.static(FRONTEND_DIR));

function styleWorksheetHeader(worksheet) {
  const header = worksheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF164B3B' } };
  header.alignment = { vertical: 'middle', wrapText: true };
  header.height = 30;
}

function formatBookingTime(value) {
  if (typeof value !== 'string') return '';
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return value;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return value;
  return `${hours % 12 || 12}:${match[2]} ${hours < 12 ? 'AM' : 'PM'}`;
}

function timeToMinutes(value) {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) {
    return null;
  }
  const [hours, minutes] = value.split(':').map(Number);
  if (hours > 23 || minutes > 59) {
    return null;
  }
  return hours * 60 + minutes;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isValidEventImage(image) {
  if (typeof image !== 'string') return false;
  if (!image) return true;

  const match = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/]*={0,2})$/i.exec(image);
  if (!match || match[1].length % 4 !== 0) return false;

  const imageBytes = Buffer.from(match[1], 'base64');
  return imageBytes.length > 0 &&
    imageBytes.length <= MAX_EVENT_IMAGE_BYTES &&
    imageBytes.toString('base64') === match[1];
}

async function startServer() {
  await initializeStorage();
  const server = app.listen(PORT, () => {
    console.log(`Backend server running on port ${PORT}`);
    if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) {
      console.warn('Using local demo administrator credentials. Set ADMIN_EMAIL and ADMIN_PASSWORD before deployment.');
    }
  });
  const cleanupTimer = setInterval(() => {
    mutateData((data) => settleTimeSensitiveRecords(data))
      .catch((error) => console.error('Could not update completed events or maintenance records.', error));
  }, 60 * 1000);
  cleanupTimer.unref();
  if (pool) {
    server.on('close', () => {
      clearInterval(cleanupTimer);
      pool.end();
    });
  } else {
    server.on('close', () => clearInterval(cleanupTimer));
  }
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error('Could not initialize HallConnect storage.', error);
    process.exitCode = 1;
  });
}

module.exports = app;