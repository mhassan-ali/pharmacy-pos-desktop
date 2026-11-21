// Test suite for Item 2: Reports "Today's Sales" and Asia/Karachi day boundaries
// Runs under Asia/Karachi, UTC, and America/Los_Angeles
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const moment = require('moment');

function pause(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

let globalToken = '';

function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const reqOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname + urlObj.search,
      method: options.method || 'GET',
      headers: {
        'X-Access-Token': globalToken,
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

// Master coordinator: spawns child processes for Asia/Karachi, UTC, and America/Los_Angeles
if (!process.argv.includes('--worker')) {
  console.log('=== TEST: TODAY REPORTS ACROSS ASIA/KARACHI, UTC, AND AMERICA/LOS_ANGELES (ITEM 2) ===');
  const timezones = ['Asia/Karachi', 'UTC', 'America/Los_Angeles'];
  let allPassed = true;

  for (const tz of timezones) {
    console.log(`\n======================================================`);
    console.log(`>>> EXECUTING TEST SUITE WITH PROCESS TZ = ${tz} <<<`);
    console.log(`======================================================`);
    try {
      execFileSync(process.execPath, [__filename, '--worker', `--tz=${tz}`], {
        env: { ...process.env, TZ: tz },
        stdio: 'inherit'
      });
      console.log(`✓ All Today reports & boundaries verified for TZ = ${tz}`);
    } catch (err) {
      console.error(`❌ Test failed under TZ = ${tz}:`, err.message);
      allPassed = false;
      break;
    }
  }

  if (allPassed) {
    console.log('\n======================================================');
    console.log('>>> ITEM 2 TODAY REPORTS: ALL 3 TIMEZONES PASSED 100%! <<<');
    console.log('======================================================');
    process.exit(0);
  } else {
    process.exit(1);
  }
}

// --- WORKER EXECUTION ---
(async () => {
  const tzArg = process.argv.find(a => a.startsWith('--tz=')) || '--tz=Asia/Karachi';
  const currentTz = tzArg.split('=')[1];
  console.log(`[Worker] Running with TZ=${currentTz}, System Intl TZ=${Intl.DateTimeFormat().resolvedOptions().timeZone}`);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `pharmaspot-today-${currentTz.replace(/[\/\\]/g, '_')}-`));
  const testAppData = path.join(tempRoot, 'appData');
  fs.mkdirSync(testAppData, { recursive: true });

  const port = String(43311 + Math.floor(Math.random() * 50));
  process.env.TEST_APPDATA = testAppData;
  process.env.APPDATA = testAppData;
  process.env.APPNAME = 'PharmaSpot';
  process.env.PORT = port;

  let exitCode = 0;

  try {
    const { db } = require('../api/sqlite');

    const token = crypto.randomBytes(32).toString('hex');
    globalToken = token;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    db.prepare(`
      INSERT INTO users (id, username, password, fullname, status, perm_products, perm_categories, perm_transactions, perm_users, perm_settings, is_owner, session_hash, session_expires)
      VALUES (1, 'admin', 'admin123', 'Test Admin', 1, 1, 1, 1, 1, 1, 1, ?, ?)
    `).run(tokenHash, Date.now() + 24 * 60 * 60 * 1000);

    db.prepare(`
      INSERT INTO categories (id, name, data_json) VALUES (1, 'General', '{"id":1,"name":"General"}')
    `).run();

    db.prepare(`
      INSERT INTO customers (id, name, data_json, opening_balance_cents)
      VALUES ('1', 'Tariq Mehmood', '{"id":"1","name":"Tariq Mehmood"}', 0)
    `).run();

    db.prepare(`
      INSERT INTO products (id, barcode, name, price_cents, expiration_date, category)
      VALUES (1, 20001, 'Disprin 300mg', 200, '2028-12-31', '1')
    `).run();

    db.prepare(`INSERT INTO inventory (product_id, quantity) VALUES (1, 1000)`).run();

    const todayPk = moment().utcOffset('+05:00');
    const todayStr = todayPk.format('YYYY-MM-DD');
    const yesterdayStr = todayPk.clone().subtract(1, 'day').format('YYYY-MM-DD');
    const tomorrowStr = todayPk.clone().add(1, 'day').format('YYYY-MM-DD');

    console.log(`Karachi Today Date: ${todayStr}`);

    // Create test sales with exact Karachi hours:
    // S1: Today at 00:05:00 PKT (Notice: UTC is yesterday 19:05:00!)
    const s1DateIso = new Date(`${todayStr}T00:05:00.000+05:00`).toISOString();
    // S2: Today at 12:00:00 PKT
    const s2DateIso = new Date(`${todayStr}T12:00:00.000+05:00`).toISOString();
    // S3: Today at 23:55:00 PKT
    const s3DateIso = new Date(`${todayStr}T23:55:00.000+05:00`).toISOString();
    // S4: Yesterday at 23:55:00 PKT
    const s4DateIso = new Date(`${yesterdayStr}T23:55:00.000+05:00`).toISOString();
    // S5: Tomorrow at 00:05:00 PKT
    const s5DateIso = new Date(`${tomorrowStr}T00:05:00.000+05:00`).toISOString();

    const insertSale = (id, dateIso, totalCents, paidCents, customerId = 0) => {
      const data = {
        _id: id,
        order: id,
        date: dateIso,
        user_id: 1,
        user: 'Test Admin',
        customer: customerId,
        items: [{ id: 1, product_name: 'Disprin 300mg', price: (totalCents / 100).toFixed(2), quantity: 1, sale_unit: 'base' }],
        subtotal: (totalCents / 100).toFixed(2),
        discount: '0.00',
        tax: '0.00',
        total: (totalCents / 100).toFixed(2),
        paid: (paidCents / 100).toFixed(2),
        payment_type: customerId ? 'Khata' : 'Cash'
      };
      db.prepare(`
        INSERT INTO sales (id, status, date, user_id, total_cents, paid_cents, payload_hash, data_json)
        VALUES (?, 1, ?, 1, ?, ?, ?, ?)
      `).run(id, dateIso, totalCents, paidCents, 'hash_' + id, JSON.stringify(data));

      db.prepare(`
        INSERT INTO sale_items (sale_id, line_no, product_id, product_name, quantity, unit_price_cents, sale_unit, pack_multiplier, base_quantity)
        VALUES (?, 0, 1, 'Disprin 300mg', 1, ?, 'base', 1, 1)
      `).run(id, totalCents);

      // Record cashbook inflow if cash paid
      if (paidCents > 0) {
        db.prepare(`
          INSERT INTO cashbook_entries (entry_date, entry_type, inflow_cents, outflow_cents, balance_cents, reference_type, reference_id, description, user_id)
          VALUES (?, 'CASH_SALE', ?, 0, ?, 'SALE', ?, 'Sale cash', 1)
        `).run(dateIso, paidCents, paidCents, id);
      }
    };

    insertSale('TODAY-0005', s1DateIso, 10000, 10000, 0); // 100 PKR
    insertSale('TODAY-1200', s2DateIso, 25000, 25000, 1); // 250 PKR (Khata customer Tariq)
    insertSale('TODAY-2355', s3DateIso, 15000, 15000, 0); // 150 PKR
    insertSale('YESTER-2355', s4DateIso, 50000, 50000, 0); // 500 PKR
    insertSale('TOMORR-0005', s5DateIso, 60000, 60000, 0); // 600 PKR

    // Insert Held Order (Open Tab) for Today
    const heldData = {
      _id: 'HELD-TODAY-01',
      date: s2DateIso,
      refNumber: 'Ward-Bed-9',
      items: [{ id: 1, product_name: 'Disprin 300mg', price: '2.00', quantity: 5 }],
      total: '10.00'
    };
    db.prepare(`
      INSERT INTO sales (id, status, date, user_id, total_cents, paid_cents, payload_hash, data_json)
      VALUES ('HELD-TODAY-01', 0, ?, 1, 1000, 0, 'hash_held', ?)
    `).run(s2DateIso, JSON.stringify(heldData));

    // Insert Operating Expenses:
    // E1: Today at 00:05 PKT (50 PKR)
    db.prepare(`
      INSERT INTO expenses (expense_number, expense_date, category_id, amount_cents, payment_method, description, user_id)
      VALUES ('EXP-001', ?, 1, 5000, 'cash', 'Late night tea', 1)
    `).run(s1DateIso);
    // E2: Today at 23:55 PKT (70 PKR)
    db.prepare(`
      INSERT INTO expenses (expense_number, expense_date, category_id, amount_cents, payment_method, description, user_id)
      VALUES ('EXP-002', ?, 1, 7000, 'cash', 'Closing cleaning', 1)
    `).run(s3DateIso);
    // E3: Yesterday at 23:55 PKT (80 PKR)
    db.prepare(`
      INSERT INTO expenses (expense_number, expense_date, category_id, amount_cents, payment_method, description, user_id)
      VALUES ('EXP-003', ?, 1, 8000, 'cash', 'Yesterday item', 1)
    `).run(s4DateIso);

    // Start server
    const { ready } = require('../server');
    await ready;
    await pause(300);

    const baseUrl = `http://127.0.0.1:${port}/api`;

    // 1. Transactions screen check (/api/by-date?status=1)
    console.log('\n--- CHECK 1: TRANSACTIONS SCREEN (/api/by-date) ---');
    const resTrans = await request(`${baseUrl}/by-date?start=${todayStr}&end=${todayStr}&status=1`);
    if (resTrans.status !== 200) throw new Error(`Transactions by-date failed: ${resTrans.status}`);
    const transRows = resTrans.body;
    console.log(`Transactions found for today: ${transRows.length}`);
    const transTotalCents = transRows.reduce((sum, r) => sum + Math.round(Number(r.total || 0) * 100), 0);
    console.log(`Transactions Total Sales: PKR ${(transTotalCents / 100).toFixed(2)}`);
    if (transRows.length !== 3 || transTotalCents !== 50000) {
      throw new Error(`Transactions screen expected 3 bills & 500.00 total, got ${transRows.length} & ${(transTotalCents / 100).toFixed(2)}`);
    }

    // 2. Sales Summary Report
    console.log('\n--- CHECK 2: SALES SUMMARY REPORT (TODAY) ---');
    const resSales = await request(`${baseUrl}/reports/sales?start=${todayStr}&end=${todayStr}`);
    if (resSales.status !== 200) throw new Error(`Sales report failed: ${resSales.status}`);
    const salesSummary = resSales.body.summary;
    console.log(`Sales Summary Total: PKR ${salesSummary.totalSales}, Bills: ${salesSummary.totalBills}`);
    if (salesSummary.totalBills !== 3 || salesSummary.totalSales !== '500.00') {
      throw new Error(`Sales summary mismatch: expected 3 bills, PKR 500.00, got ${salesSummary.totalBills}, ${salesSummary.totalSales}`);
    }

    // 3. Daily Closing Report
    console.log('\n--- CHECK 3: DAILY CLOSING REPORT (TODAY) ---');
    const resClosing = await request(`${baseUrl}/reports/daily-closing?date=${todayStr}`);
    if (resClosing.status !== 200) throw new Error(`Daily closing failed: ${resClosing.status}`);
    const closingData = resClosing.body;
    console.log(`Daily Closing Total Sales: PKR ${closingData.totalSales}, Cash: ${closingData.cashCollectedFromSales}, Exp: ${closingData.expensesPaid}`);
    if (closingData.billsCount !== 3 || closingData.totalSales !== '500.00' || closingData.expensesPaid !== '120.00') {
      throw new Error(`Daily closing mismatch: bills=${closingData.billsCount}, sales=${closingData.totalSales}, exp=${closingData.expensesPaid}`);
    }

    // 4. Operating Expenses Report
    console.log('\n--- CHECK 4: EXPENSES REPORT (TODAY) ---');
    const resExp = await request(`${baseUrl}/reports/expenses?start=${todayStr}&end=${todayStr}`);
    if (resExp.status !== 200) throw new Error(`Expenses report failed: ${resExp.status}`);
    const expSummary = resExp.body.summary;
    console.log(`Expenses Count: ${expSummary.totalCount}, Total: PKR ${expSummary.totalAmount}`);
    if (expSummary.totalCount !== 2 || expSummary.totalAmount !== '120.00') {
      throw new Error(`Expenses mismatch: count=${expSummary.totalCount}, amount=${expSummary.totalAmount}`);
    }

    // 5. Profit & Loss Report
    console.log('\n--- CHECK 5: PROFIT & LOSS REPORT (TODAY) ---');
    const resPnl = await request(`${baseUrl}/reports/profit-loss?start=${todayStr}&end=${todayStr}`);
    if (resPnl.status !== 200) throw new Error(`P&L report failed: ${resPnl.status}`);
    const pnlSummary = resPnl.body.summary;
    console.log(`P&L Net Sales: PKR ${pnlSummary.netSales}, Expenses: PKR ${pnlSummary.expenses}`);
    if (pnlSummary.netSales !== '500.00' || pnlSummary.expenses !== '120.00') {
      throw new Error(`P&L mismatch: netSales=${pnlSummary.netSales}, expenses=${pnlSummary.expenses}`);
    }

    // 6. Dashboard Summary Cards
    console.log('\n--- CHECK 6: DASHBOARD SUMMARY CARDS ---');
    const resDash = await request(`${baseUrl}/ledger/dashboard-summary`);
    if (resDash.status !== 200) throw new Error(`Dashboard summary failed: ${resDash.status}`);
    const dashData = resDash.body;
    console.log(`Dashboard Today Collections: PKR ${dashData.today_collections}, Today Expenses: PKR ${dashData.today_expenses}`);
    if (dashData.today_collections !== '500.00' || dashData.today_expenses !== '120.00') {
      throw new Error(`Dashboard mismatch: collections=${dashData.today_collections}, expenses=${dashData.today_expenses}`);
    }

    // 7. Customer Bills Date Filter
    console.log('\n--- CHECK 7: CUSTOMER BILLS DATE FILTER ---');
    const resBills = await request(`${baseUrl}/ledger/customers/1/bills?start=${todayStr}&end=${todayStr}`);
    if (resBills.status !== 200) throw new Error(`Customer bills failed: ${resBills.status}`);
    console.log(`Customer Bills for Tariq Mehmood: ${resBills.body.bills.length}, Total Billed: ${resBills.body.summary.total_billed}`);
    if (resBills.body.bills.length !== 1 || resBills.body.summary.total_billed !== '250.00') {
      throw new Error(`Customer bills mismatch: expected 1 bill (250.00), got ${resBills.body.bills.length}`);
    }

    // 8. Open Tabs List (/api/on-hold)
    console.log('\n--- CHECK 8: OPEN TABS LIST (/api/on-hold) ---');
    const resHold = await request(`${baseUrl}/on-hold`);
    if (resHold.status !== 200) throw new Error(`On-hold failed: ${resHold.status}`);
    console.log(`Open Tabs count: ${resHold.body.length}, Reference: ${resHold.body[0]?.refNumber}`);
    if (resHold.body.length !== 1 || resHold.body[0]?.refNumber !== 'Ward-Bed-9') {
      throw new Error(`Open tabs mismatch: expected 1 held order with Ward-Bed-9`);
    }

    console.log(`\n>>> ALL 8 SCREENS & REPORTS AGREE TO THE PAISA UNDER TZ = ${currentTz}! <<<`);
  } catch (err) {
    console.error(`\nFAILED under TZ=${currentTz}:`, err);
    exitCode = 1;
  } finally {
    try {
      const { db } = require('../api/sqlite');
      db.close();
    } catch (_) {}
    for (let i = 0; i < 5; i++) {
      try {
        if (fs.existsSync(tempRoot)) {
          fs.rmSync(tempRoot, { recursive: true, force: true });
        }
        break;
      } catch (_) {
        await pause(200);
      }
    }
  }

  process.exit(exitCode);
})();
