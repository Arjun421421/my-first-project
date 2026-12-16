const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { after, before, test } = require('node:test');

const originalEnvironment = {};
const environmentKeys = ['ADMIN_EMAIL', 'ADMIN_PASSWORD', 'DATA_FILE', 'DATABASE_URL', 'NODE_ENV'];
let baseUrl;
let server;
let tempDirectory;

before(async () => {
  for (const key of environmentKeys) originalEnvironment[key] = process.env[key];
  tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'hallconnect-workflows-'));
  process.env.ADMIN_EMAIL = 'admin@example.test';
  process.env.ADMIN_PASSWORD = 'test-admin-password-2026';
  process.env.DATA_FILE = path.join(tempDirectory, 'data.json');
  process.env.DATABASE_URL = '';
  process.env.NODE_ENV = 'test';

  const app = require('../server');
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
  if (tempDirectory) await fs.rm(tempDirectory, { recursive: true, force: true });

  for (const key of environmentKeys) {
    if (originalEnvironment[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnvironment[key];
  }
});

async function request(pathname, { method = 'GET', body, cookie } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;

  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return {
    response,
    data: response.headers.get('content-type')?.includes('application/json')
      ? await response.json()
      : await response.arrayBuffer()
  };
}

function sessionCookie(response) {
  return response.headers.get('set-cookie').split(';', 1)[0];
}

async function registerAndLogin(email, studentId, name) {
  const registration = await request('/auth/register', {
    method: 'POST',
    body: { name, studentId, email, password: 'student-password' }
  });
  assert.equal(registration.response.status, 201);
  const login = await request('/auth/login', {
    method: 'POST',
    body: { email, password: 'student-password', role: 'student' }
  });
  assert.equal(login.response.status, 200);
  return { cookie: sessionCookie(login.response), user: login.data.user };
}

test('booking, maintenance, event, notification, and export workflows are authorized and persistent', async () => {
  const student = await registerAndLogin('student@example.test', 'STU-001', 'Test Student');
  const secondStudent = await registerAndLogin('second@example.test', 'STU-002', 'Second Student');
  const adminLogin = await request('/auth/login', {
    method: 'POST',
    body: {
      email: 'admin@example.test',
      password: 'test-admin-password-2026',
      role: 'admin'
    }
  });
  assert.equal(adminLogin.response.status, 200);
  const adminCookie = sessionCookie(adminLogin.response);

  const duplicateStudentId = await request('/auth/register', {
    method: 'POST',
    body: {
      name: 'Duplicate Student',
      studentId: 'stu-001',
      email: 'duplicate@example.test',
      password: 'student-password'
    }
  });
  assert.equal(duplicateStudentId.response.status, 409);

  const studentCannotReadAdminData = await request('/maintenance', { cookie: student.cookie });
  assert.equal(studentCannotReadAdminData.response.status, 403);
  const studentCannotPublish = await request('/events', {
    method: 'POST',
    cookie: student.cookie,
    body: { title: 'Forbidden event' }
  });
  assert.equal(studentCannotPublish.response.status, 403);

  const date = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const bookingPayload = {
    hall: 'Auditorium',
    eventType: 'Workshop',
    date,
    attendees: 20,
    start: '10:00',
    end: '11:00',
    purpose: 'Concurrency workflow test',
    branch: 'Computer Science',
    academicYear: '2nd Year'
  };
  const racingBookings = await Promise.all([
    request('/bookings', { method: 'POST', cookie: student.cookie, body: bookingPayload }),
    request('/bookings', { method: 'POST', cookie: student.cookie, body: bookingPayload })
  ]);
  assert.deepEqual(racingBookings.map(({ response }) => response.status).sort(), [201, 409]);
  const booking = racingBookings.find(({ response }) => response.status === 201).data.booking;

  const otherStudentBookings = await request('/bookings', { cookie: secondStudent.cookie });
  assert.equal(otherStudentBookings.data.length, 0);

  const decision = await request(`/bookings/${booking.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { status: 'Approved', decisionNote: 'Approved for the workshop.' }
  });
  assert.equal(decision.response.status, 200);
  const updatedProfile = await request('/auth/me', { cookie: student.cookie });
  assert.equal(updatedProfile.data.user.branch, 'Computer Science');
  assert.equal(updatedProfile.data.user.academicYear, '2nd Year');
  const conflictingAvailability = await request(
    `/availability?hall=Auditorium&date=${date}&start=10%3A30&end=11%3A30`
  );
  assert.equal(conflictingAvailability.data.available, false);

  const conflictingMaintenance = await request('/maintenance', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      hall: 'Auditorium', date, start: '10:30', end: '11:30', reason: 'Repair'
    }
  });
  assert.equal(conflictingMaintenance.response.status, 409);
  const maintenance = await request('/maintenance', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      hall: 'Seminar Hall', date, start: '12:00', end: '13:00', reason: 'Projector service'
    }
  });
  assert.equal(maintenance.response.status, 201);
  const maintenanceAvailability = await request(
    `/availability?hall=Seminar%20Hall&date=${date}&start=12%3A15&end=12%3A45`
  );
  assert.equal(maintenanceAvailability.data.available, false);

  const cancellation = await request(`/bookings/${booking.id}/cancel`, {
    method: 'POST',
    cookie: student.cookie,
    body: { note: 'Schedule changed.' }
  });
  assert.equal(cancellation.response.status, 200);
  const otherStudentCancellation = await request(`/bookings/${booking.id}/cancel`, {
    method: 'POST',
    cookie: secondStudent.cookie,
    body: { note: 'Not my booking.' }
  });
  assert.equal(otherStudentCancellation.response.status, 403);
  const declineCancellation = await request(`/bookings/${booking.id}/cancellation/decision`, {
    method: 'POST',
    cookie: adminCookie,
    body: { status: 'Rejected', responseNote: 'The event is still scheduled.' }
  });
  assert.equal(declineCancellation.response.status, 200);
  const secondCancellation = await request(`/bookings/${booking.id}/cancel`, {
    method: 'POST',
    cookie: student.cookie,
    body: { note: 'The event has now been rescheduled.' }
  });
  assert.equal(secondCancellation.response.status, 200);
  const approveCancellation = await request(`/bookings/${booking.id}/cancellation/decision`, {
    method: 'POST',
    cookie: adminCookie,
    body: { status: 'Approved' }
  });
  assert.equal(approveCancellation.response.status, 200);
  const completeHistory = await request('/bookings', { cookie: student.cookie });
  assert.equal(completeHistory.data[0].status, 'Cancelled');
  assert.equal(completeHistory.data[0].decisionHistory.length >= 5, true);

  const rejectedBooking = await request('/bookings', {
    method: 'POST',
    cookie: student.cookie,
    body: { ...bookingPayload, start: '11:00', end: '12:00', purpose: 'Rejection workflow test' }
  });
  assert.equal(rejectedBooking.response.status, 201);
  const rejection = await request(`/bookings/${rejectedBooking.data.booking.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { status: 'Rejected', rejectionNote: 'Please choose another date.' }
  });
  assert.equal(rejection.response.status, 200);
  assert.equal(rejection.data.booking.rejectionNote, 'Please choose another date.');

  const event = await request('/events', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      title: 'Campus workshop',
      date,
      startTime: '15:00',
      endDate: date,
      endTime: '16:00',
      venue: 'Seminar Hall',
      description: 'Workflow test event',
      category: 'Workshop',
      organizingBranch: 'Computer Science',
      image: 'data:image/png;base64,aGVsbG8='
    }
  });
  assert.equal(event.response.status, 201);
  assert.match(event.data.event.image, /^data:image\/png;base64,/);
  const invalidEventTime = await request('/events', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      title: 'Invalid event time',
      date,
      startTime: '15:00',
      endDate: date,
      endTime: '15:00',
      venue: 'Seminar Hall',
      description: 'End time cannot match start time.',
      category: 'Workshop'
    }
  });
  assert.equal(invalidEventTime.response.status, 400);

  const schedule = await request('/schedule');
  assert.equal(schedule.data.some((item) => item.title === 'Campus workshop'), true);
  assert.equal(schedule.data.some((item) => item.type === 'maintenance'), true);
  const notifications = await request('/notifications', { cookie: student.cookie });
  assert.equal(notifications.response.status, 200);
  assert.deepEqual(
    new Set(notifications.data.map((item) => item.type)),
    new Set(['booking-decision', 'maintenance', 'campus-event'])
  );
  const decisionNotification = notifications.data.find((item) => item.type === 'booking-decision');
  const markedRead = await request(`/notifications/${decisionNotification.id}`, {
    method: 'PATCH',
    cookie: student.cookie,
    body: { isRead: true }
  });
  assert.equal(markedRead.response.status, 200);
  assert.ok(markedRead.data.notification.readAt);
  const markedUnread = await request(`/notifications/${decisionNotification.id}`, {
    method: 'PATCH',
    cookie: student.cookie,
    body: { isRead: false }
  });
  assert.equal(markedUnread.data.notification.readAt, null);
  const crossAccountUpdate = await request(`/notifications/${decisionNotification.id}`, {
    method: 'PATCH',
    cookie: secondStudent.cookie,
    body: { isRead: true }
  });
  assert.equal(crossAccountUpdate.response.status, 404);

  const bookingExport = await request('/admin/bookings.xlsx', { cookie: adminCookie });
  assert.equal(bookingExport.response.status, 200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(bookingExport.data));
  assert.equal(workbook.getWorksheet('Bookings').getRow(2).getCell(3).value, 'Test Student');
  assert.equal(workbook.getWorksheet('Decision history').rowCount > 1, true);

  const accountExport = await request('/admin/accounts.xlsx', { cookie: adminCookie });
  assert.equal(accountExport.response.status, 200);
  const accountWorkbook = new ExcelJS.Workbook();
  await accountWorkbook.xlsx.load(Buffer.from(accountExport.data));
  const exportedText = accountWorkbook.getWorksheet('Student logins').getSheetValues().flat().join(' ');
  assert.match(exportedText, /student@example\.test/);
  assert.doesNotMatch(exportedText, /student-password/);
});
