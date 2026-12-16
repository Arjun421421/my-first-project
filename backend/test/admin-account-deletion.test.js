const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const originalEnvironment = {};
const environmentKeys = ['ADMIN_EMAIL', 'ADMIN_PASSWORD', 'DATA_FILE', 'DATABASE_URL', 'NODE_ENV'];
let baseUrl;
let server;
let tempDirectory;

before(async () => {
  for (const key of environmentKeys) originalEnvironment[key] = process.env[key];
  tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'hallconnect-delete-test-'));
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
  return { response, data: await response.json() };
}

test('admin deletion removes a student account, all booking records, and its sessions', async () => {
  const registration = await request('/auth/register', {
    method: 'POST',
    body: {
      name: 'Test Student',
      studentId: 'TEST-001',
      email: 'student@example.test',
      password: 'student-password'
    }
  });
  assert.equal(registration.response.status, 201);

  const studentLogin = await request('/auth/login', {
    method: 'POST',
    body: { email: 'student@example.test', password: 'student-password', role: 'student' }
  });
  assert.equal(studentLogin.response.status, 200);
  const studentCookie = studentLogin.response.headers.get('set-cookie').split(';', 1)[0];
  const studentId = studentLogin.data.user.id;

  const booking = await request('/bookings', {
    method: 'POST',
    cookie: studentCookie,
    body: {
      hall: 'Auditorium',
      eventType: 'Test event',
      date: '2030-04-04',
      attendees: 10,
      start: '10:00',
      end: '11:00',
      purpose: 'Deletion test',
      branch: 'Computer Science',
      academicYear: '1st Year'
    }
  });
  assert.equal(booking.response.status, 201);

  const dataFile = path.join(tempDirectory, 'data.json');
  const data = JSON.parse(await fs.readFile(dataFile, 'utf8'));
  const legacyBooking = { ...booking.data.booking, id: 'legacy-booking' };
  delete legacyBooking.ownerId;
  data.bookings.push(legacyBooking);
  await fs.writeFile(dataFile, JSON.stringify(data));

  const unauthenticatedDelete = await request(`/admin/accounts/${studentId}`, { method: 'DELETE' });
  assert.equal(unauthenticatedDelete.response.status, 401);
  const studentDelete = await request(`/admin/accounts/${studentId}`, {
    method: 'DELETE',
    cookie: studentCookie
  });
  assert.equal(studentDelete.response.status, 403);

  const adminLogin = await request('/auth/login', {
    method: 'POST',
    body: {
      email: 'admin@example.test',
      password: 'test-admin-password-2026',
      role: 'admin'
    }
  });
  assert.equal(adminLogin.response.status, 200);
  const adminCookie = adminLogin.response.headers.get('set-cookie').split(';', 1)[0];

  const deletion = await request(`/admin/accounts/${studentId}`, {
    method: 'DELETE',
    cookie: adminCookie
  });
  assert.equal(deletion.response.status, 200);
  assert.equal(deletion.data.deletedBookings, 2);

  const accounts = await request('/admin/accounts', { cookie: adminCookie });
  assert.equal(accounts.response.status, 200);
  assert.equal(accounts.data.some((account) => account.id === studentId), false);

  const bookings = await request('/bookings', { cookie: adminCookie });
  assert.equal(bookings.response.status, 200);
  assert.equal(bookings.data.length, 0);

  const invalidatedSession = await request('/auth/me', { cookie: studentCookie });
  assert.equal(invalidatedSession.data.user, null);
});
