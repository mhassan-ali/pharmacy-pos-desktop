const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmaspot-users-test-'));
process.env.APPDATA = root;
process.env.APPNAME = 'PharmaSpotTest';
fs.mkdirSync(path.join(root, process.env.APPNAME, 'server', 'databases'), { recursive: true });
const app = require('express')();
app.use(require('express').json());
const usersApi = require('../api/users');
app.use('/api', usersApi.authorize);
app.use('/api/users', usersApi);
const server = app.listen(0, '127.0.0.1');

async function request(route, method = 'GET', body, token) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
    method, body: body && JSON.stringify(body), headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { 'X-Access-Token': token } : {}) },
  });
  const text = await response.text();
  return { status: response.status, data: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text };
}

async function main() {
  try {
    if (!server.listening) await once(server, 'listening');
    assert.equal((await request('/users/check')).data.setupRequired, true);
    assert.equal((await request('/users/all')).status, 401);
    assert.equal((await request('/users/setup', 'POST', { username: 'owner', password: 'short' })).status, 400);
    const setup = await request('/users/setup', 'POST', { username: 'owner', password: 'secure-owner-pass-123' });
    assert.equal(setup.status, 200);
    let ownerToken = setup.data.token;
    assert.equal((await request('/users/check')).data.setupRequired, false);
    assert.equal((await request('/users/setup', 'POST', { username: 'intruder', password: 'secure-password-123' })).status, 403);
    assert.equal((await request('/users/login', 'POST', { username: 'owner', password: 'wrong' })).data.auth, false);
    const ownerLogin = (await request('/users/login', 'POST', { username: 'owner', password: 'secure-owner-pass-123' })).data;
    assert.equal(ownerLogin.auth, true);
    ownerToken = ownerLogin.token;
    assert.equal('password' in setup.data, false);
    assert.equal((await request('/users/all', 'GET', null, ownerToken)).data.some(user => 'password' in user), false);
    assert.equal((await request('/users/post', 'POST', { id: '', username: 'staff', fullname: 'Staff', password: 'short' }, ownerToken)).status, 400);
    const created = await request('/users/post', 'POST', { id: '', username: 'staff', fullname: 'Staff', password: 'secure-pass-123' }, ownerToken);
    assert.equal(created.status, 200);
    assert.equal('password' in created.data, false);
    const staff = (await request('/users/login', 'POST', { username: 'staff', password: 'secure-pass-123' })).data;
    assert.equal(staff.auth, true);
    assert.equal((await request('/inventory/products')).status, 401);
    assert.equal((await request('/inventory/product', 'POST', {}, staff.token)).status, 403);
    assert.equal((await request('/settings/post', 'POST', {}, staff.token)).status, 403);
    assert.equal((await request('/all', 'GET', null, staff.token)).status, 403);
    assert.equal((await request('/users/all', 'GET', null, staff.token)).status, 403);
    assert.equal((await request('/users/post', 'POST', { id: '', username: 'intruder', fullname: 'Intruder', password: 'secure-pass-123' }, staff.token)).status, 403);
    assert.equal((await request('/users/post', 'POST', { id: String(created.data._id), username: 'staff', fullname: 'Staff Updated', password: '', perm_products: 'on' }, staff.token)).status, 200);
    assert.equal((await request(`/users/user/${created.data._id}`, 'GET', null, staff.token)).data.perm_products, 0);
    assert.equal((await request(`/users/logout/${created.data._id}`, 'GET', null, staff.token)).status, 200);
    assert.equal((await request('/users/all', 'GET', null, staff.token)).status, 401);
    console.log('Owner setup, login, logout, user edits and role enforcement sample tests passed.');

    // Verify no-trigger promotion, legacy migration owner marking, and restored backup preservation
    await testNoTriggerPromotionAndMigration();
  } finally {
    server.close();
    require('../api/sqlite').db.close();
    if (path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'pharmaspot-users-test-')) fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testNoTriggerPromotionAndMigration() {
  const { DatabaseSync } = require('node:sqlite');
  const bcrypt = require('bcrypt');
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmaspot-owner-trigger-test-'));

  try {
    const pwHash = bcrypt.hashSync('testpass123456', 10);

    // PART A: Database with current schema (has is_owner column, but trigger dropped).
    // Database has NO owner, and someone does a raw INSERT of a staff user with id = 1 and is_owner = 0.
    // Verify that the user is NOT promoted to owner by the INSERT.
    const dbPathA = path.join(testDir, 'dbA.sqlite');
    const dbA = new DatabaseSync(dbPathA);
    const { runMigrations } = require('../api/sqlite');
    const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'api', 'sqlite.js'), 'utf8');
    const schemaMatch = schemaSql.match(/db\.exec\(`([\s\S]*?)`\);/);
    dbA.exec(schemaMatch[1]);
    runMigrations(dbA);

    // Verify trigger does not exist in database
    const triggerRow = dbA.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_users_owner_first'").get();
    assert.equal(triggerRow, undefined, 'trg_users_owner_first must not exist in database');

    // Raw insert of a staff user with id = 1 and is_owner = 0
    dbA.prepare(`
      INSERT INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings, is_owner)
      VALUES (1, 'staff_first', 'Staff One', ?, 1, 1, 1, 1, 1, 0)
    `).run(pwHash);

    const insertedUser = dbA.prepare("SELECT id, username, is_owner FROM users WHERE id = 1").get();
    assert.equal(insertedUser.is_owner, 0, 'Staff user with id=1 and is_owner=0 must NOT be promoted to owner on INSERT');
    dbA.close();

    // PART B: Legacy database WITHOUT is_owner column.
    // Populate with 2 users: id 1 (first user) and id 2 (second user).
    // Verify runMigrations() marks exactly one owner (oldest user, id 1 preferred).
    const dbPathB = path.join(testDir, 'dbB.sqlite');
    const dbB = new DatabaseSync(dbPathB);
    dbB.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, fullname TEXT NOT NULL,
        password TEXT NOT NULL, status TEXT NOT NULL DEFAULT '',
        perm_products INTEGER NOT NULL DEFAULT 0, perm_categories INTEGER NOT NULL DEFAULT 0,
        perm_transactions INTEGER NOT NULL DEFAULT 0, perm_users INTEGER NOT NULL DEFAULT 0,
        perm_settings INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings)
      VALUES (1, 'legacy_first', 'Old First User', '${pwHash}', 1, 1, 1, 1, 1);
      INSERT INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings)
      VALUES (2, 'legacy_second', 'Owner Ali Staff', '${pwHash}', 1, 1, 1, 1, 1);
    `);

    // Run migrations on legacy DB
    runMigrations(dbB);

    const user1B = dbB.prepare("SELECT id, username, is_owner FROM users WHERE id = 1").get();
    const user2B = dbB.prepare("SELECT id, username, is_owner FROM users WHERE id = 2").get();
    assert.equal(user1B.is_owner, 1, 'Oldest user (id=1) must be migrated to is_owner = 1');
    assert.equal(user2B.is_owner, 0, 'Staff user (id=2) must have is_owner = 0');
    const totalOwnersB = dbB.prepare("SELECT COUNT(*) AS count FROM users WHERE is_owner = 1").get().count;
    assert.equal(totalOwnersB, 1, 'Exactly one owner must be marked in migrated legacy database');
    dbB.close();

    // PART C: Restored legacy backup keeps that owner.
    const liveDir = path.join(testDir, 'live_store');
    const liveDbDir = path.join(liveDir, 'server', 'databases');
    fs.mkdirSync(liveDbDir, { recursive: true });
    fs.copyFileSync(dbPathB, path.join(liveDbDir, 'pharmacy.sqlite'));

    const backupDir = path.join(testDir, 'backup_out');
    const restoredDir = path.join(testDir, 'restored_store');

    const { execSync } = require('child_process');
    execSync(`node scripts/offline-backup.js backup "${backupDir}"`, {
      env: {
        ...process.env,
        PHARMASPOT_DATA_DIR: liveDir,
        PORT: '62489'
      },
      cwd: path.resolve(__dirname, '..')
    });

    execSync(`node scripts/offline-backup.js restore "${backupDir}" --confirm`, {
      env: {
        ...process.env,
        PHARMASPOT_DATA_DIR: restoredDir,
        PORT: '62489'
      },
      cwd: path.resolve(__dirname, '..')
    });

    const restoredDb = new DatabaseSync(path.join(restoredDir, 'server', 'databases', 'pharmacy.sqlite'));
    runMigrations(restoredDb);
    const restoredUser1 = restoredDb.prepare("SELECT id, username, is_owner FROM users WHERE id = 1").get();
    const restoredUser2 = restoredDb.prepare("SELECT id, username, is_owner FROM users WHERE id = 2").get();
    assert.equal(restoredUser1.is_owner, 1, 'Restored database must preserve owner is_owner = 1');
    assert.equal(restoredUser2.is_owner, 0, 'Restored database must preserve staff is_owner = 0');
    const totalOwnersRestored = restoredDb.prepare("SELECT COUNT(*) AS count FROM users WHERE is_owner = 1").get().count;
    assert.equal(totalOwnersRestored, 1, 'Restored database must have exactly one owner');
    restoredDb.close();

    console.log('No-trigger promotion, legacy migration owner marking, and restored backup tests passed.');
  } finally {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
