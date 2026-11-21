// Test suite for Item 1: Customer Bill History (Khata and normal sales), Saved & Reprintable
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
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

(async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmaspot-cbills-test-'));
  const testAppData = path.join(tempRoot, 'appData');
  fs.mkdirSync(testAppData, { recursive: true });

  const port = '43310';
  process.env.TEST_APPDATA = testAppData;
  process.env.APPDATA = testAppData;
  process.env.APPNAME = 'PharmaSpot';
  process.env.PORT = port;

  console.log('=== TEST: CUSTOMER BILL HISTORY (ITEM 1) ===');
  console.log(`Test APPDATA: ${testAppData}`);
  console.log(`Port: ${port}`);

  let server;
  let exitCode = 0;

  try {
    // 1. Initialize schema and database
    const { db } = require('../api/sqlite');

    const crypto = require('crypto');
    const token = crypto.randomBytes(32).toString('hex');
    globalToken = token;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    db.prepare(`
      INSERT INTO users (id, username, password, fullname, status, perm_products, perm_categories, perm_transactions, perm_users, perm_settings, is_owner, session_hash, session_expires)
      VALUES (1, 'admin', 'admin123', 'Test Admin', 1, 1, 1, 1, 1, 1, 1, ?, ?)
    `).run(tokenHash, Date.now() + 24 * 60 * 60 * 1000);

    db.prepare(`
      INSERT INTO customers (id, name, data_json)
      VALUES ('1', 'Ali Ahmed', '{"id":1,"name":"Ali Ahmed","phone":"03001234567","address":"Lahore"}')
    `).run();

    db.prepare(`
      INSERT INTO categories (id, name, data_json) VALUES (1, 'Tablets', '{"id":1,"name":"Tablets"}')
    `).run();

    db.prepare(`
      INSERT INTO products (id, barcode, name, price_cents, expiration_date, category)
      VALUES (1, 10001, 'Panadol 500mg', 500, '2028-12-31', '1')
    `).run();

    db.prepare(`
      INSERT INTO inventory (product_id, quantity) VALUES (1, 1000)
    `).run();

    const nowPk = moment().utcOffset('+05:00');
    const todayStr = nowPk.format('YYYY-MM-DD');

    // Sale 1: Completed cash sale for Ali Ahmed (Total 500 PKR, Paid 500 PKR)
    const sale1Id = 'SALE-1001';
    const sale1Date = nowPk.clone().hour(10).minute(15).second(0).toISOString();
    const sale1Data = {
      _id: sale1Id,
      order: sale1Id,
      ref_number: 'REF-CUST-01',
      date: sale1Date,
      user_id: 1,
      user: 'Test Admin',
      customer: { id: 1, name: 'Ali Ahmed' },
      items: [
        { id: 1, product_name: 'Panadol 500mg', price: 5.00, quantity: 100, sale_unit: 'base' }
      ],
      subtotal: '500.00',
      discount: '0.00',
      tax: '0.00',
      total: '500.00',
      paid: '500.00',
      change: '0.00',
      payment_type: 'Cash'
    };
    db.prepare(`
      INSERT INTO sales (id, status, date, user_id, total_cents, paid_cents, payload_hash, data_json)
      VALUES (?, 1, ?, 1, 50000, 50000, 'hash1', ?)
    `).run(sale1Id, sale1Date, JSON.stringify(sale1Data));

    // Sale 2: Credit / Partial Khata sale for Ali Ahmed (Total 1000 PKR, Paid 200 PKR, Due 800 PKR)
    const sale2Id = 'SALE-1002';
    const sale2Date = nowPk.clone().hour(14).minute(30).second(0).toISOString();
    const sale2Data = {
      _id: sale2Id,
      order: sale2Id,
      ref_number: 'REF-CUST-02',
      date: sale2Date,
      user_id: 1,
      user: 'Test Admin',
      customer: { id: 1, name: 'Ali Ahmed' },
      items: [
        { id: 1, product_name: 'Panadol 500mg', price: 5.00, quantity: 200, sale_unit: 'base' }
      ],
      subtotal: '1000.00',
      discount: '0.00',
      tax: '0.00',
      total: '1000.00',
      paid: '200.00',
      change: '0.00',
      payment_type: 'Mixed'
    };
    db.prepare(`
      INSERT INTO sales (id, status, date, user_id, total_cents, paid_cents, payload_hash, data_json)
      VALUES (?, 1, ?, 1, 100000, 20000, 'hash2', ?)
    `).run(sale2Id, sale2Date, JSON.stringify(sale2Data));

    // Sale 3: Sale with a customer return (Total 300 PKR, Return 100 PKR)
    const sale3Id = 'SALE-1003';
    const sale3Date = nowPk.clone().hour(16).minute(45).second(0).toISOString();
    const sale3Data = {
      _id: sale3Id,
      order: sale3Id,
      ref_number: 'REF-CUST-03',
      date: sale3Date,
      user_id: 1,
      user: 'Test Admin',
      customer: { id: 1, name: 'Ali Ahmed' },
      items: [
        { id: 1, product_name: 'Panadol 500mg', price: 5.00, quantity: 60, sale_unit: 'base' }
      ],
      subtotal: '300.00',
      discount: '0.00',
      tax: '0.00',
      total: '300.00',
      paid: '300.00',
      change: '0.00',
      payment_type: 'Cash'
    };
    db.prepare(`
      INSERT INTO sales (id, status, date, user_id, total_cents, paid_cents, payload_hash, data_json)
      VALUES (?, 1, ?, 1, 30000, 30000, 'hash3', ?)
    `).run(sale3Id, sale3Date, JSON.stringify(sale3Data));

    // Add sales_return record for sale 3
    db.prepare(`
      INSERT INTO sales_returns (return_number, sale_id, customer_id, product_id, quantity, unit_price_cents, refund_cents, return_to_stock, return_date, user_id, return_unit, pack_multiplier, base_quantity)
      VALUES ('RET-001', ?, 1, 1, 20, 500, 10000, 1, ?, 1, 'base', 1, 20)
    `).run(sale3Id, sale3Date);

    // Sale 4: Walk-in sale (customer 0) - MUST NOT appear in Ali Ahmed's bills
    const sale4Id = 'SALE-1004';
    const sale4Date = nowPk.clone().hour(11).minute(0).second(0).toISOString();
    const sale4Data = {
      _id: sale4Id,
      order: sale4Id,
      date: sale4Date,
      user_id: 1,
      user: 'Test Admin',
      customer: 0,
      items: [{ id: 1, product_name: 'Panadol 500mg', price: 5.00, quantity: 10, sale_unit: 'base' }],
      total: '50.00',
      paid: '50.00',
      payment_type: 'Cash'
    };
    db.prepare(`
      INSERT INTO sales (id, status, date, user_id, total_cents, paid_cents, payload_hash, data_json)
      VALUES (?, 1, ?, 1, 5000, 5000, 'hash4', ?)
    `).run(sale4Id, sale4Date, JSON.stringify(sale4Data));

    // 3. Start server
    const { ready } = require('../server');
    await ready;
    await pause(300);

    // 4. Test 1: Fetch all bills for Ali Ahmed
    const resAll = await request(`http://127.0.0.1:${port}/api/ledger/customers/1/bills`);
    console.log('\n--- TEST 1: ALL BILLS FOR CUSTOMER ---');
    if (resAll.status !== 200) throw new Error(`Expected 200, got ${resAll.status}`);
    const dataAll = resAll.body;
    console.log(`Total bills: ${dataAll.summary.total_bills}`);
    console.log(`Total billed: ${dataAll.summary.total_billed}`);
    console.log(`Total paid: ${dataAll.summary.total_paid}`);
    console.log(`Total due: ${dataAll.summary.total_due}`);

    if (dataAll.summary.total_bills !== 3) throw new Error(`Expected 3 bills, got ${dataAll.summary.total_bills}`);
    if (dataAll.summary.total_billed !== '1800.00') throw new Error(`Expected 1800.00 billed, got ${dataAll.summary.total_billed}`);
    if (dataAll.summary.total_paid !== '1000.00') throw new Error(`Expected 1000.00 paid, got ${dataAll.summary.total_paid}`);
    if (dataAll.summary.total_due !== '800.00') throw new Error(`Expected 800.00 due, got ${dataAll.summary.total_due}`);

    // Verify short_ref format
    const bill1 = dataAll.bills.find(b => b.id === sale1Id);
    if (!bill1 || !bill1.short_ref.includes('-')) throw new Error('Short ref format missing or invalid');
    console.log(`Bill 1 Short Ref: ${bill1.short_ref}`);

    // Verify return detection on Sale 3
    const bill3 = dataAll.bills.find(b => b.id === sale3Id);
    if (!bill3 || !bill3.has_returns || bill3.refund_amount !== '100.00') {
      throw new Error('Sale 3 returns not properly attached to bill');
    }
    console.log(`Bill 3 Return Detected: ${bill3.status}, Refund: PKR ${bill3.refund_amount}`);

    // 5. Test 2: Filter unpaid only
    console.log('\n--- TEST 2: ONLY UNPAID / DUE BILLS ---');
    const resUnpaid = await request(`http://127.0.0.1:${port}/api/ledger/customers/1/bills?unpaid_only=1`);
    if (resUnpaid.status !== 200) throw new Error(`Expected 200, got ${resUnpaid.status}`);
    const dataUnpaid = resUnpaid.body;
    console.log(`Unpaid bills count: ${dataUnpaid.bills.length}`);
    if (dataUnpaid.bills.length !== 1 || dataUnpaid.bills[0].id !== sale2Id) {
      throw new Error('Expected only Sale 2 (with due 800) in unpaid filter');
    }
    console.log(`Only unpaid returned: ${dataUnpaid.bills[0].id} (Due: PKR ${dataUnpaid.bills[0].due})`);

    // 6. Test 3: Search by ref_number and short_ref
    console.log('\n--- TEST 3: SEARCH BILLS ---');
    const resSearch = await request(`http://127.0.0.1:${port}/api/ledger/customers/1/bills?search=REF-CUST-02`);
    if (resSearch.status !== 200) throw new Error(`Expected 200, got ${resSearch.status}`);
    if (resSearch.body.bills.length !== 1 || resSearch.body.bills[0].id !== sale2Id) {
      throw new Error('Search by ref_number failed');
    }
    console.log(`Search by REF-CUST-02 succeeded: found ${resSearch.body.bills[0].id}`);

    // 7. Test 4: Date boundary filter
    console.log('\n--- TEST 4: DATE BOUNDARY FILTER ---');
    const resToday = await request(`http://127.0.0.1:${port}/api/ledger/customers/1/bills?start=${todayStr}&end=${todayStr}`);
    if (resToday.status !== 200) throw new Error(`Expected 200, got ${resToday.status}`);
    if (resToday.body.bills.length !== 3) throw new Error('Today date filter failed to include today sales');
    console.log(`Date range [${todayStr} to ${todayStr}] successfully returned all 3 bills`);

    // 8. Test 5: Receipt detail endpoint returns return info for reprint
    console.log('\n--- TEST 5: GET TRANSACTION DETAIL FOR REPRINT ---');
    const resTx = await request(`http://127.0.0.1:${port}/api/${sale3Id}`);
    if (resTx.status !== 200) throw new Error(`Expected 200, got ${resTx.status}`);
    const tx = resTx.body;
    if (!Array.isArray(tx.returns) || tx.returns.length === 0 || tx.returns[0].refund_amount !== '100.00') {
      throw new Error('Transaction detail endpoint did not return returns for reprint');
    }
    console.log(`Transaction detail has ${tx.returns.length} return item(s) for reprint!`);

    // 9. Test 6: Non-existent customer returns 404
    console.log('\n--- TEST 6: NON-EXISTENT CUSTOMER ---');
    const res404 = await request(`http://127.0.0.1:${port}/api/ledger/customers/999/bills`);
    if (res404.status !== 404) throw new Error(`Expected 404, got ${res404.status}`);
    console.log('Non-existent customer returned 404 as expected.');

    console.log('\n>>> ITEM 1 CUSTOMER BILL HISTORY: ALL TESTS PASSED! <<<');
  } catch (err) {
    console.error('\nFAILED:', err);
    exitCode = 1;
  } finally {
    if (server) {
      await new Promise(r => server.close(r));
    }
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
