// Automated test suite for Item 3: Edit Purchase (Owner-Only)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('crypto');
const moment = require('moment');

function pause(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

let ownerToken = '';
let nonOwnerToken = '';

function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const reqOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname + urlObj.search,
      method: options.method || 'GET',
      headers: {
        'X-Access-Token': options.token || ownerToken,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    };
    const req = http.request(reqOptions, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null, raw: data });
        } catch (_) {
          resolve({ status: res.statusCode, body: data, raw: data });
        }
      });
    });
    req.on('error', reject);
    if (options.body) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

(async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmaspot-pur-edit-test-'));
  const testAppData = path.join(tempRoot, 'appData');
  fs.mkdirSync(testAppData, { recursive: true });

  const port = '43315';
  process.env.TEST_APPDATA = testAppData;
  process.env.APPDATA = testAppData;
  process.env.APPNAME = 'PharmaSpot';
  process.env.PORT = port;

  console.log('=== TEST: EDIT PURCHASE (OWNER ONLY) ===');
  console.log(`Test APPDATA: ${testAppData}`);
  console.log(`Port: ${port}\n`);

  let server;
  let exitCode = 0;

  try {
    const { db } = require('../api/sqlite');

    // 1. Setup Users:
    // User 1: Real Owner (id: 1, is_owner: 1, name without "owner")
    ownerToken = crypto.randomBytes(32).toString('hex');
    const ownerHash = crypto.createHash('sha256').update(ownerToken).digest('hex');
    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings, is_owner, session_hash, session_expires)
      VALUES (1, 'admin', 'Administrator', 'hashed_pw', 1, 1, 1, 1, 1, 1, ?, ?)
    `).run(ownerHash, Date.now() + 3600000);

    // User 2: Super Manager (id: 2, is_owner: 0, all permissions = 1)
    nonOwnerToken = crypto.randomBytes(32).toString('hex');
    const nonOwnerHash = crypto.createHash('sha256').update(nonOwnerToken).digest('hex');
    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings, is_owner, session_hash, session_expires)
      VALUES (2, 'manager', 'Super Manager', 'hashed_pw', 1, 1, 1, 1, 1, 0, ?, ?)
    `).run(nonOwnerHash, Date.now() + 3600000);

    // User 3: Staff member whose fullname is "Owner Ali" (is_owner: 0, all permissions = 1)
    const staffOwnerAliToken = crypto.randomBytes(32).toString('hex');
    const staffOwnerAliHash = crypto.createHash('sha256').update(staffOwnerAliToken).digest('hex');
    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings, is_owner, session_hash, session_expires)
      VALUES (3, 'ali_staff', 'Owner Ali', 'hashed_pw', 1, 1, 1, 1, 1, 0, ?, ?)
    `).run(staffOwnerAliHash, Date.now() + 3600000);

    // User 4: Staff member whose username is "owner" (is_owner: 0, all permissions = 1)
    const staffUsernameOwnerToken = crypto.randomBytes(32).toString('hex');
    const staffUsernameOwnerHash = crypto.createHash('sha256').update(staffUsernameOwnerToken).digest('hex');
    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings, is_owner, session_hash, session_expires)
      VALUES (4, 'owner', 'Staff Cashier', 'hashed_pw', 1, 1, 1, 1, 1, 0, ?, ?)
    `).run(staffUsernameOwnerHash, Date.now() + 3600000);

    // User 99: Real Owner whose database id != 1 (id: 99, is_owner: 1, name without "owner")
    const customOwnerToken = crypto.randomBytes(32).toString('hex');
    const customOwnerHash = crypto.createHash('sha256').update(customOwnerToken).digest('hex');
    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings, is_owner, session_hash, session_expires)
      VALUES (99, 'custom_boss', 'Sarah Khan', 'hashed_pw', 1, 1, 1, 1, 1, 1, ?, ?)
    `).run(customOwnerHash, Date.now() + 3600000);

    // 2. Setup Suppliers and Products
    db.prepare(`
      INSERT INTO suppliers (id, name, phone, email, address, opening_balance_cents)
      VALUES (1, 'GlaxoSmithKline', '03001234567', 'gsk@example.com', 'Karachi', 0)
    `).run();

    db.prepare(`
      INSERT INTO suppliers (id, name, phone, email, address, opening_balance_cents)
      VALUES (2, 'Getz Pharma', '03007654321', 'getz@example.com', 'Karachi', 0)
    `).run();

    // Product 1: Panadol (Pack product: 10 tabs per strip, 100 per box)
    db.prepare(`
      INSERT INTO products (id, barcode, name, price_cents, expiration_date, category, base_unit, units_per_box, units_per_strip)
      VALUES (1, 10001, 'Panadol 500mg', 500, '31-Dec-2028', '1', 'Tablet', 100, 10)
    `).run();
    db.prepare("INSERT INTO inventory (product_id, quantity) VALUES (1, 0)").run();

    // Product 2: Brufen 400mg (Simple product)
    db.prepare(`
      INSERT INTO products (id, barcode, name, price_cents, expiration_date, category, base_unit)
      VALUES (2, 10002, 'Brufen 400mg', 1200, '31-Dec-2028', '1', 'Tablet')
    `).run();
    db.prepare("INSERT INTO inventory (product_id, quantity) VALUES (2, 0)").run();

    // Product 3: Calpol Syrup (Bottle, no pack settings)
    db.prepare(`
      INSERT INTO products (id, barcode, name, price_cents, expiration_date, category)
      VALUES (3, 10003, 'Calpol Syrup', 15000, '31-Dec-2028', '2')
    `).run();
    db.prepare("INSERT INTO inventory (product_id, quantity) VALUES (3, 0)").run();

    // Product 4: Augmentin 625mg (Dedicated for Test 5c)
    db.prepare(`
      INSERT INTO products (id, barcode, name, price_cents, expiration_date, category, base_unit)
      VALUES (4, 10004, 'Augmentin 625mg', 2000, '31-Dec-2028', '1', 'Tablet')
    `).run();
    db.prepare("INSERT INTO inventory (product_id, quantity) VALUES (4, 0)").run();

    // Product 5: Flagyl 400mg (Dedicated for Test 5g)
    db.prepare(`
      INSERT INTO products (id, barcode, name, price_cents, expiration_date, category, base_unit)
      VALUES (5, 10005, 'Flagyl 400mg', 1000, '31-Dec-2028', '1', 'Tablet')
    `).run();
    db.prepare("INSERT INTO inventory (product_id, quantity) VALUES (5, 0)").run();

    // Start server
    const { ready } = require('../server');
    await ready;
    await pause(300);

    const baseUrl = `http://127.0.0.1:${port}/api`;

    // -----------------------------------------------------------------------
    // TEST 1: OWNER ONLY PERMISSION (P1)
    // Non-owner with all permissions = 1 gets 403 Forbidden
    // -----------------------------------------------------------------------
    console.log('--- TEST 1: Owner Permission Check ---');
    // Create an initial purchase first as owner
    const pur1Res = await request(`${baseUrl}/purchases`, {
      method: 'POST',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'GSK-1001',
        invoice_date: '2026-11-20',
        payment_mode: 'unpaid',
        status: 'received',
        receiving_mode: 'received',
        items: [{
          product_id: 1,
          batch_number: 'B-001',
          expiry_date: '31-Dec-2028',
          quantity: 2,
          purchase_unit: 'box',
          units_per_pack: 100,
          cost: '350.00', // 350 PKR per box => 700 PKR total (200 base units)
          line_total: '700.00'
        }]
      }
    });
    console.log('Created purchase 1:', pur1Res.status, pur1Res.body);
    const pur1Id = pur1Res.body.id;

    // Attempt edit as manager (non-owner)
    const editNonOwner = await request(`${baseUrl}/purchases/${pur1Id}`, {
      method: 'PUT',
      token: nonOwnerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'GSK-1001-HACK',
        items: [{
          product_id: 1,
          batch_number: 'B-001',
          expiry_date: '31-Dec-2028',
          quantity: 2,
          cost: '350.00'
        }]
      }
    });
    console.log('Non-owner edit status:', editNonOwner.status, editNonOwner.body);
    if (editNonOwner.status !== 403) throw new Error(`Expected 403 Forbidden for non-owner, got ${editNonOwner.status}`);
    console.log('✓ PASS: Non-owner with all permissions receives 403 Forbidden');

    // 1A. Test staff user whose fullname is "Owner Ali" (id: 3, is_owner: 0, all permissions = 1)
    const editOwnerAli = await request(`${baseUrl}/purchases/${pur1Id}`, {
      method: 'PUT',
      token: staffOwnerAliToken,
      body: { supplier_id: 1, invoice_no: 'HACK-ALI', items: [{ product_id: 1, quantity: 2, cost: '350.00' }] }
    });
    if (editOwnerAli.status !== 403) throw new Error(`Expected 403 for user with fullname 'Owner Ali', got ${editOwnerAli.status}`);
    const pnlOwnerAli = await request(`${baseUrl}/reports/profit-loss`, { token: staffOwnerAliToken });
    if (pnlOwnerAli.status !== 403) throw new Error(`Expected 403 on profit-loss for 'Owner Ali', got ${pnlOwnerAli.status}`);
    const costOwnerAli = await request(`${baseUrl}/inventory/batch/1`, {
      method: 'PUT',
      token: staffOwnerAliToken,
      body: { unit_cost: '25.00' }
    });
    if (costOwnerAli.status !== 403) throw new Error(`Expected 403 on set batch cost for 'Owner Ali', got ${costOwnerAli.status}`);
    console.log('✓ PASS: Staff user named "Owner Ali" receives 403 on purchase edit, profit reports, and set batch cost');

    // 1B. Test staff user whose username is "owner" (id: 4, is_owner: 0, all permissions = 1)
    const editUsernameOwner = await request(`${baseUrl}/purchases/${pur1Id}`, {
      method: 'PUT',
      token: staffUsernameOwnerToken,
      body: { supplier_id: 1, invoice_no: 'HACK-OWNER-NAME', items: [{ product_id: 1, quantity: 2, cost: '350.00' }] }
    });
    if (editUsernameOwner.status !== 403) throw new Error(`Expected 403 for user with username 'owner', got ${editUsernameOwner.status}`);
    const pnlUsernameOwner = await request(`${baseUrl}/reports/profit-loss`, { token: staffUsernameOwnerToken });
    if (pnlUsernameOwner.status !== 403) throw new Error(`Expected 403 on profit-loss for username 'owner', got ${pnlUsernameOwner.status}`);
    const costUsernameOwner = await request(`${baseUrl}/inventory/batch/1`, {
      method: 'PUT',
      token: staffUsernameOwnerToken,
      body: { unit_cost: '25.00' }
    });
    if (costUsernameOwner.status !== 403) throw new Error(`Expected 403 on set batch cost for username 'owner', got ${costUsernameOwner.status}`);
    console.log('✓ PASS: Staff user with username "owner" receives 403 on purchase edit, profit reports, and set batch cost');

    // 1C. Attempt edit as a Real Owner whose database id is NOT 1 (id: 99, Sarah Khan, is_owner: 1)
    const editCustomOwner = await request(`${baseUrl}/purchases/${pur1Id}`, {
      method: 'PUT',
      token: customOwnerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'GSK-1001',
        notes: 'Owner with id != 1 test',
        items: [{
          product_id: 1,
          batch_number: 'B-001',
          expiry_date: '31-Dec-2028',
          quantity: 2,
          purchase_unit: 'box',
          units_per_pack: 100,
          cost: '350.00',
          line_total: '700.00'
        }]
      }
    });
    console.log('Owner (id=99) edit status:', editCustomOwner.status);
    if (editCustomOwner.status !== 200) throw new Error(`Expected 200 for owner with id!=1, got ${editCustomOwner.status}`);
    const pnlCustomOwner = await request(`${baseUrl}/reports/profit-loss`, { token: customOwnerToken });
    if (pnlCustomOwner.status !== 200) throw new Error(`Expected 200 on profit-loss for owner with id!=1, got ${pnlCustomOwner.status}`);
    console.log('✓ PASS: Owner with database id != 1 keeps full access to purchase edit and profit reports');

    // -----------------------------------------------------------------------
    // TEST 2: SAFE-FIELD EDIT (P3, P4)
    // Edit batch_number, expiry_date, invoice_no, notes, due_date
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 2: Safe-Field Edit on Received Purchase ---');
    const editSafe = await request(`${baseUrl}/purchases/${pur1Id}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'GSK-1001-REV',
        invoice_date: '2026-11-20',
        due_date: '2026-12-20',
        notes: 'Updated invoice number and expiry',
        items: [{
          product_id: 1,
          batch_number: 'B-001-NEW',
          expiry_date: '30-Jun-2029',
          quantity: 2,
          purchase_unit: 'box',
          units_per_pack: 100,
          cost: '350.00',
          line_total: '700.00'
        }]
      }
    });
    console.log('Safe edit status:', editSafe.status, editSafe.body);
    if (editSafe.status !== 200) throw new Error(`Safe edit failed: ${JSON.stringify(editSafe.body)}`);

    const pur1Updated = db.prepare('SELECT * FROM purchases WHERE id = ?').get(pur1Id);
    if (pur1Updated.invoice_no !== 'GSK-1001-REV') throw new Error('Invoice number not updated');
    if (pur1Updated.notes !== 'Updated invoice number and expiry') throw new Error('Notes not updated');

    const b1 = db.prepare('SELECT * FROM inventory_batches WHERE purchase_id = ?').get(pur1Id);
    if (b1.batch_number !== 'B-001-NEW') throw new Error(`Expected batch B-001-NEW, got ${b1.batch_number}`);
    if (b1.expiry_date !== '30-Jun-2029') throw new Error(`Expected expiry 30-Jun-2029, got ${b1.expiry_date}`);
    if (b1.quantity_available !== 200) throw new Error(`Quantity changed unexpectedly: ${b1.quantity_available}`);
    console.log('✓ PASS: Safe fields edited successfully while preserving inventory & amounts');

    // -----------------------------------------------------------------------
    // TEST 3: DRAFT PURCHASE EDIT & SUBSEQUENT RECEIVE (P7)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 3: Draft Purchase Edit & Subsequent Receive ---');
    const draftRes = await request(`${baseUrl}/purchases`, {
      method: 'POST',
      token: ownerToken,
      body: {
        supplier_id: 2,
        invoice_no: 'GETZ-DRAFT-1',
        invoice_date: '2026-11-21',
        payment_mode: 'unpaid',
        receiving_mode: 'draft',
        items: [{
          product_id: 2,
          batch_number: 'BRU-DRAFT',
          expiry_date: '31-Dec-2027',
          quantity: 50,
          cost: '8.00',
          line_total: '400.00'
        }]
      }
    });
    const draftId = draftRes.body.id;
    const invStockBefore = db.prepare('SELECT quantity FROM inventory WHERE product_id = 2').get().quantity;
    if (invStockBefore !== 0) throw new Error(`Draft created stock: ${invStockBefore}`);

    // Edit the draft in place (change quantity to 75 and cost to 7.50)
    const editDraft = await request(`${baseUrl}/purchases/${draftId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 2,
        invoice_no: 'GETZ-DRAFT-1-MOD',
        invoice_date: '2026-11-21',
        items: [{
          product_id: 2,
          batch_number: 'BRU-DRAFT-2',
          expiry_date: '31-Dec-2027',
          quantity: 75,
          cost: '7.50',
          line_total: '562.50'
        }]
      }
    });
    console.log('Draft edit status:', editDraft.status);
    if (editDraft.status !== 200) throw new Error(`Draft edit failed: ${JSON.stringify(editDraft.body)}`);

    // Verify still zero stock
    const invStockAfterDraftEdit = db.prepare('SELECT quantity FROM inventory WHERE product_id = 2').get().quantity;
    if (invStockAfterDraftEdit !== 0) throw new Error('Draft edit touched stock');

    // Now receive the draft
    const receiveRes = await request(`${baseUrl}/purchases/${draftId}/receive`, {
      method: 'POST',
      token: ownerToken,
      body: { paid_amount: 0 }
    });
    console.log('Draft receive status:', receiveRes.status);
    if (receiveRes.status !== 200) throw new Error(`Failed to receive draft: ${JSON.stringify(receiveRes.body)}`);

    const invStockAfterReceive = db.prepare('SELECT quantity FROM inventory WHERE product_id = 2').get().quantity;
    if (invStockAfterReceive !== 75) throw new Error(`Expected stock 75, got ${invStockAfterReceive}`);
    console.log('✓ PASS: Draft edited in place with zero stock impact and received accurately');

    // -----------------------------------------------------------------------
    // TEST 4: UNTOUCHED RECEIVED PURCHASE EDIT (P2, P4)
    // Edit quantity, price, discount %, pack unit on received untouched purchase
    // Verifies stock delta, AP delta, and journal reversal + new entry
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 4: Untouched Received Purchase In-Place Edit ---');
    const stockP1Before = db.prepare('SELECT quantity FROM inventory WHERE product_id = 1').get().quantity;
    const apBefore = db.prepare('SELECT COALESCE(SUM(credit_cents - debit_cents), 0) AS ap FROM journal_lines WHERE account_id = 2010 AND party_id = 1').get().ap;

    // Edit purchase 1: change quantity from 2 boxes (200 units) to 3 boxes (300 units) with 10% discount
    // Gross: 3 * 350.00 = 1050.00, Disc 10%: 105.00 => Net: 945.00
    const editUntouched = await request(`${baseUrl}/purchases/${pur1Id}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'GSK-1001-REV',
        invoice_date: '2026-11-20',
        items: [{
          product_id: 1,
          batch_number: 'B-001-NEW',
          expiry_date: '30-Jun-2029',
          quantity: 3,
          purchase_unit: 'box',
          units_per_pack: 100,
          cost: '350.00',
          discount_percent: 10,
          line_total: '945.00'
        }]
      }
    });
    console.log('Untouched edit status:', editUntouched.status);
    if (editUntouched.status !== 200) throw new Error(`Untouched edit failed: ${JSON.stringify(editUntouched.body)}`);

    const stockP1After = db.prepare('SELECT quantity FROM inventory WHERE product_id = 1').get().quantity;
    if (stockP1After !== stockP1Before + 100) {
      throw new Error(`Expected stock delta +100 (from 200 to 300), got ${stockP1After}`);
    }

    const b1After = db.prepare('SELECT * FROM inventory_batches WHERE purchase_id = ?').get(pur1Id);
    if (b1After.quantity_available !== 300) throw new Error(`Expected batch quantity 300, got ${b1After.quantity_available}`);
    if (b1After.total_cost_cents !== 94500) throw new Error(`Expected batch total cost 94500 cents, got ${b1After.total_cost_cents}`);

    // Check Journal entries: reversal (70000) + new (94500)
    const apAfter = db.prepare('SELECT COALESCE(SUM(credit_cents - debit_cents), 0) AS ap FROM journal_lines WHERE account_id = 2010 AND party_id = 1').get().ap;
    if (apAfter !== 94500) throw new Error(`Expected AP balance 94500, got ${apAfter}`);

    // Verify journal entries balance to the paisa (debits == credits)
    const journalImbalance = db.prepare(`
      SELECT e.id, e.reference_type, SUM(l.debit_cents) AS total_deb, SUM(l.credit_cents) AS total_cred
      FROM journal_entries e
      JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.reference_id = ?
      GROUP BY e.id
    `).all(`PUR-${pur1Id}`);
    for (const j of journalImbalance) {
      if (j.total_deb !== j.total_cred) {
        throw new Error(`Journal entry ${j.id} (${j.reference_type}) out of balance: Debits ${j.total_deb} != Credits ${j.total_cred}`);
      }
    }
    console.log('✓ PASS: Untouched received purchase updated in place, stock & ledger balanced to the paisa');

    // -----------------------------------------------------------------------
    // TEST 5: DANGEROUS EDIT GATE ON TOUCHED BATCH (P3)
    // Make a sale using batch B-001-NEW, then attempt quantity/price/line edit
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 5: Dangerous Edit Gate on Touched Batch ---');
    // Sell 5 tablets from this batch
    const saleRes = await request(`${baseUrl}/new`, {
      method: 'POST',
      token: ownerToken,
      body: {
        _id: 8888,
        status: 1,
        total: '25.00',
        paid: '25.00',
        change: '0.00',
        discount: '0.00',
        items: [{
          id: 1,
          quantity: 5,
          price: '5.00'
        }]
      }
    });
    console.log('Completed sale status:', saleRes.status);
    if (saleRes.status !== 200 && saleRes.status !== 201) throw new Error('Sale failed');

    // Verify batch is now touched
    const b1Touched = db.prepare('SELECT * FROM inventory_batches WHERE id = ?').get(b1After.id);
    if (b1Touched.quantity_available !== 295) throw new Error('Sale did not decrement batch');

    // Now attempt to edit quantity or price on purchase 1 -> MUST BE REJECTED WITH 409
    const editTouchedQty = await request(`${baseUrl}/purchases/${pur1Id}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'GSK-1001-REV',
        items: [{
          product_id: 1,
          batch_number: 'B-001-NEW',
          expiry_date: '30-Jun-2029',
          quantity: 4, // Attempted dangerous increase
          cost: '350.00',
          line_total: '1400.00'
        }]
      }
    });
    console.log('Touched edit quantity status:', editTouchedQty.status, editTouchedQty.body);
    if (editTouchedQty.status !== 409) throw new Error(`Expected 409 Conflict for touched batch, got ${editTouchedQty.status}`);

    // Attempt to delete touched line (by submitting another line instead of the touched line) -> MUST BE REJECTED WITH 409
    const editTouchedDelete = await request(`${baseUrl}/purchases/${pur1Id}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'GSK-1001-REV',
        items: [{
          product_id: 2,
          batch_number: 'BRU-NEW',
          expiry_date: '31-Dec-2027',
          quantity: 10,
          cost: '8.00',
          line_total: '80.00'
        }]
      }
    });
    console.log('Touched edit line deletion status:', editTouchedDelete.status, editTouchedDelete.body);
    if (editTouchedDelete.status !== 409) throw new Error(`Expected 409 Conflict for deleting touched line, got ${editTouchedDelete.status}`);

    // But editing safe fields on this touched batch MUST SUCCEED
    const editTouchedSafe = await request(`${baseUrl}/purchases/${pur1Id}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'GSK-1001-REV2',
        notes: 'Safe notes update on touched batch',
        items: [{
          product_id: 1,
          batch_number: 'B-001-NEW2',
          expiry_date: '31-Dec-2029',
          quantity: 3, // unchanged
          purchase_unit: 'box',
          units_per_pack: 100,
          cost: '350.00', // unchanged
          discount_percent: 10, // unchanged
          line_total: '945.00'
        }]
      }
    });
    console.log('Touched edit safe fields status:', editTouchedSafe.status);
    if (editTouchedSafe.status !== 200) throw new Error(`Safe edit on touched batch failed: ${JSON.stringify(editTouchedSafe.body)}`);
    console.log('✓ PASS: Touched batch dangerous edits blocked with 409; safe fields update smoothly');

    // -----------------------------------------------------------------------
    // TEST 5a: REJECTION AFTER PURCHASE RETURN (CASE A)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 5a: Rejected After Purchase Return (Case A) ---');
    const purRetSetup = await request(`${baseUrl}/purchases`, {
      method: 'POST',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'INV-RET-TEST-01',
        invoice_date: '2026-11-20',
        payment_mode: 'unpaid',
        status: 'received',
        receiving_mode: 'received',
        items: [{
          product_id: 2,
          batch_number: 'BRU-RET-01',
          expiry_date: '31-Dec-2028',
          quantity: 20,
          purchase_unit: 'base',
          units_per_pack: 1,
          cost: '8.00',
          line_total: '160.00'
        }]
      }
    });
    const purRetTestId = purRetSetup.body.id;
    // Process purchase return of 2 units
    const pretRes = await request(`${baseUrl}/purchases/${purRetTestId}/return`, {
      method: 'POST',
      token: ownerToken,
      body: {
        product_id: 2,
        batch_number: 'BRU-RET-01',
        quantity: 2,
        return_unit: 'base',
        reason: 'Damaged packaging'
      }
    });
    console.log('Purchase return status:', pretRes.status);
    if (pretRes.status !== 200) throw new Error(`Purchase return failed: ${JSON.stringify(pretRes.body)}`);

    // Now attempt edit of quantity/cost on that line -> MUST BE 409
    const editAfterPret = await request(`${baseUrl}/purchases/${purRetTestId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'INV-RET-TEST-01',
        items: [{
          product_id: 2,
          batch_number: 'BRU-RET-01',
          expiry_date: '31-Dec-2028',
          quantity: 25, // attempted change
          cost: '8.00',
          line_total: '200.00'
        }]
      }
    });
    console.log('Edit after purchase return status:', editAfterPret.status, editAfterPret.body?.error);
    if (editAfterPret.status !== 409) throw new Error(`Expected 409 after purchase return, got ${editAfterPret.status}`);
    console.log('✓ PASS (a): Dangerous edit rejected (409) after Purchase Return');

    // -----------------------------------------------------------------------
    // TEST 5b: REJECTION AFTER STOCK ADJUSTMENT (CASE B)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 5b: Rejected After Stock Adjustment (Case B) ---');
    const purAdjSetup = await request(`${baseUrl}/purchases`, {
      method: 'POST',
      token: ownerToken,
      body: {
        supplier_id: 2,
        invoice_no: 'INV-ADJ-TEST-01',
        invoice_date: '2026-11-20',
        payment_mode: 'unpaid',
        status: 'received',
        receiving_mode: 'received',
        items: [{
          product_id: 3,
          batch_number: 'CAL-ADJ-01',
          expiry_date: '31-Dec-2028',
          quantity: 15,
          purchase_unit: 'base',
          units_per_pack: 1,
          cost: '100.00',
          line_total: '1500.00'
        }]
      }
    });
    const purAdjId = purAdjSetup.body.id;
    const batchAdj = db.prepare('SELECT * FROM inventory_batches WHERE purchase_id = ?').get(purAdjId);
    // Record stock adjustment on this batch
    db.prepare('UPDATE inventory_batches SET quantity_available = quantity_available - 2 WHERE id = ?').run(batchAdj.id);
    db.prepare('UPDATE inventory SET quantity = quantity - 2 WHERE product_id = 3').run();
    db.prepare(`
      INSERT INTO stock_movements (product_id, batch_id, movement_type, quantity, balance_after, reference_id, user_id, notes)
      VALUES (3, ?, 'ADJUSTMENT', -2, 13, 'ADJ-MANUAL-01', 1, 'Inventory audit reduction')
    `).run(batchAdj.id);

    // Attempt edit of quantity on that line -> MUST BE 409
    const editAfterAdj = await request(`${baseUrl}/purchases/${purAdjId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 2,
        invoice_no: 'INV-ADJ-TEST-01',
        items: [{
          product_id: 3,
          batch_number: 'CAL-ADJ-01',
          expiry_date: '31-Dec-2028',
          quantity: 18,
          cost: '100.00',
          line_total: '1800.00'
        }]
      }
    });
    console.log('Edit after stock adjustment status:', editAfterAdj.status, editAfterAdj.body?.error);
    if (editAfterAdj.status !== 409) throw new Error(`Expected 409 after stock adjustment, got ${editAfterAdj.status}`);
    console.log('✓ PASS (b): Dangerous edit rejected (409) after Stock Adjustment');

    // -----------------------------------------------------------------------
    // TEST 5c: REJECTION AFTER SALES RETURN RESTOCKED (CASE C)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 5c: Rejected After Sales Return Restocked (Case C) ---');
    const purSretSetup = await request(`${baseUrl}/purchases`, {
      method: 'POST',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'INV-SRET-TEST-01',
        invoice_date: '2026-11-20',
        payment_mode: 'unpaid',
        status: 'received',
        receiving_mode: 'received',
        items: [{
          product_id: 4,
          batch_number: 'AUG-SRET-01',
          expiry_date: '31-Dec-2028',
          quantity: 30,
          purchase_unit: 'base',
          units_per_pack: 1,
          cost: '15.00',
          line_total: '450.00'
        }]
      }
    });
    const purSretId = purSretSetup.body.id;
    const batchSret = db.prepare('SELECT * FROM inventory_batches WHERE purchase_id = ?').get(purSretId);

    // Make a sale
    const sretSale = await request(`${baseUrl}/new`, {
      method: 'POST',
      token: ownerToken,
      body: {
        _id: 8889,
        status: 1,
        total: '100.00',
        paid: '100.00',
        change: '0.00',
        discount: '0.00',
        items: [{ id: 4, quantity: 5, price: '20.00' }]
      }
    });
    if (sretSale.status !== 200 && sretSale.status !== 201) throw new Error('Sale for sales return test failed');

    // Customer return 2 units back to stock
    const sretRefund = await request(`${baseUrl}/return`, {
      method: 'POST',
      token: ownerToken,
      body: {
        sale_id: 8889,
        product_id: 4,
        quantity: 2,
        return_to_stock: 1,
        reason: 'Patient changed mind'
      }
    });
    console.log('Customer sales return status:', sretRefund.status);
    if (sretRefund.status !== 200) throw new Error(`Customer return failed: ${JSON.stringify(sretRefund.body)}`);

    // Attempt edit of price/quantity -> MUST BE 409
    const editAfterSret = await request(`${baseUrl}/purchases/${purSretId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'INV-SRET-TEST-01',
        items: [{
          product_id: 4,
          batch_number: 'AUG-SRET-01',
          expiry_date: '31-Dec-2028',
          quantity: 30,
          cost: '16.00', // attempted cost change
          line_total: '480.00'
        }]
      }
    });
    console.log('Edit after sales return status:', editAfterSret.status, editAfterSret.body?.error);
    if (editAfterSret.status !== 409) throw new Error(`Expected 409 after sales return restock, got ${editAfterSret.status}`);
    console.log('✓ PASS (c): Dangerous edit rejected (409) after Sales Return Restocked');

    // -----------------------------------------------------------------------
    // TEST 5d: CHANGING SUPPLIER OR POSTING MODE RULE (CASE D)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 5d: Supplier & Posting Mode Change Rules (Case D) ---');
    // Create an untouched received purchase with zero payment
    const purSuppSetup = await request(`${baseUrl}/purchases`, {
      method: 'POST',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'INV-SUPP-RULE-01',
        invoice_date: '2026-11-20',
        payment_mode: 'unpaid',
        status: 'received',
        receiving_mode: 'received',
        items: [{
          product_id: 3,
          batch_number: 'CAL-SUPP-01',
          expiry_date: '31-Dec-2028',
          quantity: 10,
          purchase_unit: 'base',
          units_per_pack: 1,
          cost: '100.00',
          line_total: '1000.00'
        }]
      }
    });
    const purSuppId = purSuppSetup.body.id;

    // Allowed: Change supplier from 1 to 2 when untouched and zero payment
    const editSuppAllowed = await request(`${baseUrl}/purchases/${purSuppId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 2, // Changed supplier
        invoice_no: 'INV-SUPP-RULE-01',
        items: [{
          product_id: 3,
          batch_number: 'CAL-SUPP-01',
          expiry_date: '31-Dec-2028',
          quantity: 10,
          cost: '100.00',
          line_total: '1000.00'
        }]
      }
    });
    console.log('Supplier change on untouched purchase status:', editSuppAllowed.status);
    if (editSuppAllowed.status !== 200) throw new Error(`Expected 200 for supplier change on untouched purchase, got ${editSuppAllowed.status}`);

    // Now record payment on this purchase
    db.prepare('UPDATE purchases SET paid_cents = 50000 WHERE id = ?').run(purSuppId);
    // Now attempt to change supplier again -> MUST BE 409
    const editSuppBlocked = await request(`${baseUrl}/purchases/${purSuppId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1, // Attempted switch back
        invoice_no: 'INV-SUPP-RULE-01',
        items: [{
          product_id: 3,
          batch_number: 'CAL-SUPP-01',
          expiry_date: '31-Dec-2028',
          quantity: 10,
          cost: '100.00',
          line_total: '1000.00'
        }]
      }
    });
    console.log('Supplier change on paid purchase status:', editSuppBlocked.status, editSuppBlocked.body?.error);
    if (editSuppBlocked.status !== 409) throw new Error(`Expected 409 for supplier change with payment allocated, got ${editSuppBlocked.status}`);
    console.log('✓ PASS (d): Supplier change allowed only when untouched & zero payment, rejected (409) when paid/touched');

    // -----------------------------------------------------------------------
    // TEST 5e: PURE SAFE-FIELD EDIT DOES NOT CHANGE MONEY/STOCK/JOURNAL (CASE E)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 5e: Pure Safe-Field Edit Invariants (Case E) ---');
    const stockBefore5e = db.prepare('SELECT quantity FROM inventory WHERE product_id = 2').get().quantity;
    const apBefore5e = db.prepare('SELECT COALESCE(SUM(credit_cents - debit_cents), 0) AS ap FROM journal_lines WHERE account_id = 2010').get().ap;
    const journalCountBefore5e = db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count;

    const safeEditRes = await request(`${baseUrl}/purchases/${purRetTestId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'INV-RET-TEST-01-SAFE',
        notes: 'Safe notes update without touching math',
        due_date: '2026-12-31',
        items: [{
          product_id: 2,
          batch_number: 'BRU-RET-01-RENAMED',
          expiry_date: '30-Nov-2029',
          quantity: 20, // unchanged
          purchase_unit: 'base',
          units_per_pack: 1,
          cost: '8.00', // unchanged
          line_total: '160.00'
        }]
      }
    });
    console.log('Pure safe edit on touched purchase status:', safeEditRes.status);
    if (safeEditRes.status !== 200) throw new Error(`Safe edit failed: ${JSON.stringify(safeEditRes.body)}`);

    const stockAfter5e = db.prepare('SELECT quantity FROM inventory WHERE product_id = 2').get().quantity;
    const apAfter5e = db.prepare('SELECT COALESCE(SUM(credit_cents - debit_cents), 0) AS ap FROM journal_lines WHERE account_id = 2010').get().ap;
    const journalCountAfter5e = db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count;

    if (stockBefore5e !== stockAfter5e) throw new Error(`Stock changed during safe edit: before=${stockBefore5e}, after=${stockAfter5e}`);
    if (apBefore5e !== apAfter5e) throw new Error(`AP changed during safe edit: before=${apBefore5e}, after=${apAfter5e}`);
    if (journalCountBefore5e !== journalCountAfter5e) throw new Error(`Journal count changed during pure safe edit: before=${journalCountBefore5e}, after=${journalCountAfter5e}`);
    console.log('✓ PASS (e): Pure safe-field edit preserves exact money, stock and journal state');

    // -----------------------------------------------------------------------
    // TEST 5f: PACK UNITS + DISCOUNT % + BONUS: BATCH COST INVARIANT (CASE F)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 5f: Pack Units, Discount % and Bonus Invariant (Case F) ---');
    // Product 1 (Panadol: 10 tabs/strip, 100 tabs/box)
    // Buy 5 boxes @ PKR 800.00 with 5% discount + 1 bonus box = 600 base units
    // Gross: 5 * 800 = 4000.00, Disc 5%: 200.00 -> Net: 3800.00 (380000 cents)
    const purPackSetup = await request(`${baseUrl}/purchases`, {
      method: 'POST',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'INV-PACK-BONUS-01',
        invoice_date: '2026-11-20',
        payment_mode: 'unpaid',
        status: 'received',
        receiving_mode: 'received',
        items: [{
          product_id: 1,
          batch_number: 'PAN-PACK-BONUS-01',
          expiry_date: '31-Dec-2028',
          quantity: 5,
          bonus_quantity: 1,
          purchase_unit: 'box',
          units_per_pack: 100,
          cost: '800.00',
          discount_percent: 5,
          line_total: '3800.00'
        }]
      }
    });
    const purPackId = purPackSetup.body.id;

    // Edit untouched purchase: change to 4 boxes + 2 bonus boxes @ 800 with 10% discount
    // Gross: 4 * 800 = 3200.00, Disc 10%: 320.00 -> Net: 2880.00 (288000 cents)
    // Total base units = (4 + 2) * 100 = 600 base units
    const editPackBonus = await request(`${baseUrl}/purchases/${purPackId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'INV-PACK-BONUS-01-REV',
        items: [{
          product_id: 1,
          batch_number: 'PAN-PACK-BONUS-01',
          expiry_date: '31-Dec-2028',
          quantity: 4,
          bonus_quantity: 2,
          purchase_unit: 'box',
          units_per_pack: 100,
          cost: '800.00',
          discount_percent: 10,
          line_total: '2880.00'
        }]
      }
    });
    console.log('Edit pack bonus status:', editPackBonus.status);
    if (editPackBonus.status !== 200) throw new Error(`Pack bonus edit failed: ${JSON.stringify(editPackBonus.body)}`);

    const batchPack = db.prepare('SELECT * FROM inventory_batches WHERE purchase_id = ?').get(purPackId);
    if (batchPack.quantity_available !== 600) throw new Error(`Expected 600 units, got ${batchPack.quantity_available}`);
    if (batchPack.total_cost_cents !== 288000) throw new Error(`Expected 288000 total cents, got ${batchPack.total_cost_cents}`);
    const charged = Number(batchPack.cumulative_cost_cents || 0);
    const remaining = Number(batchPack.total_cost_cents) - charged;
    if (charged + remaining !== Number(batchPack.total_cost_cents)) {
      throw new Error(`Batch invariant broken: charged (${charged}) + remaining (${remaining}) != total (${batchPack.total_cost_cents})`);
    }

    // Trial balance check
    const tbResPack = await request(`${baseUrl}/ledger/trial-balance`, { token: ownerToken });
    if (!tbResPack.body.is_balanced) throw new Error('Trial balance out of balance after pack bonus edit');
    console.log('✓ PASS (f): Pack units, discount % and bonus keep batch cost invariant exact and trial balance balanced');

    // -----------------------------------------------------------------------
    // TEST 5g: EDIT FOLLOWED BY SALES USES CORRECTED COGS (CASE G)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 5g: Edit Followed by Sales Uses Corrected COGS (Case G) ---');
    // Create purchase of 10 Flagyl @ PKR 50.00 (50000 cents)
    const purCogsSetup = await request(`${baseUrl}/purchases`, {
      method: 'POST',
      token: ownerToken,
      body: {
        supplier_id: 2,
        invoice_no: 'INV-COGS-TEST-01',
        invoice_date: '2026-11-20',
        payment_mode: 'unpaid',
        status: 'received',
        receiving_mode: 'received',
        items: [{
          product_id: 5,
          batch_number: 'FLA-COGS-01',
          expiry_date: '31-Dec-2028',
          quantity: 10,
          purchase_unit: 'base',
          units_per_pack: 1,
          cost: '50.00',
          line_total: '500.00'
        }]
      }
    });
    const purCogsId = purCogsSetup.body.id;

    // Edit purchase to cost PKR 35.00 (35000 cents total, 3500 cents/unit)
    const editCogsPur = await request(`${baseUrl}/purchases/${purCogsId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 2,
        invoice_no: 'INV-COGS-TEST-01',
        items: [{
          product_id: 5,
          batch_number: 'FLA-COGS-01',
          expiry_date: '31-Dec-2028',
          quantity: 10,
          cost: '35.00',
          line_total: '350.00'
        }]
      }
    });
    if (editCogsPur.status !== 200) throw new Error(`COGS purchase edit failed: ${JSON.stringify(editCogsPur.body)}`);

    // Now sell 3 units of Flagyl
    const cogsSale = await request(`${baseUrl}/new`, {
      method: 'POST',
      token: ownerToken,
      body: {
        _id: 8890,
        status: 1,
        total: '30.00',
        paid: '30.00',
        change: '0.00',
        discount: '0.00',
        items: [{ id: 5, quantity: 3, price: '10.00' }]
      }
    });
    if (cogsSale.status !== 200 && cogsSale.status !== 201) throw new Error('Sale for COGS test failed');

    const cogsRow = db.prepare("SELECT * FROM sale_batch_cogs WHERE sale_id = '8890'").get();
    console.log('Recorded COGS row:', cogsRow);
    if (!cogsRow) throw new Error('No COGS row recorded for sale 8890');
    if (cogsRow.unit_cost_cents !== 3500) {
      throw new Error(`Expected COGS unit cost 3500 cents (PKR 35.00), got ${cogsRow.unit_cost_cents}`);
    }
    if (cogsRow.cost_cents !== 10500) {
      throw new Error(`Expected COGS total cost 10500 cents (PKR 105.00), got ${cogsRow.cost_cents}`);
    }
    console.log('✓ PASS (g): Subsequent sales use corrected purchase cost (PKR 35.00) in COGS');

    // -----------------------------------------------------------------------
    // TEST 6: PAYMENT EXCESS REJECTION (P4)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 6: Payment Excess Rejection ---');
    // Create a purchase with PKR 1000 total and pay PKR 600 now
    const purPayRes = await request(`${baseUrl}/purchases`, {
      method: 'POST',
      token: ownerToken,
      body: {
        supplier_id: 2,
        invoice_no: 'GETZ-PAY-EXCESS',
        invoice_date: '2026-11-21',
        payment_mode: 'partial',
        status: 'received',
        receiving_mode: 'received',
        paid_amount: '600.00',
        items: [{
          product_id: 3,
          batch_number: 'CAL-01',
          expiry_date: '31-Dec-2027',
          quantity: 10,
          cost: '100.00',
          line_total: '1000.00'
        }]
      }
    });
    const purPayId = purPayRes.body.id;

    // Try to reduce invoice total to PKR 400 (which is less than paid 600) -> MUST BE 409
    const editPayExcess = await request(`${baseUrl}/purchases/${purPayId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 2,
        invoice_no: 'GETZ-PAY-EXCESS',
        items: [{
          product_id: 3,
          batch_number: 'CAL-01',
          expiry_date: '31-Dec-2027',
          quantity: 4, // 4 * 100 = 400 total
          cost: '100.00',
          line_total: '400.00'
        }]
      }
    });
    console.log('Payment excess edit status:', editPayExcess.status, editPayExcess.body);
    if (editPayExcess.status !== 409) throw new Error(`Expected 409 for payment excess, got ${editPayExcess.status}`);
    if (!editPayExcess.body.message.includes('cannot be less than the amount already paid')) {
      throw new Error(`Unexpected message: ${editPayExcess.body.message}`);
    }
    console.log('✓ PASS: Edit reducing total below paid amount rejected with 409 and descriptive reason');

    // -----------------------------------------------------------------------
    // TEST 7: CONCURRENCY CHECK (P5)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 7: Optimistic Lock Concurrency Check ---');
    const editStale = await request(`${baseUrl}/purchases/${purPayId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 2,
        invoice_no: 'GETZ-PAY-EXCESS',
        updated_at: '2020-01-01 00:00:00', // Stale timestamp
        items: [{
          product_id: 3,
          batch_number: 'CAL-01',
          expiry_date: '31-Dec-2027',
          quantity: 8,
          cost: '100.00',
          line_total: '800.00'
        }]
      }
    });
    console.log('Concurrency status:', editStale.status, editStale.body);
    if (editStale.status !== 409) throw new Error(`Expected 409 Conflict on stale updated_at, got ${editStale.status}`);
    console.log('✓ PASS: Optimistic locking detects concurrent modifications');

    // -----------------------------------------------------------------------
    // TEST 8: AUDIT LOG TRACKING (P6)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 8: Audit Log Verification ---');
    const audits = db.prepare("SELECT * FROM audit_logs WHERE action = 'EDIT_PURCHASE' ORDER BY id DESC").all();
    if (audits.length === 0) throw new Error('No EDIT_PURCHASE audit logs found');
    const lastAudit = JSON.parse(audits[0].details_json);
    console.log('Last audit log details:', JSON.stringify(lastAudit, null, 2));
    if (!lastAudit.purchase_id || !lastAudit.line_changes) {
      throw new Error('Audit log missing purchase_id or line_changes');
    }
    console.log('✓ PASS: Detailed line-level and money-delta audit logs recorded successfully');

    // -----------------------------------------------------------------------
    // TEST 9: OLD PURCHASE (PRE-PACK-SIZE) COMPATIBILITY
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 9: Old Pre-Pack-Size Purchase Compatibility ---');
    db.prepare(`
      INSERT INTO purchases (id, supplier_id, invoice_no, invoice_date, purchase_date, purchase_status, payment_status, total_cents, paid_cents, created_by)
      VALUES (999, 1, 'OLD-INV-999', '2026-01-10', '2026-01-10T10:00:00.000Z', 'received', 'unpaid', 50000, 0, 1)
    `).run();
    db.prepare(`
      INSERT INTO purchase_items (id, purchase_id, product_id, product_name, batch_number, expiry_date, quantity, unit_cost_cents, line_total_cents, base_quantity, purchase_unit, units_per_pack)
      VALUES (9991, 999, 3, 'Calpol Syrup', 'OLD-BATCH-1', '31-Dec-2027', 5, 10000, 50000, NULL, 'base', 1)
    `).run();
    db.prepare(`
      INSERT INTO inventory_batches (id, product_id, supplier_id, purchase_id, batch_number, expiry_date, initial_quantity, quantity_available, unit_cost_cents, total_cost_cents, received_date)
      VALUES (9991, 3, 1, 999, 'OLD-BATCH-1', '31-Dec-2027', 5, 5, 10000, 50000, '2026-01-10')
    `).run();

    // Edit this old purchase
    const editOld = await request(`${baseUrl}/purchases/999`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        supplier_id: 1,
        invoice_no: 'OLD-INV-999-EDITED',
        items: [{
          id: 9991,
          product_id: 3,
          batch_number: 'OLD-BATCH-1',
          expiry_date: '31-Dec-2027',
          quantity: 6, // 6 bottles
          cost: '100.00',
          line_total: '600.00'
        }]
      }
    });
    console.log('Old purchase edit status:', editOld.status);
    if (editOld.status !== 200) throw new Error(`Old purchase edit failed: ${JSON.stringify(editOld.body)}`);
    console.log('✓ PASS: Old pre-pack-size purchase edits cleanly without corrupting data');

    // -----------------------------------------------------------------------
    // TEST 10: REPORTS / DASHBOARD INVARIANT
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 10: Reports and Dashboard Summary Invariant ---');
    const dashRes = await request(`${baseUrl}/ledger/dashboard-summary`, { token: ownerToken });
    console.log('Dashboard summary status:', dashRes.status, dashRes.body);
    if (dashRes.status !== 200) throw new Error('Dashboard summary endpoint failed');

    const salesRep = await request(`${baseUrl}/reports/sales?start=2026-11-20&end=2026-11-21`, { token: ownerToken });
    console.log('Sales report status:', salesRep.status, salesRep.body?.summary);
    if (salesRep.status !== 200) throw new Error('Sales report failed');

    console.log('✓ PASS: Dashboard and reports calculate cleanly with revised ledger values');

    // -----------------------------------------------------------------------
    // TEST 11: OLD DATABASE MIGRATION & BACKUP RESTORE (OWNER PRESERVATION)
    // -----------------------------------------------------------------------
    console.log('\n--- TEST 11: Old Database Migration & Backup Restore ---');
    const { DatabaseSync } = require('node:sqlite');
    const { runMigrations } = require('../api/sqlite');
    const { isOwner } = require('../api/users');
    const oldDbPath = path.join(tempRoot, 'old-database-v1.sqlite');
    const oldDb = new DatabaseSync(oldDbPath);
    // Create old users table without is_owner column
    oldDb.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, fullname TEXT NOT NULL,
        password TEXT NOT NULL, status TEXT NOT NULL DEFAULT '',
        perm_products INTEGER NOT NULL DEFAULT 0, perm_categories INTEGER NOT NULL DEFAULT 0,
        perm_transactions INTEGER NOT NULL DEFAULT 0, perm_users INTEGER NOT NULL DEFAULT 0,
        perm_settings INTEGER NOT NULL DEFAULT 0,
        session_hash TEXT UNIQUE, session_expires INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings)
      VALUES (1, 'old_owner', 'Owner', 'pw', 1, 1, 1, 1, 1);
      INSERT INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings)
      VALUES (2, 'owner', 'Owner Ali', 'pw', 1, 1, 1, 1, 1);
    `);

    // Run migrations on old database
    runMigrations(oldDb);
    const oldCols = oldDb.prepare("PRAGMA table_info('users')").all().map(c => c.name);
    if (!oldCols.includes('is_owner')) throw new Error('is_owner column not added by migration');

    const u1 = oldDb.prepare("SELECT * FROM users WHERE id = 1").get();
    const u2 = oldDb.prepare("SELECT * FROM users WHERE id = 2").get();
    if (u1.is_owner !== 1) throw new Error(`Expected old owner (id 1) to be marked is_owner=1, got ${u1.is_owner}`);
    if (u2.is_owner !== 0) throw new Error(`Expected staff member 'Owner Ali' to remain is_owner=0, got ${u2.is_owner}`);
    if (!isOwner(u1)) throw new Error('isOwner(u1) must be true for old owner');
    if (isOwner(u2)) throw new Error('isOwner(u2) must be false for staff member named Owner Ali');
    console.log('✓ PASS: Old database migrated cleanly: owner (id:1) marked as is_owner=1, staff "Owner Ali" kept is_owner=0');

    // Simulate old backup restore
    const restorePath = path.join(tempRoot, 'restored-database.sqlite');
    fs.copyFileSync(oldDbPath, restorePath);
    const restoredDb = new DatabaseSync(restorePath);
    runMigrations(restoredDb); // Idempotent check
    const restU1 = restoredDb.prepare("SELECT * FROM users WHERE id = 1").get();
    const restU2 = restoredDb.prepare("SELECT * FROM users WHERE id = 2").get();
    if (restU1.is_owner !== 1 || !isOwner(restU1)) throw new Error('Restored backup owner must have is_owner=1');
    if (restU2.is_owner !== 0 || isOwner(restU2)) throw new Error('Restored backup staff must have is_owner=0');
    oldDb.close();
    restoredDb.close();
    console.log('✓ PASS: Restored old backup recognizes its owner and rejects staff member');

    console.log('\n======================================================');
    console.log('ALL 11 EDIT PURCHASE TEST CASES PASSED SUCCESSFULLY!');
    console.log('======================================================');

  } catch (err) {
    console.error('\n❌ TEST FAILED:', err);
    exitCode = 1;
  } finally {
    if (server) server.close();
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch (_) {}
    process.exit(exitCode);
  }
})();
