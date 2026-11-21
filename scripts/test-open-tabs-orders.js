// Test suite for Item 4: Open Tabs and Orders in POS
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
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
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmaspot-tabs-test-'));
  const testAppData = path.join(tempRoot, 'appData');
  fs.mkdirSync(testAppData, { recursive: true });

  const port = '43312';
  process.env.TEST_APPDATA = testAppData;
  process.env.APPDATA = testAppData;
  process.env.APPNAME = 'PharmaSpot';
  process.env.PORT = port;

  console.log('=== TEST: POS OPEN TABS AND ORDERS (ITEM 4) ===');
  console.log(`Test APPDATA: ${testAppData}`);
  console.log(`Port: ${port}`);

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
      INSERT INTO customers (id, name, data_json)
      VALUES ('1', 'Tariq Mehmood', '{"id":1,"name":"Tariq Mehmood"}')
    `).run();

    db.prepare(`
      INSERT INTO categories (id, name, data_json) VALUES (1, 'Antibiotics', '{"id":1,"name":"Antibiotics"}')
    `).run();

    db.prepare(`
      INSERT INTO products (id, barcode, name, price_cents, expiration_date, category, units_per_box, units_per_strip, box_price_cents, strip_price_cents)
      VALUES (1, 30001, 'Amoxicillin 500mg', 1000, '31-Dec-2028', '1', 100, 10, 80000, 9000)
    `).run();

    db.prepare(`INSERT INTO inventory (product_id, quantity) VALUES (1, 1000)`).run();

    db.prepare(`
      INSERT INTO inventory_batches (product_id, batch_number, expiry_date, quantity_available, initial_quantity, unit_cost_cents, received_date)
      VALUES (1, 'BAT-AMOX-01', '31-Dec-2028', 1000, 1000, 500, '2026-11-01')
    `).run();

    // Start server
    const { ready } = require('../server');
    await ready;
    await pause(300);

    // 1. Hold Order 1 (Walk-in customer, custom ref)
    console.log('\n--- STEP 1: HOLD ORDER 1 (WITH CUSTOM REF) ---');
    const hold1Payload = {
      _id: 'HOLD-001',
      order: 'HOLD-001',
      ref_number: 'TAB-WALKIN-1',
      customer: 0,
      status: 0,
      items: [
        { id: 1, product_name: 'Amoxicillin 500mg', price: 90.00, quantity: 2, sale_unit: 'strip', units_per_pack: 10 }
      ],
      subtotal: '180.00',
      discount: '0.00',
      tax: '0.00',
      total: '180.00',
      paid: '0.00'
    };
    const resHold1 = await request(`http://127.0.0.1:${port}/api/new`, { method: 'POST', body: hold1Payload });
    if (resHold1.status !== 200) throw new Error(`Hold 1 failed: ${resHold1.status}`);
    console.log('Order 1 held successfully.');

    // 2. Hold Order 2 (Registered customer, empty ref)
    console.log('\n--- STEP 2: HOLD ORDER 2 (REGISTERED CUSTOMER, NO REF) ---');
    const hold2Payload = {
      _id: 'HOLD-002',
      order: 'HOLD-002',
      ref_number: '',
      customer: { id: 1, name: 'Tariq Mehmood' },
      status: 0,
      items: [
        { id: 1, product_name: 'Amoxicillin 500mg', price: 10.00, quantity: 5, sale_unit: 'base', units_per_pack: 1 }
      ],
      subtotal: '50.00',
      discount: '0.00',
      tax: '0.00',
      total: '50.00',
      paid: '0.00'
    };
    const resHold2 = await request(`http://127.0.0.1:${port}/api/new`, { method: 'POST', body: hold2Payload });
    if (resHold2.status !== 200) throw new Error(`Hold 2 failed: ${resHold2.status}`);
    console.log('Order 2 held successfully.');

    // 3. Verify both orders appear in GET /api/on-hold
    console.log('\n--- STEP 3: VERIFY OPEN TABS LIST (/api/on-hold) ---');
    const resOnHold = await request(`http://127.0.0.1:${port}/api/on-hold`);
    if (resOnHold.status !== 200) throw new Error(`GET /api/on-hold failed: ${resOnHold.status}`);
    const heldList = resOnHold.body;
    console.log(`Held orders found: ${heldList.length}`);
    if (heldList.length !== 2) throw new Error(`Expected 2 held orders, got ${heldList.length}`);

    const h1 = heldList.find(o => o._id === 'HOLD-001');
    const h2 = heldList.find(o => o._id === 'HOLD-002');
    if (!h1 || !h2) throw new Error('Both held orders must be present in on-hold list');
    console.log('Open Tabs lists both custom-ref and customer-held orders successfully!');

    // 4. Resume & Complete Order 1 (Pay it)
    console.log('\n--- STEP 4: RESUME & PAY ORDER 1 (PACK UNITS PRESERVED) ---');
    const pay1Payload = {
      ...hold1Payload,
      status: 1,
      paid: '180.00',
      change: '0.00',
      payment_type: 'Cash'
    };
    const resPay1 = await request(`http://127.0.0.1:${port}/api/new`, { method: 'PUT', body: pay1Payload });
    if (resPay1.status !== 200) throw new Error(`Pay Order 1 failed: ${resPay1.status}`);
    console.log('Order 1 paid and completed successfully.');

    // Verify stock deducted: 2 strips * 10 units = 20 units deducted from 1000 -> 980
    const invRow = db.prepare('SELECT quantity FROM inventory WHERE product_id = 1').get();
    if (invRow.quantity !== 980) throw new Error(`Expected inventory 980, got ${invRow.quantity}`);
    console.log(`Inventory correctly deducted: ${invRow.quantity} units remaining.`);

    // 5. Delete Order 2
    console.log('\n--- STEP 5: DELETE ORDER 2 ---');
    const resDel = await request(`http://127.0.0.1:${port}/api/delete`, { method: 'POST', body: { orderId: 'HOLD-002' } });
    if (resDel.status !== 200) throw new Error(`Delete Order 2 failed: ${resDel.status}`);
    console.log('Order 2 deleted successfully.');

    // Verify on-hold list is now empty
    const resAfterDel = await request(`http://127.0.0.1:${port}/api/on-hold`);
    if (resAfterDel.body.length !== 0) throw new Error(`Expected 0 held orders, got ${resAfterDel.body.length}`);
    console.log('On-hold list is now empty as expected.');

    // 6. Verify Orders List (/api/by-date?status=1)
    console.log('\n--- STEP 6: VERIFY ORDERS LIST (/api/by-date?status=1) ---');
    const todayStr = moment().utcOffset('+05:00').format('YYYY-MM-DD');
    const resOrders = await request(`http://127.0.0.1:${port}/api/by-date?status=1&start=${todayStr}&end=${todayStr}`);
    if (resOrders.status !== 200) throw new Error(`GET /api/by-date failed: ${resOrders.status}`);
    const ordersList = resOrders.body;
    console.log(`Completed orders found: ${ordersList.length}`);
    if (ordersList.length !== 1 || ordersList[0]._id !== 'HOLD-001') {
      throw new Error('Completed order 1 not found in orders list');
    }
    console.log(`Order 1 listed with cashier: ${ordersList[0].user}, Total: ${ordersList[0].total}`);

    // 7. Verify receipt reprinting for completed order
    console.log('\n--- STEP 7: REPRINT RECEIPT FOR COMPLETED ORDER ---');
    const resReceipt = await request(`http://127.0.0.1:${port}/api/HOLD-001`);
    if (resReceipt.status !== 200) throw new Error(`Receipt fetch failed: ${resReceipt.status}`);
    const receiptDoc = resReceipt.body;
    if (receiptDoc.items[0].sale_unit !== 'strip' || receiptDoc.items[0].quantity !== 2) {
      throw new Error('Receipt pack unit details mismatch');
    }
    console.log(`Receipt verified: Item: ${receiptDoc.items[0].product_name}, Unit: ${receiptDoc.items[0].sale_unit}, Qty: ${receiptDoc.items[0].quantity}`);

    console.log('\n>>> ITEM 4 POS OPEN TABS AND ORDERS: ALL TESTS PASSED! <<<');
  } catch (err) {
    console.error('\nFAILED:', err);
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
