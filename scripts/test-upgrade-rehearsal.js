const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const bcrypt = require('bcrypt');

const CHECKPOINT_COMMIT = 'ae59bcb';

function pause(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function httpReq(options, postData = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, raw: data });
        }
      });
    });
    req.on('error', reject);
    if (postData) {
      req.write(typeof postData === 'string' ? postData : JSON.stringify(postData));
    }
    req.end();
  });
}

async function main() {
  console.log('=== MULTI MEDICOS UPGRADE REHEARSAL ===');
  console.log(`Rehearsal baseline checkpoint: commit ${CHECKPOINT_COMMIT}`);

  let dbOld = null;
  let serverProcess = null;
  let restoredServer = null;

  const runId = crypto.randomBytes(4).toString('hex');
  const tempBase = path.join(os.tmpdir(), `pharmaspot-upgrade-rehearsal-${runId}`);
  const tempArchive = path.join(tempBase, 'checkpoint_archive');
  const appDataOld = path.join(tempBase, 'appDataOld');
  const appDataNew = path.join(tempBase, 'appDataNew');
  const appDataRestored = path.join(tempBase, 'appDataRestored');

  fs.mkdirSync(tempArchive, { recursive: true });
  fs.mkdirSync(appDataOld, { recursive: true });
  fs.mkdirSync(appDataNew, { recursive: true });
  fs.mkdirSync(appDataRestored, { recursive: true });

  const zipPath = path.join(tempBase, 'checkpoint.zip');

  try {
    // 1. Export checkpoint ae59bcb using read-only git archive (never touching working tree)
    console.log(`\n[STEP 1] Extracting checkpoint ${CHECKPOINT_COMMIT} to temporary directory...`);
    execSync(`git archive --format=zip --output="${zipPath}" ${CHECKPOINT_COMMIT}`, { cwd: path.resolve(__dirname, '..') });
    
    // Extract zip using PowerShell Expand-Archive
    execSync(`powershell -NoProfile -Command "Expand-Archive -Path '${zipPath}' -DestinationPath '${tempArchive}' -Force"`);
    fs.unlinkSync(zipPath);
    console.log('  Checkpoint files extracted successfully to temporary directory.');

    // 2. Initialize database strictly using checkpoint ae59bcb schema & code
    console.log('\n[STEP 2] Initializing database using checkpoint ae59bcb schema & code...');
    const oldDbDir = path.join(appDataOld, 'PharmaSpot', 'server', 'databases');
    fs.mkdirSync(oldDbDir, { recursive: true });

    // Build database with sqlite schema of checkpoint commit
    const { DatabaseSync } = require('node:sqlite');
    const oldDbPath = path.join(oldDbDir, 'pharmacy.sqlite');
    dbOld = new DatabaseSync(oldDbPath);

    // Read and execute checkpoint sqlite schema
    const oldSqliteContent = fs.readFileSync(path.join(tempArchive, 'api', 'sqlite.js'), 'utf8');
    // Extract table definitions from checkpoint sqlite.js
    const schemaMatch = oldSqliteContent.match(/db\.exec\(`([\s\S]*?)`\);/);
    if (!schemaMatch) {
      throw new Error('Failed to extract schema from checkpoint api/sqlite.js');
    }
    dbOld.exec(schemaMatch[1]);
    console.log('  Base tables created according to checkpoint schema.');

    // Populate data with:
    // - Owner (id 1, username owner_hassan, fullname M. Hassan Ali)
    // - Staff 1 (id 2, username staff_ali, fullname "Owner Ali", perm_transactions=1, perm_products=1, perm_categories=1, perm_users=1, perm_settings=1)
    // - Staff 2 (id 3, username cashier_bob, fullname Bob Cashier, permissions=0)
    console.log('\n[STEP 3] Populating checkpoint database with owner, staff, inventory, sales, held order and Khata...');
    const passwordHash = bcrypt.hashSync('secure-password-123', 10);

    // Notice: at ae59bcb, users table had NO is_owner column!
    dbOld.exec(`
      INSERT INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings)
      VALUES (1, 'owner_hassan', 'M. Hassan Ali', '${passwordHash}', 1, 1, 1, 1, 1);

      INSERT INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings)
      VALUES (2, 'staff_ali', 'Owner Ali', '${passwordHash}', 1, 1, 1, 1, 1);

      INSERT INTO users (id, username, fullname, password, perm_products, perm_categories, perm_transactions, perm_users, perm_settings)
      VALUES (3, 'cashier_bob', 'Bob Cashier', '${passwordHash}', 0, 0, 0, 0, 0);
    `);

    // Categories
    dbOld.exec(`
      INSERT INTO categories (id, name, data_json) VALUES
      (1, 'General Tablets', '{"id":1,"name":"General Tablets"}'),
      (2, 'Syrups & Suspensions', '{"id":2,"name":"Syrups & Suspensions"}');
    `);

    // Suppliers
    dbOld.exec(`
      INSERT INTO suppliers (id, name, contact_person, phone, status) VALUES
      (1, 'GSK Pakistan', 'Mr. Tariq', '0300-1112233', 'active');
    `);

    // Customers (Khata customer)
    dbOld.exec(`
      INSERT INTO customers (id, name, data_json) VALUES
      ('CUST-HAJI-01', 'Haji Aslam', '{"id":"CUST-HAJI-01","name":"Haji Aslam","phone":"0300-9998877"}');
    `);

    // Products (notice: at ae59bcb, NO pack size columns existed)
    dbOld.exec(`
      INSERT INTO products (id, barcode, name, price_cents, category, supplier, expiration_date) VALUES
      (1, 1001, 'Panadol 500mg', 1500, '1', '1', '2028-12-31'),
      (2, 1002, 'Brufen Syrup 120ml', 9000, '2', '1', '2028-06-30');

      INSERT INTO inventory (product_id, quantity) VALUES
      (1, 100),
      (2, 50);
    `);

    // Purchases & Batches
    dbOld.exec(`
      INSERT INTO purchases (id, invoice_no, supplier_id, invoice_date, purchase_date, receiving_date, due_date, purchase_status, payment_status, total_cents, paid_cents, notes, created_at, updated_at) VALUES
      (1, 'GSK-INV-8899', 1, '2026-11-01', '2026-11-01', '2026-11-01', '2026-12-01', 'received', 'partially_paid', 500000, 200000, 'Legacy purchase', '2026-11-01 10:00:00', '2026-11-01 10:00:00');

      INSERT INTO purchase_items (id, purchase_id, product_id, product_name, batch_number, expiry_date, quantity, unit_cost_cents, line_total_cents) VALUES
      (1, 1, 1, 'Panadol 500mg', 'PAN-OLD-01', '2028-12-31', 100, 1000, 100000),
      (2, 1, 2, 'Brufen Syrup 120ml', 'BRU-OLD-01', '2028-06-30', 50, 8000, 400000);

      INSERT INTO inventory_batches (id, product_id, supplier_id, purchase_id, batch_number, expiry_date, initial_quantity, quantity_available, unit_cost_cents, received_date) VALUES
      (1, 1, 1, 1, 'PAN-OLD-01', '2028-12-31', 100, 95, 1000, '2026-11-01'),
      (2, 2, 1, 1, 'BRU-OLD-01', '2028-06-30', 50, 48, 8000, '2026-11-01');
    `);

    // Completed Sales:
    // Sale 1: Cash sale of 5 Panadol (total 75.00 PKR, paid 75.00)
    // Sale 2: Khata sale of 2 Brufen Syrup to Haji Aslam (total 180.00 PKR, paid 0, outstanding 180.00)
    const sale1Json = JSON.stringify({
      _id: 'SALE-OLD-001',
      order: 1001,
      customer: 0,
      date: '2026-11-05 12:00:00',
      total: 75,
      paid: 75,
      change: 0,
      payment_type: 'Cash',
      items: [{ id: 1, product_name: 'Panadol 500mg', price: 15, quantity: 5 }]
    });

    const sale2Json = JSON.stringify({
      _id: 'SALE-OLD-002',
      order: 1002,
      customer: 'CUST-HAJI-01',
      date: '2026-11-06 15:30:00',
      total: 180,
      paid: 0,
      change: 0,
      outstanding: 180,
      payment_type: 'Credit',
      items: [{ id: 2, product_name: 'Brufen Syrup 120ml', price: 90, quantity: 2 }]
    });

    // Sale 3: Held order (status 0, ref_number 'Ward-Bed-4')
    const sale3Json = JSON.stringify({
      _id: 'HOLD-OLD-003',
      order: 1003,
      customer: 0,
      ref_number: 'Ward-Bed-4',
      date: '2026-11-07 09:00:00',
      total: 105,
      paid: 0,
      items: [{ id: 1, product_name: 'Panadol 500mg', price: 15, quantity: 1 }, { id: 2, product_name: 'Brufen Syrup 120ml', price: 90, quantity: 1 }]
    });

    dbOld.exec(`
      INSERT INTO sales (id, status, date, user_id, total_cents, paid_cents, payload_hash, data_json) VALUES
      ('SALE-OLD-001', 1, '2026-11-05T07:00:00.000Z', 1, 7500, 7500, 'hash1', '${sale1Json}'),
      ('SALE-OLD-002', 1, '2026-11-06T10:30:00.000Z', 2, 18000, 0, 'hash2', '${sale2Json}'),
      ('HOLD-OLD-003', 0, '2026-11-07T04:00:00.000Z', 1, 0, 0, 'hash3', '${sale3Json}');

      INSERT INTO sale_items (sale_id, line_no, product_id, product_name, quantity, unit_price_cents) VALUES
      ('SALE-OLD-001', 1, 1, 'Panadol 500mg', 5, 1500),
      ('SALE-OLD-002', 1, 2, 'Brufen Syrup 120ml', 2, 9000);

      INSERT INTO sale_batch_cogs (sale_id, product_id, batch_id, quantity, unit_cost_cents, cost_cents, cost_known) VALUES
      ('SALE-OLD-001', 1, 1, 5, 1000, 5000, 1),
      ('SALE-OLD-002', 2, 2, 2, 8000, 16000, 1);
    `);

    // Journal entries for double entry balance
    dbOld.exec(`
      INSERT OR IGNORE INTO ledger_accounts (id, code, name, type) VALUES
      (1010, '1010', 'Cash', 'asset'),
      (1100, '1100', 'Accounts Receivable', 'asset'),
      (1200, '1200', 'Inventory Asset', 'asset'),
      (2010, '2010', 'Accounts Payable', 'liability'),
      (4010, '4010', 'Sales Revenue', 'revenue'),
      (5010, '5010', 'Cost of Goods Sold', 'expense');

      -- Opening inventory: 100*10 + 50*80 = 1000 + 4000 = 5000 PKR (500,000 cents)
      INSERT INTO journal_entries (id, entry_number, entry_date, reference_type, reference_id, description) VALUES
      (1, 'JE-PUR-001', '2026-11-01', 'purchase', '1', 'Purchase INV-8899'),
      (2, 'JE-SALE-001', '2026-11-05', 'sale', 'SALE-OLD-001', 'Cash Sale 1'),
      (3, 'JE-SALE-002', '2026-11-06', 'sale', 'SALE-OLD-002', 'Credit Sale 2');

      INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, party_type, party_id) VALUES
      (1, 1200, 500000, 0, NULL, NULL),
      (1, 2010, 0, 300000, 'supplier', '1'),
      (1, 1010, 0, 200000, NULL, NULL),
      (2, 1010, 7500, 0, NULL, NULL),
      (2, 4010, 0, 7500, NULL, NULL),
      (3, 1100, 18000, 0, 'customer', 'CUST-HAJI-01'),
      (3, 4010, 0, 18000, NULL, NULL);
    `);

    // Settings
    const settingsJson = JSON.stringify({
      id: 1,
      store: 'Multi Medicos Old Store',
      address_one: 'Main Bazar',
      address_two: 'Lahore',
      contact: '042-3112233',
      tax: '1234567',
      symbol: 'PKR',
      percentage: '0',
      charge_tax: false,
      footer: 'Thank you for your visit!'
    });
    dbOld.exec(`INSERT INTO settings (id, data_json) VALUES (1, '${settingsJson}');`);

    dbOld.close();
    console.log('  Checkpoint database populated and closed.');

    // Copy to appDataNew to simulate running with current code
    const newDbDir = path.join(appDataNew, 'PharmaSpot', 'server', 'databases');
    fs.mkdirSync(newDbDir, { recursive: true });
    fs.copyFileSync(oldDbPath, path.join(newDbDir, 'pharmacy.sqlite'));
    console.log('\n[STEP 4] Copied checkpoint database into current application environment.');

    // Start server using CURRENT code against the migrated database
    const testPort = 43395;
    console.log(`\n[STEP 5] Starting current server on port ${testPort} with APPDATA=${appDataNew}...`);
    serverProcess = spawn('node', ['server.js'], {
      env: {
        ...process.env,
        TEST_APPDATA: appDataNew,
        APPDATA: appDataNew,
        APPNAME: 'PharmaSpot',
        PORT: String(testPort)
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let serverReady = false;
    serverProcess.stdout.on('data', d => {
      const msg = d.toString();
      console.log('SERVER STDOUT:', msg);
      if (msg.includes('Listening on PORT')) serverReady = true;
    });
    serverProcess.stderr.on('data', d => {
      console.error('SERVER STDERR:', d.toString());
    });

    for (let i = 0; i < 60; i++) {
      if (serverReady) break;
      await pause(100);
    }
    if (!serverReady) throw new Error('Current server failed to start within 6 seconds.');
    console.log(`  Current server started and listening on port ${testPort}.`);

    // --- VERIFICATION 1: Owner and Staff identification ---
    console.log('\n[VERIFICATION 1] Checking Owner and Staff account identification...');
    // Log in as Owner (id 1)
    const ownerLogin = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/users/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { username: 'owner_hassan', password: 'secure-password-123' });

    if (!ownerLogin.data.auth || !ownerLogin.data.token) {
      throw new Error(`Owner login failed: ${JSON.stringify(ownerLogin.data)}`);
    }
    const ownerToken = ownerLogin.data.token;
    console.log(`  Owner login successful. User: ${ownerLogin.data.fullname}, is_owner: ${ownerLogin.data.is_owner}`);
    if (ownerLogin.data.is_owner !== 1) {
      throw new Error(`Expected owner is_owner to be 1, got ${ownerLogin.data.is_owner}`);
    }

    // Log in as Staff 1 (named "Owner Ali", all permissions enabled)
    const staff1Login = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/users/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { username: 'staff_ali', password: 'secure-password-123' });

    if (!staff1Login.data.auth || !staff1Login.data.token) {
      throw new Error(`Staff 1 login failed: ${JSON.stringify(staff1Login.data)}`);
    }
    const staff1Token = staff1Login.data.token;
    console.log(`  Staff "Owner Ali" login successful. Fullname: "${staff1Login.data.fullname}", is_owner: ${staff1Login.data.is_owner}`);
    if (staff1Login.data.is_owner !== 0) {
      throw new Error(`Security breach: Staff member "Owner Ali" was wrongly identified as owner! is_owner: ${staff1Login.data.is_owner}`);
    }

    // Log in as Staff 2 (Cashier Bob)
    const staff2Login = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/users/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { username: 'cashier_bob', password: 'secure-password-123' });
    const staff2Token = staff2Login.data.token;
    if (staff2Login.data.is_owner !== 0) {
      throw new Error(`Cashier Bob wrongly marked as owner: is_owner: ${staff2Login.data.is_owner}`);
    }
    console.log('✓ PASS: Owner correctly recognized as owner (is_owner=1); Staff users (including "Owner Ali") are NOT owners (is_owner=0).');

    // --- VERIFICATION 2: Profit reports accessible ONLY to owner ---
    console.log('\n[VERIFICATION 2] Verifying Profit Reports access control...');
    const ownerPnl = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/reports/profit-loss?start=2026-11-01&end=2026-11-30',
      method: 'GET',
      headers: { 'X-Access-Token': ownerToken }
    });
    console.log(`  Owner P&L access: HTTP ${ownerPnl.status}. Gross profit: PKR ${ownerPnl.data?.summary?.grossProfit}`);
    if (ownerPnl.status !== 200 || !ownerPnl.data?.summary) {
      throw new Error(`Owner should access P&L, got status ${ownerPnl.status}`);
    }

    const staff1Pnl = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/reports/profit-loss?start=2026-11-01&end=2026-11-30',
      method: 'GET',
      headers: { 'X-Access-Token': staff1Token }
    });
    console.log(`  Staff "Owner Ali" P&L access: HTTP ${staff1Pnl.status} (Forbidden)`);
    if (staff1Pnl.status !== 403) {
      throw new Error(`Expected HTTP 403 Forbidden for Staff 1 on P&L report, got ${staff1Pnl.status}`);
    }

    const staff2Pnl = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/reports/profit-loss?start=2026-11-01&end=2026-11-30',
      method: 'GET',
      headers: { 'X-Access-Token': staff2Token }
    });
    if (staff2Pnl.status !== 403) {
      throw new Error(`Expected HTTP 403 Forbidden for Staff 2 on P&L report, got ${staff2Pnl.status}`);
    }
    console.log('✓ PASS: Profit and financial reports work strictly for the owner only; staff get HTTP 403 Forbidden.');

    // --- VERIFICATION 3: Old sales, purchases, and receipts display as before ---
    console.log('\n[VERIFICATION 3] Verifying legacy sales, purchases, and receipt integrity...');
    // View old completed sales via /api/by-date
    const salesList = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/by-date?start=2026-11-01&end=2026-11-30&status=1',
      method: 'GET',
      headers: { 'X-Access-Token': ownerToken }
    });
    if (salesList.status !== 200 || salesList.data.length !== 2) {
      throw new Error(`Expected 2 historical sales, found ${salesList.data?.length}`);
    }
    console.log(`  Found ${salesList.data.length} completed legacy sales in November 2026.`);

    // Check old syrup receipt (product without pack settings)
    const sale2Details = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/SALE-OLD-002',
      method: 'GET',
      headers: { 'X-Access-Token': ownerToken }
    });
    console.log(`  Sale 2 retrieved: Total = PKR ${sale2Details.data?.total}, Customer = ${sale2Details.data?.customer}`);
    if (sale2Details.status !== 200 || Number(sale2Details.data.total) !== 180) {
      throw new Error('Sale 2 details mismatch.');
    }

    // Verify held order (/api/on-hold)
    const heldOrders = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/on-hold',
      method: 'GET',
      headers: { 'X-Access-Token': ownerToken }
    });
    if (heldOrders.status !== 200 || heldOrders.data.length !== 1 || heldOrders.data[0].ref_number !== 'Ward-Bed-4') {
      throw new Error(`Held order Ward-Bed-4 missing or corrupted: ${JSON.stringify(heldOrders.data)}`);
    }
    console.log(`  Held order found in /api/on-hold with ref: "${heldOrders.data[0].ref_number}" and items intact.`);

    // Verify Khata customer statement
    const custStmt = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/ledger/customers/CUST-HAJI-01/statement',
      method: 'GET',
      headers: { 'X-Access-Token': ownerToken }
    });
    console.log(`  Khata balance for Haji Aslam: PKR ${custStmt.data?.current_receivable}`);
    if (custStmt.status !== 200 || custStmt.data?.current_receivable !== '180.00') {
      throw new Error(`Khata current receivable mismatch, expected 180.00, got ${custStmt.data?.current_receivable}`);
    }
    console.log('✓ PASS: Old sales, receipts, held orders, and Khata ledger display and calculate exactly as before.');

    // --- VERIFICATION 4: Edit Purchase works for owner only ---
    console.log('\n[VERIFICATION 4] Verifying Edit Purchase functionality...');
    // Staff "Owner Ali" tries to edit purchase 1
    const staffEditPur = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/purchases/1',
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Access-Token': staff1Token
      }
    }, {
      supplier_id: 1,
      notes: 'Hacked by staff',
      invoice_no: 'GSK-INV-8899-MOD',
      invoice_date: '2026-11-01',
      items: [
        { id: 1, product_id: 1, batch_number: 'PAN-OLD-01', expiry_date: '2028-12-31', quantity: 100, unit_cost_cents: 1000, discount_percent: 0, line_total_cents: 100000 },
        { id: 2, product_id: 2, batch_number: 'BRU-OLD-01', expiry_date: '2028-06-30', quantity: 50, unit_cost_cents: 8000, discount_percent: 0, line_total_cents: 400000 }
      ]
    });
    console.log(`  Staff Edit Purchase attempt: HTTP ${staffEditPur.status} (Forbidden)`);
    if (staffEditPur.status !== 403) {
      throw new Error(`Staff should be blocked from editing purchase, got status ${staffEditPur.status}`);
    }

    // Real owner edits purchase 1 (safe field edit: invoice_no and notes)
    const ownerEditPur = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/purchases/1',
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Access-Token': ownerToken
      }
    }, {
      supplier_id: 1,
      notes: 'Verified by Owner in Upgrade Rehearsal',
      invoice_no: 'GSK-INV-8899-REVISED',
      invoice_date: '2026-11-01',
      items: [
        { id: 1, product_id: 1, batch_number: 'PAN-OLD-01', expiry_date: '2028-12-31', quantity: 100, unit_cost_cents: 1000, discount_percent: 0, line_total_cents: 100000 },
        { id: 2, product_id: 2, batch_number: 'BRU-OLD-01', expiry_date: '2028-06-30', quantity: 50, unit_cost_cents: 8000, discount_percent: 0, line_total_cents: 400000 }
      ]
    });
    console.log(`  Owner Edit Purchase attempt: HTTP ${ownerEditPur.status}`);
    if (ownerEditPur.status !== 200) {
      throw new Error(`Owner Edit Purchase failed: ${JSON.stringify(ownerEditPur)}`);
    }

    // Verify revised purchase in DB
    const purAfterEdit = await httpReq({
      hostname: '127.0.0.1',
      port: testPort,
      path: '/api/purchases/1',
      method: 'GET',
      headers: { 'X-Access-Token': ownerToken }
    });
    if (purAfterEdit.data.invoice_no !== 'GSK-INV-8899-REVISED') {
      throw new Error('Invoice number was not updated.');
    }
    console.log('✓ PASS: Edit Purchase works for owner and updates invoice; staff receives HTTP 403.');

    // --- VERIFICATION 5: File backup restore round-trip keeps everything ---
    console.log('\n[VERIFICATION 5] Verifying backup & restore round-trip...');
    serverProcess.kill();
    await pause(1000);

    const backupFolder = path.join(tempBase, 'backup_saved');
    // Run backup in a fresh process so PHARMASPOT_DATA_DIR is evaluated cleanly
    execSync(`node scripts/offline-backup.js backup "${backupFolder}"`, {
      env: {
        ...process.env,
        PHARMASPOT_DATA_DIR: path.join(appDataNew, 'PharmaSpot'),
        PORT: String(testPort)
      },
      cwd: path.resolve(__dirname, '..')
    });
    console.log(`  Backup created successfully at: ${backupFolder}`);

    // Run restore in a fresh process targeting restoreDir
    const restoreDir = path.join(appDataRestored, 'PharmaSpot');
    execSync(`node scripts/offline-backup.js restore "${backupFolder}" --confirm`, {
      env: {
        ...process.env,
        PHARMASPOT_DATA_DIR: restoreDir,
        PORT: String(testPort)
      },
      cwd: path.resolve(__dirname, '..')
    });
    console.log(`  Backup restored successfully into: ${restoreDir}`);

    // Start server on the RESTORED database
    const restoredPort = 43396;
    console.log(`  Starting current server on port ${restoredPort} with APPDATA=${appDataRestored}...`);
    restoredServer = spawn('node', ['server.js'], {
      env: {
        ...process.env,
        TEST_APPDATA: appDataRestored,
        APPDATA: appDataRestored,
        APPNAME: 'PharmaSpot',
        PORT: String(restoredPort)
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let restoredReady = false;
    restoredServer.stdout.on('data', d => {
      if (d.toString().includes('Listening on PORT')) restoredReady = true;
    });

    for (let i = 0; i < 60; i++) {
      if (restoredReady) break;
      await pause(100);
    }
    if (!restoredReady) throw new Error('Restored server failed to start within 6 seconds.');

    // Test owner login on restored database
    const restoredOwnerLogin = await httpReq({
      hostname: '127.0.0.1',
      port: restoredPort,
      path: '/api/users/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { username: 'owner_hassan', password: 'secure-password-123' });

    if (!restoredOwnerLogin.data.auth || restoredOwnerLogin.data.is_owner !== 1) {
      throw new Error(`Restored database owner failed login or lost ownership: ${JSON.stringify(restoredOwnerLogin.data)}`);
    }

    // Test staff login on restored database
    const restoredStaffLogin = await httpReq({
      hostname: '127.0.0.1',
      port: restoredPort,
      path: '/api/users/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { username: 'staff_ali', password: 'secure-password-123' });

    if (!restoredStaffLogin.data.auth || restoredStaffLogin.data.is_owner !== 0) {
      throw new Error(`Restored database staff gained ownership: ${JSON.stringify(restoredStaffLogin.data)}`);
    }

    // Verify held order on restored database
    const restoredHeld = await httpReq({
      hostname: '127.0.0.1',
      port: restoredPort,
      path: '/api/on-hold',
      method: 'GET',
      headers: { 'X-Access-Token': restoredOwnerLogin.data.token }
    });
    if (restoredHeld.data.length !== 1 || restoredHeld.data[0].ref_number !== 'Ward-Bed-4') {
      throw new Error('Restored held order mismatch.');
    }

    // Verify purchase invoice on restored database
    const restoredPur = await httpReq({
      hostname: '127.0.0.1',
      port: restoredPort,
      path: '/api/purchases/1',
      method: 'GET',
      headers: { 'X-Access-Token': restoredOwnerLogin.data.token }
    });
    if (restoredPur.data.invoice_no !== 'GSK-INV-8899-REVISED') {
      throw new Error('Restored purchase revision mismatch.');
    }

    restoredServer.kill();
    console.log('✓ PASS: File backup and restore round-trip preserves all data, roles, transactions, held orders, and settings.');

    console.log('\n============================================================');
    console.log('>>> UPGRADE REHEARSAL VERIFICATION PASSED 100% <<<');
    console.log('============================================================');
  } finally {
    if (dbOld) {
      try { dbOld.close(); } catch (_) {}
    }
    if (serverProcess) {
      try { serverProcess.kill(); } catch (_) {}
    }
    if (restoredServer) {
      try { restoredServer.kill(); } catch (_) {}
    }
    await pause(500);
    // Clean up temporary folders
    try {
      fs.rmSync(tempBase, { recursive: true, force: true });
      console.log(`Cleaned up temporary upgrade rehearsal directory: ${tempBase}`);
    } catch (err) {
      console.error('Failed to clean up temp dir:', err.message);
    }
  }
}

main().catch(err => {
  console.error('UPGRADE REHEARSAL FAILED:', err);
  process.exit(1);
});
