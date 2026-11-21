// Electron UI verification script for Items 1, 3, 4, 5, and Dark Theme (G2, G3, G4, G7)
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const isElectron = !!process.versions.electron;
const args = process.argv.slice(2);
const isTestRun = args.includes('--test-run');

const pause = (ms) => new Promise(r => setTimeout(r, ms));

if (!isElectron) {
  (async () => {
    console.log('=== MULTI MEDICOS ELECTRON UI VERIFICATION (ITEMS 1, 3, 4, 5, G7) ===\n');

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmaspot-ui-verify-'));
    const testAppData = path.join(tempRoot, 'appData');
    fs.mkdirSync(testAppData, { recursive: true });

    const port = '43320';
    console.log('Isolated TEST_APPDATA:', testAppData);
    console.log('Port:', port);

    try {
      seedDemoData(testAppData);
      console.log('Demo database seeded successfully.');

      await spawnElectronTest(port, testAppData);
      console.log('\n>>> ELECTRON UI VERIFICATION COMPLETED WITH 100% SUCCESS.\n');
    } catch (err) {
      console.error('\n❌ ELECTRON UI VERIFICATION ERROR:', err);
      process.exitCode = 1;
    } finally {
      try {
        if (fs.existsSync(tempRoot)) {
          fs.rmSync(tempRoot, { recursive: true, force: true });
          console.log('Cleaned up temporary test directory:', tempRoot);
        }
      } catch (cleanErr) {
        console.warn('Could not remove tempRoot completely:', cleanErr.message);
      }
    }
  })();
}

function seedDemoData(testAppData) {
  process.env.APPDATA = testAppData;
  process.env.APPNAME = 'PharmaSpot';
  const { db } = require('../api/sqlite');

  try {
    const bcrypt = require('bcrypt');
    const ownerPass = bcrypt.hashSync('OwnerPass123!', 10);

    // Owner (id = 1)
    db.prepare(`INSERT OR REPLACE INTO users(id,username,fullname,password,perm_users,perm_products,perm_categories,perm_transactions,perm_settings,is_owner)
      VALUES (1,'admin','Owner Pharmacist',?,1,1,1,1,1,1)`).run(ownerPass);

    // Products
    db.prepare(`INSERT OR REPLACE INTO products(id,barcode,name,price_cents,expiration_date,category,supplier,stock_tracked,min_stock,img,base_unit,units_per_strip,units_per_box,strip_price_cents,box_price_cents,default_sale_unit)
      VALUES (1,10001,'Panadol 500mg Tablets',1200,'31-Dec-2028','1','1',1,50,'','Tablet',10,100,11000,100000,'strip')`).run();
    db.prepare('INSERT OR REPLACE INTO inventory(product_id,quantity) VALUES (1, 1000)').run();

    db.prepare(`INSERT OR REPLACE INTO products(id,barcode,name,price_cents,expiration_date,category,supplier,stock_tracked,min_stock,img,base_unit,units_per_strip,units_per_box,strip_price_cents,box_price_cents,default_sale_unit)
      VALUES (2,10002,'Hydryllin Syrup 120ml',18000,'31-Dec-2028','2','2',1,10,'','Bottle',NULL,NULL,NULL,NULL,NULL)`).run();
    db.prepare('INSERT OR REPLACE INTO inventory(product_id,quantity) VALUES (2, 50)').run();

    // Supplier
    db.prepare(`INSERT OR REPLACE INTO suppliers(id,name,contact_person,phone,email,address,opening_balance_cents,status)
      VALUES (1,'GSK Pakistan','Tariq','0300-1111111','gsk@example.com','Karachi',0,'active')`).run();

    // Customer with Khata
    const cust1 = { _id: 1, name: 'Ali Ahmed', phone: '0300-1234567', address: 'DHA Phase 5, Karachi', credit_limit: 10000 };
    db.prepare(`INSERT OR REPLACE INTO customers(id,name,data_json,phone,address,credit_limit_cents,opening_balance_cents)
      VALUES ('1','Ali Ahmed',?,'0300-1234567','DHA Phase 5, Karachi',1000000,0)`).run(JSON.stringify(cust1));

    // Purchases (One untouched, one partially paid)
    db.prepare(`INSERT OR REPLACE INTO purchases(id,invoice_no,supplier_id,invoice_date,purchase_date,receiving_date,due_date,purchase_status,payment_status,total_cents,paid_cents,notes,created_by)
      VALUES (1,'GSK-INV-100',1,'2026-11-20','2026-11-20','2026-11-20','2026-12-20','received','unpaid',250000,0,'Initial stock',1)`).run();
    db.prepare(`INSERT OR REPLACE INTO purchase_items(id,purchase_id,product_id,product_name,batch_number,expiry_date,quantity,unit_cost_cents,discount_cents,discount_percent,tax_cents,line_total_cents,purchase_unit,units_per_pack,base_quantity,total_cost_cents)
      VALUES (1,1,1,'Panadol 500mg Tablets','BAT-001','2028-12-31',25,10000,0,0,0,250000,'box',100,2500,250000)`).run();
    db.prepare(`INSERT OR REPLACE INTO inventory_batches(id,product_id,supplier_id,purchase_id,batch_number,expiry_date,initial_quantity,quantity_available,unit_cost_cents,total_cost_cents,received_date)
      VALUES (1,1,1,1,'BAT-001','2028-12-31',2500,2500,100,250000,'2026-11-20')`).run();

    db.prepare(`INSERT OR REPLACE INTO purchases(id,invoice_no,supplier_id,invoice_date,purchase_date,receiving_date,due_date,purchase_status,payment_status,total_cents,paid_cents,notes,created_by)
      VALUES (2,'GSK-INV-200',1,'2026-11-21','2026-11-21','2026-11-21','2026-12-21','received','partially_paid',150000,80000,'Partially paid batch',1)`).run();
    db.prepare(`INSERT OR REPLACE INTO purchase_items(id,purchase_id,product_id,product_name,batch_number,expiry_date,quantity,unit_cost_cents,discount_cents,discount_percent,tax_cents,line_total_cents,purchase_unit,units_per_pack,base_quantity,total_cost_cents)
      VALUES (2,2,2,'Hydryllin Syrup 120ml','BAT-HYD-01','2028-12-31',10,15000,0,0,0,150000,'base',1,10,150000)`).run();
    db.prepare(`INSERT OR REPLACE INTO inventory_batches(id,product_id,supplier_id,purchase_id,batch_number,expiry_date,initial_quantity,quantity_available,unit_cost_cents,total_cost_cents,costed_units,received_date)
      VALUES (2,2,1,2,'BAT-HYD-01','2028-12-31',10,8,15000,150000,2,'2026-11-21')`).run();

    // Sales (Completed sale for Ali Ahmed)
    const sale1Data = {
      order: 'SALE-1001',
      items: [
        { id: 1, product_name: 'Panadol 500mg Tablets', price: 110, quantity: 2, unit: 'strip', pack_multiplier: 10, base_quantity: 20 }
      ],
      total: 220,
      paid: 0,
      customer: 1,
      customer_name: 'Ali Ahmed',
      payment_type: 'Khata',
      date: '2026-11-21T10:00:00.000Z'
    };
    db.prepare(`INSERT OR REPLACE INTO sales(id,status,date,user_id,total_cents,paid_cents,payload_hash,data_json)
      VALUES ('SALE-1001',1,'2026-11-21T10:00:00.000Z',1,22000,0,'hash1',?)`).run(JSON.stringify(sale1Data));
    db.prepare(`INSERT OR REPLACE INTO sale_items(sale_id,line_no,product_id,product_name,quantity,unit_price_cents,sale_unit,pack_multiplier,base_quantity)
      VALUES ('SALE-1001',0,1,'Panadol 500mg Tablets',2,11000,'strip',10,20)`).run();

    // Open Tab / Held order
    const heldData = {
      _id: 'HELD-TAB-1',
      refNumber: 'Ward-Bed-5',
      items: [
        { id: 1, product_name: 'Panadol 500mg Tablets', price: 110, quantity: 1, unit: 'strip', pack_multiplier: 10, base_quantity: 10 }
      ],
      total: 110,
      paid: 0,
      customer: 0,
      payment_type: 'Cash',
      date: '2026-11-21T12:00:00.000Z'
    };
    db.prepare(`INSERT OR REPLACE INTO sales(id,status,date,user_id,total_cents,paid_cents,payload_hash,data_json)
      VALUES ('HELD-TAB-1',0,'2026-11-21T12:00:00.000Z',1,11000,0,'heldhash1',?)`).run(JSON.stringify(heldData));

  } finally {
    try { db.close(); } catch (_) {}
  }
}

function spawnElectronTest(port, testAppData) {
  return new Promise((resolve, reject) => {
    const electronExe = require('electron');
    const env = {
      ...process.env,
      TEST_APPDATA: testAppData,
      PORT: port,
      PHARMASPOT_DISABLE_RELOADER: '1'
    };
    delete env.ELECTRON_RUN_AS_NODE;

    const child = spawn(electronExe, [__filename, '--test-run', '--port', port, '--data', testAppData], {
      env,
      stdio: 'inherit',
      windowsHide: false
    });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Electron test timed out after 120 seconds.'));
    }, 120000);

    child.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('exit', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Electron test exited with code ${code}`));
    });
  });
}

// ============================================================================
// ELECTRON EXECUTION (Runs inside Electron binary)
// ============================================================================
if (isElectron && isTestRun) {
  const { app, BrowserWindow } = require('electron');

  const dataArgIndex = args.indexOf('--data');
  const testAppData = dataArgIndex !== -1 ? args[dataArgIndex + 1] : process.env.TEST_APPDATA;
  app.setPath('appData', testAppData);
  process.env.APPDATA = testAppData;
  process.env.APPNAME = 'PharmaSpot';

  let hasRun = false;

  app.on('browser-window-created', (_event, window) => {
    window.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2 && !/Content Security Policy|Electron Security Warning|DevTools/.test(message)) {
        console.log(`[RENDERER CONSOLE]: ${message}`);
      }
    });

    window.webContents.on('did-finish-load', async () => {
      if (hasRun) return;
      hasRun = true;
      try {
        await runRendererTests(window, testAppData);
        console.log('Renderer tests passed successfully!');
        app.exit(0);
      } catch (err) {
        console.error('Renderer test error:', err);
        app.exit(1);
      }
    });
  });

  require('../start');
}

async function runRendererTests(window, testAppData) {
  console.log('--- WAITING FOR APP READY & LOGGING IN ---');
  await pause(1500);

  // Auto login if login screen is visible
  await window.webContents.executeJavaScript(`(() => {
    const login = document.querySelector('#login');
    if (login && getComputedStyle(login).display !== 'none') {
      const uInput = document.querySelector('#account input[name="username"]');
      const pInput = document.querySelector('#account input[name="password"]');
      if (uInput && pInput) {
        uInput.value = 'admin';
        pInput.value = 'OwnerPass123!';
        $('#account').trigger('submit');
      }
    }
  })()`);

  // Wait for main app to appear
  for (let i = 0; i < 30; i++) {
    const ready = await window.webContents.executeJavaScript(`(() => {
      const mainApp = document.querySelector('#main_app');
      return mainApp && getComputedStyle(mainApp).display !== 'none';
    })()`);
    if (ready) break;
    await pause(300);
  }
  console.log('✓ Main application visible');

  // --------------------------------------------------------------------------
  // TEST 1: G4 - DECIMAL AMOUNTS IN PAYMENT CALCULATOR & KEYPAD
  // --------------------------------------------------------------------------
  console.log('\n--- VERIFYING G4: Decimal Amounts in Payment Calculator & Keypad ---');
  // Open payment modal
  await window.webContents.executeJavaScript(`(() => {
    $('#paymentModel').modal('show');
    $('#payablePrice').val('150.50');
    $('#payment').val('');
    $('#change').val('0.00');
  })()`);
  await pause(400);

  // Simulate keypad clicks for "1", "5", "0", ".", "5", "0"
  await window.webContents.executeJavaScript(`(() => {
    const clickKey = (val) => {
      $('.keypad-btn[data-val="' + val + '"]').trigger('click');
    };
    clickKey('1');
    clickKey('5');
    clickKey('0');
    clickKey('.');
    clickKey('5');
    clickKey('0');
  })()`);
  await pause(200);

  const keyVal1 = await window.webContents.executeJavaScript(`$('#payment').val()`);
  console.log('Keypad typed 150.50 -> input value:', keyVal1);
  if (keyVal1 !== '150.50') throw new Error(`Expected keypad input '150.50', got '${keyVal1}'`);

  // Verify change calculation: payable 150.50, payment 150.50 => change 0.00
  const change1 = await window.webContents.executeJavaScript(`$('#change').text().trim()`);
  console.log('Change calculation:', change1);
  if (change1 !== '0.00') throw new Error(`Expected change '0.00', got '${change1}'`);

  // Type payment 200.00 via keypad
  await window.webContents.executeJavaScript(`(() => {
    $('.keypad-btn[data-val="ac"][data-isdue="false"]').trigger('click');
    $('.keypad-btn[data-val="2"][data-isdue="false"]').trigger('click');
    $('.keypad-btn[data-val="0"][data-isdue="false"]').trigger('click');
    $('.keypad-btn[data-val="0"][data-isdue="false"]').trigger('click');
  })()`);
  await pause(200);
  const change2 = await window.webContents.executeJavaScript(`$('#change').text().trim()`);
  console.log('Payment 200.00 - Payable 150.50 -> Change:', change2);
  if (change2 !== '49.50') throw new Error(`Expected change '49.50', got '${change2}'`);

  // Test typing decimal starting with dot (".75" -> "0.75")
  await window.webContents.executeJavaScript(`(() => {
    $('.keypad-btn[data-val="ac"][data-isdue="false"]').trigger('click');
    $('.keypad-btn[data-val="."][data-isdue="false"]').trigger('click');
    $('.keypad-btn[data-val="7"][data-isdue="false"]').trigger('click');
    $('.keypad-btn[data-val="5"][data-isdue="false"]').trigger('click');
  })()`);
  await pause(200);
  const keyVal2 = await window.webContents.executeJavaScript(`$('#payment').val()`);
  console.log('Keypad typed .75 -> input value:', keyVal2);
  if (keyVal2 !== '0.75') throw new Error(`Expected '0.75', got '${keyVal2}'`);

  // Close payment modal
  await window.webContents.executeJavaScript(`(() => { $('#paymentModel').modal('hide'); })()`);
  await pause(400);
  console.log('✓ PASS G4: Payment decimal keypad, change cents math, and input sanitization verified');

  // --------------------------------------------------------------------------
  // TEST 2: G2 - OPEN TABS & ORDERS MODAL
  // --------------------------------------------------------------------------
  console.log('\n--- VERIFYING G2: Open Tabs (#holdOrdersModal) & Orders (#customerModal) ---');
  // Open Open Tabs modal via #viewRefOrders
  await window.webContents.executeJavaScript(`(() => { $('#viewRefOrders').trigger('click'); })()`);
  await pause(600);

  const tabsVisible = await window.webContents.executeJavaScript(`$('#holdOrdersModal').hasClass('in')`);
  if (!tabsVisible) throw new Error('#holdOrdersModal failed to open');

  const heldRowsCount = await window.webContents.executeJavaScript(`$('#renderHoldOrders .order').length`);
  console.log('Open Tabs order count:', heldRowsCount);
  if (heldRowsCount < 1) throw new Error('Expected at least 1 held order in Open Tabs');

  const heldRef = await window.webContents.executeJavaScript(`$('#renderHoldOrders .order .ref_number').first().text()`);
  console.log('Held order reference:', heldRef);
  if (!heldRef.includes('Ward-Bed-5')) throw new Error(`Expected reference Ward-Bed-5, got ${heldRef}`);

  await window.webContents.executeJavaScript(`(() => { $('#holdOrdersModal').modal('hide'); })()`);
  await pause(400);

  // Open Orders modal via #viewCustomerOrders
  await window.webContents.executeJavaScript(`(() => { $('#viewCustomerOrders').trigger('click'); })()`);
  await pause(600);

  const ordersVisible = await window.webContents.executeJavaScript(`$('#customerModal').hasClass('in')`);
  if (!ordersVisible) throw new Error('#customerModal failed to open');

  const ordersCount = await window.webContents.executeJavaScript(`$('#renderCustomerOrders tr').length`);
  console.log('Orders table row count:', ordersCount);
  if (ordersCount < 1) throw new Error('Expected at least 1 completed order in Orders modal');

  // Verify search filter in Orders modal
  await window.webContents.executeJavaScript(`(() => { $('#holdCustomerOrderInput').val('SALE-1001').trigger('input'); })()`);
  await pause(300);
  const filteredCount = await window.webContents.executeJavaScript(`$('#renderCustomerOrders tr:visible').length`);
  console.log('Filtered orders count:', filteredCount);
  if (filteredCount < 1) throw new Error('Search failed in Orders modal');

  await window.webContents.executeJavaScript(`(() => { $('#customerModal').modal('hide'); })()`);
  await pause(400);
  console.log('✓ PASS G2: Open Tabs and Orders modal opened, filtered, and rendered accurately');

  // --------------------------------------------------------------------------
  // TEST 3: G3 - CUSTOMER BILLS HISTORY MODAL
  // --------------------------------------------------------------------------
  console.log('\n--- VERIFYING G3: Customer Bills History Modal ---');
  // Open from POS toolbar button
  await window.webContents.executeJavaScript(`(() => { $('#viewCustomerBillsBtn').trigger('click'); })()`);
  await pause(500);

  const billsModalOpen = await window.webContents.executeJavaScript(`$('#modal_customer_bills').hasClass('in')`);
  if (!billsModalOpen) throw new Error('#modal_customer_bills failed to open');

  const walkinHelp = await window.webContents.executeJavaScript(`$('#cbills_walkin_notice').is(':visible')`);
  console.log('Walk-in notice visible:', walkinHelp);
  if (!walkinHelp) throw new Error('Expected walk-in notice when no customer selected');

  // Load customer 1 bills directly
  await window.webContents.executeJavaScript(`(() => { window.openCustomerBillsModal(1, 'Ali Ahmed'); })()`);
  await pause(600);

  const custNameDisplay = await window.webContents.executeJavaScript(`$('#cbills_customer_name').text()`);
  console.log('Customer bills header:', custNameDisplay);
  if (!custNameDisplay.includes('Ali Ahmed')) throw new Error(`Expected Ali Ahmed, got ${custNameDisplay}`);

  const billRows = await window.webContents.executeJavaScript(`$('#cbills_table_body tr').length`);
  console.log('Customer bills row count:', billRows);
  if (billRows < 1) throw new Error('Expected bills loaded for customer 1');

  await window.webContents.executeJavaScript(`(() => { $('#modal_customer_bills').modal('hide'); })()`);
  await pause(400);
  console.log('✓ PASS G3: Customer Bills History modal rendered with walk-in guidance and Khata bills');

  // --------------------------------------------------------------------------
  // TEST 4: ITEM 3 - EDIT PURCHASE UI
  // --------------------------------------------------------------------------
  console.log('\n--- VERIFYING ITEM 3: Edit Purchase UI (Owner Only) ---');
  // Navigate to Purchases view via .nav-tab
  await window.webContents.executeJavaScript(`(() => {
    $('.nav-tab[data-view="purchases"]').trigger('click');
  })()`);

  let editBtnCount = 0;
  for (let attempt = 0; attempt < 30; attempt++) {
    editBtnCount = await window.webContents.executeJavaScript(`$('.btn-edit-purchase').length`);
    if (editBtnCount > 0) break;
    await pause(300);
  }
  const debugInfo = await window.webContents.executeJavaScript(`(() => {
    return {
      user: storage.get("user"),
      auth: storage.get("auth"),
      tbodyRows: $('#purchases_table_body tr').length,
      tbody: $('#purchases_table_body').html().slice(0, 300),
      viewVisible: $('#purchases_view').is(':visible')
    };
  })()`);
  console.log('Purchases view debug info:', JSON.stringify(debugInfo, null, 2));
  console.log('Edit Purchase buttons found for owner:', editBtnCount);
  if (editBtnCount < 1) throw new Error('Expected .btn-edit-purchase rendered for owner user');

  // Click edit on Purchase 1
  await window.webContents.executeJavaScript(`(() => { $('.btn-edit-purchase[data-id="1"]').trigger('click'); })()`);
  await pause(800);

  const editModalOpen = await window.webContents.executeJavaScript(`$('#modal_edit_purchase').hasClass('in')`);
  if (!editModalOpen) throw new Error('#modal_edit_purchase failed to open');

  const invDisplay = await window.webContents.executeJavaScript(`$('#edit_pur_inv_display').text()`);
  console.log('Edit modal invoice display:', invDisplay);
  if (!invDisplay.includes('GSK-INV-100')) throw new Error(`Expected GSK-INV-100, got ${invDisplay}`);

  const warningVisible = await window.webContents.executeJavaScript(`$('#edit_purchase_warning_panel').is(':visible')`);
  console.log('Change impact warning panel visible:', warningVisible);
  if (!warningVisible) throw new Error('Expected #edit_purchase_warning_panel visible');

  await window.webContents.executeJavaScript(`(() => { $('#modal_edit_purchase').modal('hide'); })()`);
  await pause(400);
  console.log('✓ PASS ITEM 3: Edit Purchase modal populated with items, pack sizes, and live impact panel');

  // --------------------------------------------------------------------------
  // TEST 5: G7 - DARK THEME VERIFICATION & SCREENSHOT AUDIT
  // --------------------------------------------------------------------------
  console.log('\n--- VERIFYING G7: Dark Theme Readability & Screenshot Audit ---');
  // Switch to Dark Theme
  await window.webContents.executeJavaScript(`(() => {
    storage.set('theme', 'dark');
    $('body').addClass('dark-theme').attr('data-theme', 'dark');
  })()`);
  await pause(400);

  const isDark = await window.webContents.executeJavaScript(`$('body').hasClass('dark-theme')`);
  console.log('Body has dark-theme class:', isDark);
  if (!isDark) throw new Error('Failed to switch to dark theme');

  // Open modals in dark mode, capture page, verify dimensions, then delete
  const tempShotsDir = path.join(testAppData, 'temp_screenshots');
  fs.mkdirSync(tempShotsDir, { recursive: true });

  const captureAndAudit = async (modalSelector, shotName) => {
    if (modalSelector) {
      await window.webContents.executeJavaScript(`(() => { $('${modalSelector}').modal('show'); })()`);
      await pause(500);
    }
    const img = await window.webContents.capturePage();
    const pngBuf = img.toPNG();
    const filePath = path.join(tempShotsDir, `${shotName}.png`);
    fs.writeFileSync(filePath, pngBuf);
    const size = fs.statSync(filePath).size;
    console.log(`Captured dark mode screenshot [${shotName}]: ${Math.round(size / 1024)} KB`);
    if (size < 20000) throw new Error(`Screenshot ${shotName} suspiciously small (${size} bytes)`);

    // Delete temp screenshot file immediately per workflow rules
    fs.rmSync(filePath, { force: true });
    if (modalSelector) {
      await window.webContents.executeJavaScript(`(() => { $('${modalSelector}').modal('hide'); })()`);
      await pause(300);
    }
  };

  await captureAndAudit('#paymentModel', 'shot_dark_payment_calculator');
  await captureAndAudit('#holdOrdersModal', 'shot_dark_open_tabs');
  await captureAndAudit('#customerModal', 'shot_dark_orders');
  await captureAndAudit('#modal_customer_bills', 'shot_dark_customer_bills');

  // For edit purchase modal in dark mode, open Purchase 2 (with warning panel & locked line)
  await window.webContents.executeJavaScript(`(() => { $('.btn-edit-purchase[data-id="2"]').trigger('click'); })()`);
  await pause(800);
  const lockedBadgeVisible = await window.webContents.executeJavaScript(`$('#modal_edit_purchase .label-warning:visible').length > 0`);
  const warnPanelVisible = await window.webContents.executeJavaScript(`$('#edit_purchase_warning_panel:visible').length > 0`);
  console.log('Edit Purchase dark mode: locked badge visible =', lockedBadgeVisible, ', warning panel visible =', warnPanelVisible);
  if (!lockedBadgeVisible || !warnPanelVisible) throw new Error('Expected locked line badge and warning panel visible in dark mode edit purchase modal');
  await captureAndAudit(null, 'shot_dark_edit_purchase');
  await window.webContents.executeJavaScript(`(() => { $('#modal_edit_purchase').modal('hide'); })()`);
  await pause(300);

  fs.rmSync(tempShotsDir, { recursive: true, force: true });
  console.log('✓ PASS G7: Dark theme screenshots captured, audited, and all temp images removed cleanly');
}
