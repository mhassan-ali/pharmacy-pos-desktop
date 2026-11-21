const express = require('express');
const app = express();
const validator = require('validator');
const moment = require('moment');
const { db, transaction, cents, pkr, audit } = require('./sqlite');
const { postJournalEntry, recordCashbookEntry } = require('./accounting');
const { calcCostAllocation, resolveUnitMultiplier } = require('./pack-helpers');
const { isOwner } = require('./users');

function purchaseId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid purchase ID.');
  return id;
}

function supplierId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid supplier ID.');
  return id;
}

const PAYMENT_METHODS = new Set(['cash', 'bank', 'easypaisa', 'jazzcash', 'other']);

function paymentMethod(value) {
  const method = String(value || 'cash').toLowerCase();
  if (!PAYMENT_METHODS.has(method)) throw new Error('Unsupported payment method.');
  return method;
}

function isoDate(value, label) {
  const date = String(value || '').trim();
  if (!moment(date, 'YYYY-MM-DD', true).isValid()) {
    throw new Error(`${label} must be a valid date.`);
  }
  return date;
}

function batchExpiry(value, medicineName) {
  const date = String(value || '').trim();
  const valid = moment(date, ['YYYY-MM-DD', 'DD-MMM-YYYY'], true);
  if (!valid.isValid()) throw new Error(`Expiry date is invalid for medicine ${medicineName}.`);
  return date;
}

function formatPurchase(row) {
  if (!row) return null;
  const totalCents = Number(row.total_cents || 0);
  const paidCents = Number(row.paid_cents || 0);
  const outstandingCents = Math.max(0, totalCents - paidCents);

  return {
    id: row.id,
    invoice_no: row.invoice_no,
    supplier_id: row.supplier_id,
    supplier_name: row.supplier_name,
    supplier_phone: row.supplier_phone,
    invoice_date: row.invoice_date,
    purchase_date: row.purchase_date,
    receiving_date: row.receiving_date,
    due_date: row.due_date,
    purchase_status: row.purchase_status,
    payment_status: row.payment_status,
    total: pkr(totalCents),
    total_cents: totalCents,
    paid: pkr(paidCents),
    paid_cents: paidCents,
    outstanding: pkr(outstandingCents),
    outstanding_cents: outstandingCents,
    notes: row.notes,
    created_by: row.created_by_name || 'System',
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

// GET all purchases with filters
app.get('/all', (req, res) => {
  try {
    const { supplier_id, status, start, end } = req.query;
    let query = `
      SELECT p.*, s.name AS supplier_name, s.phone AS supplier_phone, u.fullname AS created_by_name
      FROM purchases p
      JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN users u ON u.id = p.created_by
      WHERE 1=1
    `;
    const params = [];

    if (supplier_id) {
      query += ' AND p.supplier_id = ?';
      params.push(supplierId(supplier_id));
    }
    if (status) {
      query += ' AND p.purchase_status = ?';
      params.push(status);
    }
    if (start) {
      query += ' AND p.invoice_date >= ?';
      params.push(moment(start, ['YYYY-MM-DD', moment.ISO_8601]).utcOffset('+05:00').format('YYYY-MM-DD'));
    }
    if (end) {
      query += ' AND p.invoice_date <= ?';
      params.push(moment(end, ['YYYY-MM-DD', moment.ISO_8601]).utcOffset('+05:00').format('YYYY-MM-DD'));
    }

    query += ' ORDER BY p.purchase_date DESC, p.id DESC';
    const rows = db.prepare(query).all(...params);
    res.json(rows.map(formatPurchase));
  } catch (error) {
    console.error('Error fetching purchases:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET single purchase with items
app.get('/:id', (req, res) => {
  try {
    const id = purchaseId(req.params.id);
    const row = db.prepare(`
      SELECT p.*, s.name AS supplier_name, s.phone AS supplier_phone, u.fullname AS created_by_name
      FROM purchases p
      JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN users u ON u.id = p.created_by
      WHERE p.id = ?
    `).get(id);

    if (!row) return res.status(404).json({ error: 'Purchase invoice not found.' });

    const purchase = formatPurchase(row);
    const items = db.prepare(`
      SELECT pi.*, p.barcode
      FROM purchase_items pi
      JOIN products p ON p.id = pi.product_id
      WHERE pi.purchase_id = ?
      ORDER BY pi.id ASC
    `).all(id);

    const existingBatches = db.prepare('SELECT * FROM inventory_batches WHERE purchase_id = ?').all(id);

    purchase.items = items.map(item => {
      const pUnit = item.purchase_unit || 'base';
      const uPerPack = item.units_per_pack != null ? Number(item.units_per_pack) : 1;
      const totalPacks = Number(item.quantity || 0) + Number(item.bonus_quantity || 0);
      const baseQty = item.base_quantity != null ? Number(item.base_quantity) : (totalPacks * uPerPack);
      const packDisplay = (uPerPack > 1)
        ? `${item.quantity} ${pUnit} (${baseQty} base units)`
        : String(item.quantity);

      const batch = existingBatches.find(b => b.product_id === item.product_id && b.batch_number === item.batch_number) || existingBatches.find(b => b.product_id === item.product_id);
      const touchInfo = batch ? getBatchTouchStatus(batch.id, id) : { touched: false, reasons: [] };

      return {
        id: item.id,
        batch_id: batch ? batch.id : null,
        is_touched: touchInfo.touched,
        touch_reasons: touchInfo.reasons,
        product_id: item.product_id,
        barcode: item.barcode,
        product_name: item.product_name,
        manufacturer: item.manufacturer,
        strength: item.strength,
        dosage_form: item.dosage_form,
        batch_number: item.batch_number,
        expiry_date: item.expiry_date,
        quantity: item.quantity,
        purchase_unit: pUnit,
        units_per_pack: uPerPack,
        bonus_quantity: item.bonus_quantity,
        base_quantity: baseQty,
        total_cost_cents: item.total_cost_cents != null ? item.total_cost_cents : item.line_total_cents,
        pack_display: packDisplay,
        unit_cost: pkr(item.unit_cost_cents),
        unit_cost_cents: item.unit_cost_cents,
        discount: pkr(item.discount_cents),
        discount_cents: item.discount_cents,
        discount_percent: item.discount_percent != null ? Number(item.discount_percent) : 0,
        tax: pkr(item.tax_cents),
        tax_cents: item.tax_cents,
        line_total: pkr(item.line_total_cents),
        line_total_cents: item.line_total_cents,
        retail_price: item.retail_price_cents != null ? pkr(item.retail_price_cents) : null
      };
    });

    const lastAudit = db.prepare(`
      SELECT a.*, u.fullname AS user_name
      FROM audit_logs a
      LEFT JOIN users u ON u.id = a.user_id
      WHERE a.action = 'EDIT_PURCHASE' AND a.entity_id = ?
      ORDER BY a.id DESC LIMIT 1
    `).get(String(id));
    if (lastAudit) {
      purchase.last_edited = {
        date: lastAudit.created_at,
        date_formatted: moment(lastAudit.created_at).utcOffset('+05:00').format('DD-MMM-YYYY hh:mm A'),
        user: lastAudit.user_name || (lastAudit.user_id ? `User ${lastAudit.user_id}` : 'Admin')
      };
    }

    res.json(purchase);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Helper to validate and calculate purchase items
function processItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new Error('Purchase must include at least one medicine item.');
  }

  let totalCents = 0;
  const processed = [];

  for (const item of rawItems) {
    const productId = Number(item.product_id);
    if (!Number.isSafeInteger(productId) || productId <= 0) {
      throw new Error(`Invalid product ID in purchase item.`);
    }

    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
    if (!product) throw new Error(`Product ID ${productId} does not exist in inventory.`);

    const batchNumber = String(item.batch_number || '').trim();
    if (!batchNumber) throw new Error(`Batch number is required for medicine ${product.name}.`);

    const expiryDate = batchExpiry(item.expiry_date, product.name);

    const quantity = Number(item.quantity);
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new Error(`Quantity must be a positive integer for ${product.name}.`);
    }

    const bonusQuantity = Number(item.bonus_quantity || 0);
    if (!Number.isSafeInteger(bonusQuantity) || bonusQuantity < 0) {
      throw new Error(`Bonus quantity must be a non-negative integer for ${product.name}.`);
    }

    const purchaseUnit = validator.escape(String(item.purchase_unit || 'Box')).trim();
    let unitsPerPack = 1;
    if (item.units_per_pack !== undefined && item.units_per_pack !== null && String(item.units_per_pack).trim() !== '') {
      unitsPerPack = Number(item.units_per_pack);
      if (!Number.isSafeInteger(unitsPerPack) || unitsPerPack < 1 || unitsPerPack > 100000) {
        throw new Error(`Units per pack must be a positive integer between 1 and 100,000 for ${product.name}.`);
      }
    } else {
      const pUnitLower = purchaseUnit.toLowerCase();
      if (pUnitLower === 'box') {
        unitsPerPack = Number(product.units_per_box || 1);
      } else if (pUnitLower === 'strip') {
        unitsPerPack = Number(product.units_per_strip || 1);
      } else {
        unitsPerPack = 1;
      }
    }
    const baseQuantity = (quantity + bonusQuantity) * unitsPerPack;

    const rawCost = item.unit_cost != null ? item.unit_cost : (item.cost != null ? item.cost : null);
    const unitCostCents = rawCost != null ? cents(rawCost) : (item.unit_cost_cents != null ? Number(item.unit_cost_cents) : 0);
    let discountPercent = 0;
    if (item.discount_percent !== undefined && item.discount_percent !== null && String(item.discount_percent).trim() !== '') {
      discountPercent = Number(item.discount_percent);
      if (isNaN(discountPercent) || discountPercent < 0 || discountPercent > 100) {
        throw new Error(`Discount percentage must be between 0 and 100 for medicine ${product.name}.`);
      }
    }

    const baseCostCents = unitCostCents * quantity;
    let discountCents = 0;
    if (discountPercent > 0) {
      discountCents = Math.round(baseCostCents * (discountPercent / 100));
    } else if (item.discount) {
      discountCents = cents(item.discount);
    }
    const taxCents = item.tax ? cents(item.tax) : 0;
    const computedLineTotalCents = Math.max(0, baseCostCents - discountCents + taxCents);

    // Verify tamper check if line_total or line_total_cents was passed
    if (item.line_total_cents !== undefined && item.line_total_cents !== null && item.line_total_cents !== '') {
      const clientTotalCents = Number(item.line_total_cents);
      if (Math.abs(clientTotalCents - computedLineTotalCents) > 1) {
        throw new Error(`Line total does not match calculated gross minus discount for ${product.name}.`);
      }
    } else if (item.line_total !== undefined && item.line_total !== null && item.line_total !== '') {
      const clientTotalCents = cents(item.line_total);
      if (Math.abs(clientTotalCents - computedLineTotalCents) > 1) {
        throw new Error(`Line total does not match calculated gross minus discount for ${product.name}.`);
      }
    }

    const lineTotalCents = computedLineTotalCents;
    const retailPriceCents = item.retail_price ? cents(item.retail_price) : null;

    totalCents += lineTotalCents;

    processed.push({
      product_id: productId,
      product_name: product.name,
      manufacturer: validator.escape(String(item.manufacturer || '')).trim(),
      strength: validator.escape(String(item.strength || '')).trim(),
      dosage_form: validator.escape(String(item.dosage_form || '')).trim(),
      batch_number: validator.escape(batchNumber),
      expiry_date: validator.escape(expiryDate),
      quantity,
      purchase_unit: purchaseUnit,
      units_per_pack: unitsPerPack,
      bonus_quantity: bonusQuantity,
      base_quantity: baseQuantity,
      unit_cost_cents: unitCostCents,
      discount_cents: discountCents,
      discount_percent: discountPercent,
      tax_cents: taxCents,
      line_total_cents: lineTotalCents,
      total_cost_cents: lineTotalCents,
      retail_price_cents: retailPriceCents
    });
  }

  return { items: processed, totalCents };
}

// POST create purchase (Draft or Immediate Post)
app.post('/', (req, res) => {
  try {
    const body = req.body;
    const supplierIdVal = supplierId(body.supplier_id);
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierIdVal);
    if (!supplier) return res.status(404).json({ error: 'Supplier not found.' });

    const invoiceNo = validator.escape(String(body.invoice_no || '')).trim();
    if (!invoiceNo) return res.status(400).json({ error: 'Supplier invoice number is required.' });

    // Duplicate check for supplier invoice
    const duplicate = db.prepare('SELECT id FROM purchases WHERE supplier_id = ? AND LOWER(invoice_no) = LOWER(?)').get(supplierIdVal, invoiceNo);
    if (duplicate) {
      return res.status(409).json({ error: 'Duplicate invoice', message: `Invoice ${invoiceNo} already exists for this supplier.` });
    }

    const invoiceDate = isoDate(body.invoice_date || moment().utcOffset(300).format('YYYY-MM-DD'), 'Invoice date');
    const purchaseDate = new Date().toISOString();
    const dueDate = body.due_date ? isoDate(body.due_date, 'Due date') : null;
    const notes = validator.escape(String(body.notes || '')).trim();
    const isReceiveNow = body.status === 'received' || body.receiving_mode === 'received';
    const userId = req.authUser ? req.authUser._id : null;

    const { items, totalCents } = processItems(body.items);

    const initialPaidAmount = body.paid_amount ? cents(body.paid_amount) : 0;
    if (initialPaidAmount > totalCents) {
      return res.status(400).json({ error: 'Paid amount cannot exceed total purchase amount.' });
    }

    const selectedPaymentMethod = paymentMethod(body.payment_method);

    const resultPurchaseId = transaction(() => {
      // 1. Insert purchase header
      const insertPurchase = db.prepare(`
        INSERT INTO purchases(
          invoice_no, supplier_id, invoice_date, purchase_date, receiving_date, due_date,
          purchase_status, payment_status, total_cents, paid_cents, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const purchaseStatus = isReceiveNow ? 'received' : 'draft';
      const paymentStatus = initialPaidAmount === 0 ? 'unpaid' : (initialPaidAmount === totalCents ? 'paid' : 'partially_paid');
      const receivingDate = isReceiveNow ? new Date().toISOString() : null;

      const pRes = insertPurchase.run(
        invoiceNo, supplierIdVal, invoiceDate, purchaseDate, receivingDate, dueDate,
        purchaseStatus, paymentStatus, totalCents, initialPaidAmount, notes, userId
      );
      const newPurchaseId = Number(pRes.lastInsertRowid);

      // 2. Insert items
      const insertItem = db.prepare(`
        INSERT INTO purchase_items(
          purchase_id, product_id, product_name, manufacturer, strength, dosage_form,
          batch_number, expiry_date, quantity, purchase_unit, units_per_pack, bonus_quantity,
          unit_cost_cents, discount_cents, discount_percent, tax_cents, line_total_cents, retail_price_cents,
          base_quantity, total_cost_cents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const it of items) {
        insertItem.run(
          newPurchaseId, it.product_id, it.product_name, it.manufacturer, it.strength, it.dosage_form,
          it.batch_number, it.expiry_date, it.quantity, it.purchase_unit, it.units_per_pack, it.bonus_quantity,
          it.unit_cost_cents, it.discount_cents, it.discount_percent || 0, it.tax_cents, it.line_total_cents, it.retail_price_cents,
          it.base_quantity != null ? it.base_quantity : ((it.quantity + (it.bonus_quantity || 0)) * (it.units_per_pack || 1)),
          it.total_cost_cents != null ? it.total_cost_cents : it.line_total_cents
        );
      }

      // 3. If posting/receiving now, atomically update inventory and accounting
      if (isReceiveNow) {
        receivePurchaseStockAndPost({
          purchaseId: newPurchaseId,
          supplierId: supplierIdVal,
          supplierName: supplier.name,
          invoiceNo,
          invoiceDate,
          items,
          totalCents,
          initialPaidAmount,
          paymentMethod: selectedPaymentMethod,
          userId
        });
      }

      audit(userId, 'CREATE_PURCHASE', 'purchase', newPurchaseId, {
        supplier_id: supplierIdVal,
        invoice_no: invoiceNo,
        status: purchaseStatus,
        total: pkr(totalCents)
      });

      return newPurchaseId;
    });

    res.status(201).json({ id: resultPurchaseId, message: isReceiveNow ? 'Purchase received and posted successfully.' : 'Purchase draft saved successfully.' });
  } catch (error) {
    console.error('Error creating purchase:', error);
    res.status(error.message.includes('Duplicate') ? 409 : 400).json({ error: error.message });
  }
});

// POST receive and post a draft purchase
app.post('/:id/receive', (req, res) => {
  try {
    const id = purchaseId(req.params.id);
    const purchase = db.prepare('SELECT * FROM purchases WHERE id = ?').get(id);
    if (!purchase) return res.status(404).json({ error: 'Purchase not found.' });

    if (purchase.purchase_status === 'received') {
      return res.status(409).json({ error: 'Purchase has already been received into stock.' });
    }
    if (purchase.purchase_status === 'cancelled') {
      return res.status(400).json({ error: 'Cancelled purchase cannot be received.' });
    }

    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(purchase.supplier_id);
    const items = db.prepare('SELECT * FROM purchase_items WHERE purchase_id = ?').all(id);
    if (items.length === 0) return res.status(400).json({ error: 'Purchase has no items to receive.' });

    const body = req.body || {};
    const paidAmount = body.paid_amount ? cents(body.paid_amount) : Number(purchase.paid_cents || 0);
    if (paidAmount < 0 || paidAmount > Number(purchase.total_cents)) {
      return res.status(400).json({ error: 'Paid amount must be between zero and the purchase total.' });
    }
    const selectedPaymentMethod = paymentMethod(body.payment_method);
    const userId = req.authUser ? req.authUser._id : null;

    transaction(() => {
      const receivingDate = new Date().toISOString();
      const paymentStatus = paidAmount === 0 ? 'unpaid' : (paidAmount >= purchase.total_cents ? 'paid' : 'partially_paid');

      db.prepare(`
        UPDATE purchases
        SET purchase_status = 'received', receiving_date = ?, paid_cents = ?, payment_status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(receivingDate, paidAmount, paymentStatus, id);

      receivePurchaseStockAndPost({
        purchaseId: id,
        supplierId: purchase.supplier_id,
        supplierName: supplier.name,
        invoiceNo: purchase.invoice_no,
        invoiceDate: purchase.invoice_date,
        items,
        totalCents: purchase.total_cents,
        initialPaidAmount: paidAmount,
        paymentMethod: selectedPaymentMethod,
        userId
      });

      audit(userId, 'RECEIVE_PURCHASE', 'purchase', id, {
        supplier_id: purchase.supplier_id,
        invoice_no: purchase.invoice_no,
        total: pkr(purchase.total_cents)
      });
    });

    res.json({ message: 'Purchase received into stock and posted to ledger successfully.' });
  } catch (error) {
    console.error('Error receiving purchase:', error);
    res.status(400).json({ error: error.message });
  }
});

/**
 * Internal helper to atomically update inventory batches, overall stock, and accounting entries.
 * Must be called inside transaction().
 */
function getBatchTouchStatus(batchId, purchaseId) {
  if (!batchId) return { touched: false, reasons: [] };

  const batch = db.prepare('SELECT * FROM inventory_batches WHERE id = ?').get(batchId);
  if (!batch) return { touched: false, reasons: [] };

  const reasons = [];

  // 1. costed_units > 0
  if (Number(batch.costed_units || 0) > 0) {
    reasons.push(`${batch.costed_units} base units have already been sold/costed`);
  }

  // 2. quantity_available != initial_quantity
  if (Number(batch.quantity_available) !== Number(batch.initial_quantity)) {
    reasons.push(`available quantity (${batch.quantity_available}) differs from initial (${batch.initial_quantity})`);
  }

  // 3. sale_batch_cogs references batch
  const cogs = db.prepare('SELECT COALESCE(SUM(quantity), 0) AS sold_qty FROM sale_batch_cogs WHERE batch_id = ?').get(batchId);
  if (cogs && cogs.sold_qty > 0) {
    if (!reasons.some(r => r.includes('sold'))) {
      reasons.push(`${cogs.sold_qty} units recorded in sales COGS`);
    }
  }

  // 4. purchase_returns references batch
  const pret = db.prepare('SELECT COALESCE(SUM(quantity), 0) AS ret_qty FROM purchase_returns WHERE batch_id = ?').get(batchId);
  if (pret && pret.ret_qty > 0) {
    reasons.push(`${pret.ret_qty} units returned to supplier`);
  }

  // 5. stock_movements other than initial receipt
  const refPrefix = `PUR-${purchaseId}`;
  const movements = db.prepare(`
    SELECT movement_type, quantity
    FROM stock_movements
    WHERE batch_id = ? AND NOT (movement_type = 'PURCHASE_RECEIPT' AND reference_id = ?)
  `).all(batchId, refPrefix);
  if (movements.length > 0) {
    const moveTypes = [...new Set(movements.map(m => m.movement_type))].join(', ');
    reasons.push(`stock adjustments/movements recorded (${moveTypes})`);
  }

  // 6. sales_returns restocked into batch
  const sret = db.prepare('SELECT COUNT(*) AS count FROM sales_returns WHERE batch_id = ? AND return_to_stock = 1').get(batchId);
  if (sret && sret.count > 0) {
    reasons.push(`customer return restocked into batch`);
  }

  return {
    touched: reasons.length > 0,
    reasons,
    batch
  };
}

// PUT edit existing purchase (Owner Only)
app.put('/:id', (req, res) => {
  try {
    // P1: Only store owner may edit purchases
    if (!req.authUser || !isOwner(req.authUser)) {
      return res.status(403).json({ error: 'Permission denied', message: 'Only the store owner can edit purchases.' });
    }

    const id = purchaseId(req.params.id);
    const purchase = db.prepare('SELECT * FROM purchases WHERE id = ?').get(id);
    if (!purchase) return res.status(404).json({ error: 'Purchase invoice not found.' });

    if (purchase.purchase_status === 'cancelled') {
      return res.status(400).json({ error: 'Cancelled purchases cannot be edited.' });
    }

    // P5: Concurrency / optimistic locking check
    if (req.body.updated_at && purchase.updated_at !== req.body.updated_at) {
      return res.status(409).json({ error: 'Concurrent edit detected', message: 'This purchase was modified by another process. Please reload and try again.' });
    }

    const body = req.body;
    const newSupplierId = supplierId(body.supplier_id);
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(newSupplierId);
    if (!supplier) return res.status(404).json({ error: 'Supplier not found.' });

    const invoiceNo = validator.escape(String(body.invoice_no || purchase.invoice_no)).trim();
    if (!invoiceNo) return res.status(400).json({ error: 'Supplier invoice number is required.' });

    // Check duplicate invoice for this supplier (excluding this purchase)
    const duplicate = db.prepare('SELECT id FROM purchases WHERE supplier_id = ? AND LOWER(invoice_no) = LOWER(?) AND id != ?').get(newSupplierId, invoiceNo, id);
    if (duplicate) {
      return res.status(409).json({ error: 'Duplicate invoice', message: `Invoice ${invoiceNo} already exists for this supplier.` });
    }

    const invoiceDate = isoDate(body.invoice_date || purchase.invoice_date, 'Invoice date');
    const dueDate = body.due_date ? isoDate(body.due_date, 'Due date') : null;
    const notes = validator.escape(String(body.notes != null ? body.notes : purchase.notes || '')).trim();
    const userId = req.authUser ? (req.authUser._id || req.authUser.id) : 1;

    // Process new items
    const { items: newItems, totalCents: newTotalCents } = processItems(body.items);

    // P4: Payment excess rule
    const paidCents = Number(purchase.paid_cents || 0);
    if (newTotalCents < paidCents) {
      return res.status(409).json({
        error: 'Payment excess',
        message: `Revised purchase total (${pkr(newTotalCents)}) cannot be less than the amount already paid towards this invoice (${pkr(paidCents)}). To lower the bill, please refund the supplier payment first or adjust the line quantities/costs.`
      });
    }

    const existingItems = db.prepare('SELECT * FROM purchase_items WHERE purchase_id = ?').all(id);
    const existingBatches = db.prepare('SELECT * FROM inventory_batches WHERE purchase_id = ?').all(id);

    // Helper to find existing batch for an existing item
    const findBatchForItem = (it) => {
      return existingBatches.find(b => b.product_id === it.product_id && b.batch_number === it.batch_number && b.expiry_date === it.expiry_date) ||
             existingBatches.find(b => b.product_id === it.product_id && b.batch_number === it.batch_number) ||
             existingBatches.find(b => b.product_id === it.product_id);
    };

    // P3: Supplier change and stock posting mode edit gate
    const isSupplierChanging = newSupplierId !== purchase.supplier_id;
    const newStatus = body.status || purchase.purchase_status;
    const isStatusChanging = newStatus !== purchase.purchase_status;
    if (purchase.purchase_status === 'received' && (isSupplierChanging || isStatusChanging)) {
      const hasPaymentAlloc = purchase.paid_cents > 0 || Boolean(db.prepare("SELECT 1 FROM payment_allocations WHERE invoice_type = 'purchase' AND invoice_id = ? LIMIT 1").get(String(id)));
      const anyTouched = existingBatches.some(b => getBatchTouchStatus(b.id, id).touched);
      if (hasPaymentAlloc || anyTouched) {
        return res.status(409).json({
          error: 'Cannot change supplier or receiving status',
          message: 'Supplier and status cannot be changed because stock has already been consumed or payments have been allocated to this purchase.'
        });
      }
    }

    // P3: Dangerous-edit gate for touched batches
    if (purchase.purchase_status === 'received') {
      // 1. Check each existing item
      for (const oldItem of existingItems) {
        const batch = findBatchForItem(oldItem);
        const touchInfo = batch ? getBatchTouchStatus(batch.id, id) : { touched: false, reasons: [] };

        // Check if oldItem is present in newItems (by line id, or by product & batch, or single-line match)
        const matchingNewItem = newItems.find((ni, idx) => {
          const bi = body.items && body.items[idx];
          return (bi && bi.id && Number(bi.id) === oldItem.id) ||
                 (ni.product_id === oldItem.product_id && ni.batch_number === oldItem.batch_number) ||
                 (existingItems.length === 1 && newItems.length === 1 && ni.product_id === oldItem.product_id);
        });

        if (!matchingNewItem) {
          // Line was deleted/omitted
          if (touchInfo.touched) {
            return res.status(409).json({
              error: 'Cannot delete touched line',
              message: `Cannot delete line for ${oldItem.product_name} (Batch ${oldItem.batch_number}) because stock has already been consumed or returned (${touchInfo.reasons.join(', ')}). Please process a Purchase Return instead.`
            });
          }
        } else if (touchInfo.touched) {
          // Line is retained, but its batch is touched: verify no dangerous field changed
          const isDangerous = (
            matchingNewItem.quantity !== oldItem.quantity ||
            (matchingNewItem.bonus_quantity || 0) !== (oldItem.bonus_quantity || 0) ||
            matchingNewItem.units_per_pack !== oldItem.units_per_pack ||
            matchingNewItem.unit_cost_cents !== oldItem.unit_cost_cents ||
            Math.abs((matchingNewItem.discount_percent || 0) - (oldItem.discount_percent || 0)) > 0.001 ||
            matchingNewItem.product_id !== oldItem.product_id
          );
          if (isDangerous) {
            return res.status(409).json({
              error: 'Cannot modify touched batch',
              message: `Cannot modify quantity, cost or medicine for ${oldItem.product_name} (Batch ${oldItem.batch_number}): ${touchInfo.reasons.join(', ')}. Safe fields (batch number, expiry, invoice number, notes, due date) can be updated, or process a Purchase Return and enter a new purchase.`
            });
          }
        }
      }
    }

    // Prepare audit changes tracking
    const auditDetails = {
      purchase_id: id,
      invoice_no: invoiceNo,
      header_changes: {},
      line_changes: [],
      old_total_cents: purchase.total_cents,
      new_total_cents: newTotalCents,
      total_money_delta_cents: newTotalCents - Number(purchase.total_cents),
      total_stock_delta: 0
    };

    if (purchase.invoice_no !== invoiceNo) auditDetails.header_changes.invoice_no = { old: purchase.invoice_no, new: invoiceNo };
    if (purchase.supplier_id !== newSupplierId) auditDetails.header_changes.supplier_id = { old: purchase.supplier_id, new: newSupplierId };
    if (purchase.invoice_date !== invoiceDate) auditDetails.header_changes.invoice_date = { old: purchase.invoice_date, new: invoiceDate };
    if (purchase.due_date !== dueDate) auditDetails.header_changes.due_date = { old: purchase.due_date, new: dueDate };
    if (purchase.notes !== notes) auditDetails.header_changes.notes = { old: purchase.notes, new: notes };

    // ATOMIC TRANSACTION EXECUTION
    transaction(() => {
      let totalStockDelta = 0;
      const todayIso = new Date().toISOString();

      if (purchase.purchase_status === 'received') {
        const oldTotalCents = Number(purchase.total_cents);

        const isFinancialOrStockChange = (
          newTotalCents !== oldTotalCents ||
          newSupplierId !== purchase.supplier_id ||
          newItems.length !== existingItems.length ||
          newItems.some((ni, idx) => {
            const oi = existingItems[idx];
            if (!oi) return true;
            if (ni.product_id !== oi.product_id) return true;
            if (ni.line_total_cents !== Number(oi.line_total_cents)) return true;
            const newBase = ni.base_quantity != null ? Number(ni.base_quantity) : ((ni.quantity + (ni.bonus_quantity || 0)) * (ni.units_per_pack || 1));
            const oldBase = oi.base_quantity != null ? Number(oi.base_quantity) : ((oi.quantity + (oi.bonus_quantity || 0)) * (oi.units_per_pack || 1));
            return newBase !== oldBase;
          })
        );

        if (isFinancialOrStockChange) {
          // P4: Reverse old journal entry and post new journal entry dated TODAY
          // Reversal of old effect
          postJournalEntry({
            entryDate: todayIso,
            referenceType: 'PURCHASE_EDIT_REV',
            referenceId: `PUR-${id}`,
            description: `Reversal of Inv #${purchase.invoice_no} (Edit Purchase #${id})`,
            userId,
            lines: [
              {
                accountId: 2010, // Accounts Payable
                debitCents: oldTotalCents,
                creditCents: 0,
                partyType: 'supplier',
                partyId: purchase.supplier_id,
                lineDescription: `Reversal AP for Inv #${purchase.invoice_no}`
              },
              {
                accountId: 1200, // Merchandise Inventory
                debitCents: 0,
                creditCents: oldTotalCents,
                lineDescription: `Reversal inventory receipt for Inv #${purchase.invoice_no}`
              }
            ]
          });

          // New effect
          postJournalEntry({
            entryDate: todayIso,
            referenceType: 'PURCHASE_EDIT',
            referenceId: `PUR-${id}`,
            description: `Revised purchase Inv #${invoiceNo} (Edit Purchase #${id})`,
            userId,
            lines: [
              {
                accountId: 1200, // Merchandise Inventory
                debitCents: newTotalCents,
                creditCents: 0,
                lineDescription: `Revised inventory receipt Inv #${invoiceNo}`
              },
              {
                accountId: 2010, // Accounts Payable
                debitCents: 0,
                creditCents: newTotalCents,
                partyType: 'supplier',
                partyId: newSupplierId,
                lineDescription: `Revised AP for Inv #${invoiceNo}`
              }
            ]
          });
        }

        // Track handled items
        const handledOldItemIds = new Set();

        for (let idx = 0; idx < newItems.length; idx++) {
          const newItem = newItems[idx];
          const bi = body.items && body.items[idx];

          // Find matching old item
          const matchingOldItem = existingItems.find(oi =>
            !handledOldItemIds.has(oi.id) &&
            ((bi && bi.id && Number(bi.id) === oi.id) ||
             (oi.product_id === newItem.product_id && oi.batch_number === newItem.batch_number) ||
             (existingItems.length === 1 && newItems.length === 1 && oi.product_id === newItem.product_id))
          );

          if (matchingOldItem) {
            handledOldItemIds.add(matchingOldItem.id);
            const batch = findBatchForItem(matchingOldItem);
            const touchInfo = batch ? getBatchTouchStatus(batch.id, id) : { touched: false, reasons: [] };

            const oldBaseQty = matchingOldItem.base_quantity != null ? Number(matchingOldItem.base_quantity) : ((matchingOldItem.quantity + (matchingOldItem.bonus_quantity || 0)) * (matchingOldItem.units_per_pack || 1));
            const newBaseQty = newItem.base_quantity != null ? Number(newItem.base_quantity) : ((newItem.quantity + (newItem.bonus_quantity || 0)) * (newItem.units_per_pack || 1));
            const lineStockDelta = newBaseQty - oldBaseQty;
            totalStockDelta += lineStockDelta;

            const lineDiff = {
              item_id: matchingOldItem.id,
              product_name: newItem.product_name,
              stock_delta: lineStockDelta,
              money_delta_cents: newItem.line_total_cents - Number(matchingOldItem.line_total_cents)
            };
            if (matchingOldItem.batch_number !== newItem.batch_number) lineDiff.batch_number = { old: matchingOldItem.batch_number, new: newItem.batch_number };
            if (matchingOldItem.expiry_date !== newItem.expiry_date) lineDiff.expiry_date = { old: matchingOldItem.expiry_date, new: newItem.expiry_date };
            if (matchingOldItem.quantity !== newItem.quantity) lineDiff.quantity = { old: matchingOldItem.quantity, new: newItem.quantity };
            if (matchingOldItem.unit_cost_cents !== newItem.unit_cost_cents) lineDiff.unit_cost_cents = { old: matchingOldItem.unit_cost_cents, new: newItem.unit_cost_cents };
            if (matchingOldItem.discount_percent !== newItem.discount_percent) lineDiff.discount_percent = { old: matchingOldItem.discount_percent, new: newItem.discount_percent };
            auditDetails.line_changes.push(lineDiff);

            if (touchInfo.touched) {
              // Only safe fields updated in batch & item
              db.prepare('UPDATE inventory_batches SET batch_number = ?, expiry_date = ? WHERE id = ?')
                .run(newItem.batch_number, newItem.expiry_date, batch.id);
              db.prepare('UPDATE purchase_items SET batch_number = ?, expiry_date = ? WHERE id = ?')
                .run(newItem.batch_number, newItem.expiry_date, matchingOldItem.id);
            } else {
              // Untouched batch: in-place update of all fields
              const effectiveCostCents = newBaseQty > 0 ? Math.round(newItem.line_total_cents / newBaseQty) : newItem.unit_cost_cents;

              if (batch) {
                db.prepare(`
                  UPDATE inventory_batches
                  SET batch_number = ?, expiry_date = ?, initial_quantity = ?, quantity_available = ?,
                      unit_cost_cents = ?, total_cost_cents = ?, cumulative_cost_cents = 0, costed_units = 0,
                      product_id = ?
                  WHERE id = ?
                `).run(
                  newItem.batch_number, newItem.expiry_date, newBaseQty, newBaseQty,
                  effectiveCostCents, newItem.line_total_cents, newItem.product_id, batch.id
                );
              }

              // Update inventory quantity by lineStockDelta
              if (lineStockDelta !== 0) {
                db.prepare('UPDATE inventory SET quantity = quantity + ? WHERE product_id = ?').run(lineStockDelta, newItem.product_id);
                const curStock = db.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(newItem.product_id).quantity;
                db.prepare(`
                  INSERT INTO stock_movements(product_id, batch_id, movement_type, quantity, balance_after, reference_id, user_id, notes)
                  VALUES (?, ?, 'ADJUSTMENT', ?, ?, ?, ?, ?)
                `).run(newItem.product_id, batch ? batch.id : null, lineStockDelta, curStock, `PUR-${id}`, userId, `Purchase edit quantity adjustment`);
              }

              // Update purchase_items in place
              db.prepare(`
                UPDATE purchase_items
                SET product_id = ?, product_name = ?, manufacturer = ?, strength = ?, dosage_form = ?,
                    batch_number = ?, expiry_date = ?, quantity = ?, purchase_unit = ?, units_per_pack = ?,
                    bonus_quantity = ?, unit_cost_cents = ?, discount_cents = ?, discount_percent = ?,
                    tax_cents = ?, line_total_cents = ?, retail_price_cents = ?, base_quantity = ?,
                    total_cost_cents = ?
                WHERE id = ?
              `).run(
                newItem.product_id, newItem.product_name, newItem.manufacturer, newItem.strength, newItem.dosage_form,
                newItem.batch_number, newItem.expiry_date, newItem.quantity, newItem.purchase_unit, newItem.units_per_pack,
                newItem.bonus_quantity, newItem.unit_cost_cents, newItem.discount_cents, newItem.discount_percent,
                newItem.tax_cents, newItem.line_total_cents, newItem.retail_price_cents, newBaseQty,
                newItem.line_total_cents, matchingOldItem.id
              );
            }
          } else {
            // Newly added line in received purchase
            const unitsPerPack = Number(newItem.units_per_pack || 1);
            const totalPacks = newItem.quantity + (newItem.bonus_quantity || 0);
            const totalBaseQty = newItem.base_quantity != null ? Number(newItem.base_quantity) : (totalPacks * unitsPerPack);
            const lineTotalCents = Number(newItem.line_total_cents != null ? newItem.line_total_cents : newItem.total_cost_cents || 0);
            const effectiveCostCents = totalBaseQty > 0 ? Math.round(lineTotalCents / totalBaseQty) : (newItem.unit_cost_cents || 0);

            totalStockDelta += totalBaseQty;

            // Insert new batch
            const batchRes = db.prepare(`
              INSERT INTO inventory_batches(
                product_id, supplier_id, purchase_id, batch_number, expiry_date,
                initial_quantity, quantity_available, unit_cost_cents, total_cost_cents,
                cumulative_cost_cents, costed_units, cost_known, received_date
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1, ?)
            `).run(
              newItem.product_id, newSupplierId, id, newItem.batch_number, newItem.expiry_date,
              totalBaseQty, totalBaseQty, effectiveCostCents, lineTotalCents, todayIso
            );
            const newBatchId = Number(batchRes.lastInsertRowid);

            // Update inventory
            db.prepare('UPDATE inventory SET quantity = quantity + ? WHERE product_id = ?').run(totalBaseQty, newItem.product_id);
            const curStock = db.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(newItem.product_id).quantity;

            // Record stock movement
            db.prepare(`
              INSERT INTO stock_movements(product_id, batch_id, movement_type, quantity, balance_after, reference_id, user_id, notes)
              VALUES (?, ?, 'PURCHASE_RECEIPT', ?, ?, ?, ?, ?)
            `).run(newItem.product_id, newBatchId, totalBaseQty, curStock, `PUR-${id}`, userId, `Added line on purchase edit Inv #${invoiceNo}`);

            // Insert new purchase_item
            db.prepare(`
              INSERT INTO purchase_items(
                purchase_id, product_id, product_name, manufacturer, strength, dosage_form,
                batch_number, expiry_date, quantity, purchase_unit, units_per_pack, bonus_quantity,
                unit_cost_cents, discount_cents, discount_percent, tax_cents, line_total_cents, retail_price_cents,
                base_quantity, total_cost_cents
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              id, newItem.product_id, newItem.product_name, newItem.manufacturer, newItem.strength, newItem.dosage_form,
              newItem.batch_number, newItem.expiry_date, newItem.quantity, newItem.purchase_unit, newItem.units_per_pack, newItem.bonus_quantity,
              newItem.unit_cost_cents, newItem.discount_cents, newItem.discount_percent || 0, newItem.tax_cents, newItem.line_total_cents, newItem.retail_price_cents,
              totalBaseQty, lineTotalCents
            );

            auditDetails.line_changes.push({
              action: 'ADD_LINE',
              product_name: newItem.product_name,
              stock_delta: totalBaseQty,
              money_delta_cents: lineTotalCents
            });
          }
        }

        // Handle deleted lines (untouched only)
        for (const oldItem of existingItems) {
          if (!handledOldItemIds.has(oldItem.id)) {
            const batch = findBatchForItem(oldItem);
            const oldBaseQty = oldItem.base_quantity != null ? Number(oldItem.base_quantity) : ((oldItem.quantity + (oldItem.bonus_quantity || 0)) * (oldItem.units_per_pack || 1));
            totalStockDelta -= oldBaseQty;

            if (batch) {
              db.prepare('DELETE FROM inventory_batches WHERE id = ?').run(batch.id);
            }
            db.prepare('UPDATE inventory SET quantity = MAX(0, quantity - ?) WHERE product_id = ?').run(oldBaseQty, oldItem.product_id);
            const curStock = db.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(oldItem.product_id).quantity;

            db.prepare(`
              INSERT INTO stock_movements(product_id, batch_id, movement_type, quantity, balance_after, reference_id, user_id, notes)
              VALUES (?, ?, 'ADJUSTMENT', ?, ?, ?, ?, ?)
            `).run(oldItem.product_id, batch ? batch.id : null, -oldBaseQty, curStock, `PUR-${id}`, userId, `Removed line on purchase edit`);

            db.prepare('DELETE FROM purchase_items WHERE id = ?').run(oldItem.id);

            auditDetails.line_changes.push({
              action: 'REMOVE_LINE',
              product_name: oldItem.product_name,
              stock_delta: -oldBaseQty,
              money_delta_cents: -Number(oldItem.line_total_cents)
            });
          }
        }
      } else {
        // DRAFT PURCHASE: update lines in place with no stock or ledger effects
        const handledOldItemIds = new Set();
        for (const newItem of newItems) {
          const matchingOldItem = existingItems.find(oi => !handledOldItemIds.has(oi.id) && oi.product_id === newItem.product_id && oi.batch_number === newItem.batch_number) ||
                                  existingItems.find(oi => !handledOldItemIds.has(oi.id) && oi.product_id === newItem.product_id);
          const totalPacks = newItem.quantity + (newItem.bonus_quantity || 0);
          const totalBaseQty = newItem.base_quantity != null ? Number(newItem.base_quantity) : (totalPacks * (newItem.units_per_pack || 1));

          if (matchingOldItem) {
            handledOldItemIds.add(matchingOldItem.id);
            db.prepare(`
              UPDATE purchase_items
              SET product_id = ?, product_name = ?, manufacturer = ?, strength = ?, dosage_form = ?,
                  batch_number = ?, expiry_date = ?, quantity = ?, purchase_unit = ?, units_per_pack = ?,
                  bonus_quantity = ?, unit_cost_cents = ?, discount_cents = ?, discount_percent = ?,
                  tax_cents = ?, line_total_cents = ?, retail_price_cents = ?, base_quantity = ?,
                  total_cost_cents = ?
              WHERE id = ?
            `).run(
              newItem.product_id, newItem.product_name, newItem.manufacturer, newItem.strength, newItem.dosage_form,
              newItem.batch_number, newItem.expiry_date, newItem.quantity, newItem.purchase_unit, newItem.units_per_pack,
              newItem.bonus_quantity, newItem.unit_cost_cents, newItem.discount_cents, newItem.discount_percent,
              newItem.tax_cents, newItem.line_total_cents, newItem.retail_price_cents, totalBaseQty,
              newItem.line_total_cents, matchingOldItem.id
            );
          } else {
            db.prepare(`
              INSERT INTO purchase_items(
                purchase_id, product_id, product_name, manufacturer, strength, dosage_form,
                batch_number, expiry_date, quantity, purchase_unit, units_per_pack, bonus_quantity,
                unit_cost_cents, discount_cents, discount_percent, tax_cents, line_total_cents, retail_price_cents,
                base_quantity, total_cost_cents
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              id, newItem.product_id, newItem.product_name, newItem.manufacturer, newItem.strength, newItem.dosage_form,
              newItem.batch_number, newItem.expiry_date, newItem.quantity, newItem.purchase_unit, newItem.units_per_pack, newItem.bonus_quantity,
              newItem.unit_cost_cents, newItem.discount_cents, newItem.discount_percent || 0, newItem.tax_cents, newItem.line_total_cents, newItem.retail_price_cents,
              totalBaseQty, newItem.line_total_cents
            );
          }
        }
        for (const oldItem of existingItems) {
          if (!handledOldItemIds.has(oldItem.id)) {
            db.prepare('DELETE FROM purchase_items WHERE id = ?').run(oldItem.id);
          }
        }
      }

      auditDetails.total_stock_delta = totalStockDelta;

      // Update purchase header
      let newPaymentStatus = 'unpaid';
      if (paidCents >= newTotalCents) newPaymentStatus = 'paid';
      else if (paidCents > 0) newPaymentStatus = 'partially_paid';

      db.prepare(`
        UPDATE purchases
        SET supplier_id = ?, invoice_no = ?, invoice_date = ?, due_date = ?,
            total_cents = ?, payment_status = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(newSupplierId, invoiceNo, invoiceDate, dueDate, newTotalCents, newPaymentStatus, notes, id);

      // P6: Audit log entry
      audit(userId, 'EDIT_PURCHASE', 'purchase', id, auditDetails);
    });

    res.json({ message: 'Purchase updated successfully.' });
  } catch (error) {
    console.error('Error updating purchase:', error);
    res.status(error.message && error.message.includes('Duplicate') ? 409 : 400).json({ error: error.message });
  }
});

function receivePurchaseStockAndPost({ purchaseId, supplierId, supplierName, invoiceNo, invoiceDate, items, totalCents, initialPaidAmount, paymentMethod, userId }) {
  const receivingDate = new Date().toISOString();

  // 1. Process each item into inventory batches and overall inventory
  for (const item of items) {
    const unitsPerPack = Number(item.units_per_pack || 1);
    const totalPacks = item.quantity + (item.bonus_quantity || 0);
    const totalBaseQty = item.base_quantity != null ? Number(item.base_quantity) : (totalPacks * unitsPerPack);
    const lineTotalCents = Number(item.line_total_cents != null ? item.line_total_cents : item.total_cost_cents || 0);
    const effectiveCostCents = totalBaseQty > 0 ? Math.round(lineTotalCents / totalBaseQty) : (item.unit_cost_cents || 0);

    // Check if batch already exists for this product & batch number & expiry
    const existingBatch = db.prepare(`
      SELECT * FROM inventory_batches
      WHERE product_id = ? AND batch_number = ? AND expiry_date = ?
    `).get(item.product_id, item.batch_number, item.expiry_date);

    let batchId;
    if (existingBatch) {
      batchId = existingBatch.id;
      db.prepare(`
        UPDATE inventory_batches
        SET quantity_available = quantity_available + ?,
            initial_quantity = initial_quantity + ?,
            total_cost_cents = COALESCE(total_cost_cents, 0) + ?,
            unit_cost_cents = ?,
            cost_known = 1
        WHERE id = ?
      `).run(totalBaseQty, totalBaseQty, lineTotalCents, effectiveCostCents, batchId);
    } else {
      const batchRes = db.prepare(`
        INSERT INTO inventory_batches(
          product_id, supplier_id, purchase_id, batch_number, expiry_date,
          initial_quantity, quantity_available, unit_cost_cents, total_cost_cents,
          cumulative_cost_cents, costed_units, cost_known, received_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1, ?)
      `).run(
        item.product_id, supplierId, purchaseId, item.batch_number, item.expiry_date,
        totalBaseQty, totalBaseQty, effectiveCostCents, lineTotalCents, receivingDate
      );
      batchId = Number(batchRes.lastInsertRowid);
    }

    // Update overall inventory quantity in base units
    db.prepare('UPDATE inventory SET quantity = quantity + ? WHERE product_id = ?').run(totalBaseQty, item.product_id);

    // Get current total inventory for stock movement balance
    const currentStock = db.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(item.product_id).quantity;

    // Record stock movement
    db.prepare(`
      INSERT INTO stock_movements(product_id, batch_id, movement_type, quantity, balance_after, reference_id, user_id, notes)
      VALUES (?, ?, 'PURCHASE_RECEIPT', ?, ?, ?, ?, ?)
    `).run(
      item.product_id, batchId, totalBaseQty, currentStock, `PUR-${purchaseId}`, userId,
      `Received batch ${item.batch_number} from invoice ${invoiceNo}`
    );

    // Product expiry is retained for the legacy POS validation. Batches remain the
    // authoritative FEFO records, while a blank quick-added product receives its
    // first valid batch expiry here.
    const productRecord = db.prepare('SELECT expiration_date FROM products WHERE id = ?').get(item.product_id);
    if (productRecord && !String(productRecord.expiration_date || '').trim()) {
      const legacyExpiry = moment(item.expiry_date, ['YYYY-MM-DD', 'DD-MMM-YYYY'], true).format('DD-MMM-YYYY');
      db.prepare('UPDATE products SET expiration_date = ? WHERE id = ?').run(legacyExpiry, item.product_id);
    }

    // If retail price was provided, update the product record.
    if (item.retail_price_cents != null && item.retail_price_cents > 0) {
      db.prepare('UPDATE products SET price_cents = ? WHERE id = ?').run(item.retail_price_cents, item.product_id);
    }
  }

  // 2. Post Accounting Double Entry:
  // Debit: Merchandise Inventory (1200) for total purchase cost
  // Credit: Accounts Payable (2010), party_type='supplier', party_id=supplierId
  postJournalEntry({
    entryDate: receivingDate,
    referenceType: 'PURCHASE',
    referenceId: `PUR-${purchaseId}`,
    description: `Purchase received: Inv ${invoiceNo} from ${supplierName}`,
    userId,
    lines: [
      {
        accountId: 1200, // Merchandise Inventory
        debitCents: totalCents,
        creditCents: 0,
        lineDescription: `Inventory receipt Inv #${invoiceNo}`
      },
      {
        accountId: 2010, // Accounts Payable
        debitCents: 0,
        creditCents: totalCents,
        partyType: 'supplier',
        partyId: supplierId,
        lineDescription: `Payable for Inv #${invoiceNo}`
      }
    ]
  });

  // 3. If immediate payment was made:
  if (initialPaidAmount > 0) {
    const paymentNumber = `PAY-PUR-${purchaseId}`;
    const insertPayment = db.prepare(`
      INSERT INTO payments(payment_number, party_type, party_id, payment_date, amount_cents, payment_method, reference_number, notes, user_id)
      VALUES (?, 'supplier', ?, ?, ?, ?, ?, ?, ?)
    `);
    const payRes = insertPayment.run(
      paymentNumber, String(supplierId), receivingDate, initialPaidAmount, paymentMethod,
      invoiceNo, `Immediate payment at purchase receipt for Inv #${invoiceNo}`, userId
    );
    const paymentId = Number(payRes.lastInsertRowid);

    // Allocation
    db.prepare(`
      INSERT INTO payment_allocations(payment_id, invoice_type, invoice_id, allocated_cents)
      VALUES (?, 'purchase', ?, ?)
    `).run(paymentId, String(purchaseId), initialPaidAmount);

    // Post double entry for payment:
    // Debit: Accounts Payable (2010)
    // Credit: Cash (1010) or Bank (1020)
    const assetAccount = paymentMethod === 'bank' ? 1020 : 1010;
    postJournalEntry({
      entryDate: receivingDate,
      referenceType: 'SUPPLIER_PAYMENT',
      referenceId: paymentNumber,
      description: `Payment to ${supplierName} for Inv #${invoiceNo} (${paymentMethod})`,
      userId,
      lines: [
        {
          accountId: 2010, // Accounts Payable
          debitCents: initialPaidAmount,
          creditCents: 0,
          partyType: 'supplier',
          partyId: supplierId,
          lineDescription: `Payment settlement Inv #${invoiceNo}`
        },
        {
          accountId: assetAccount, // Cash or Bank
          debitCents: 0,
          creditCents: initialPaidAmount,
          lineDescription: `Payment out via ${paymentMethod}`
        }
      ]
    });

    // Record in cashbook if paid in cash
    if (paymentMethod === 'cash') {
      recordCashbookEntry({
        entryDate: receivingDate,
        entryType: 'SUPPLIER_PAYMENT',
        inflowCents: 0,
        outflowCents: initialPaidAmount,
        referenceType: 'PAYMENT',
        referenceId: paymentNumber,
        description: `Supplier payment to ${supplierName} (Inv #${invoiceNo})`,
        userId
      });
    }
  }
}

// POST purchase return
app.post('/:id/return', (req, res) => {
  try {
    const id = purchaseId(req.params.id);
    const purchase = db.prepare('SELECT * FROM purchases WHERE id = ?').get(id);
    if (!purchase) return res.status(404).json({ error: 'Purchase not found.' });
    if (purchase.purchase_status !== 'received') {
      return res.status(400).json({ error: 'Can only return items from received purchases.' });
    }

    const body = req.body;
    const productId = Number(body.product_id);
    const batchNumber = String(body.batch_number || '').trim();
    const returnQty = Number(body.quantity);
    const reason = validator.escape(String(body.reason || '')).trim();
    const userId = req.authUser ? req.authUser._id : null;

    if (!Number.isSafeInteger(productId) || productId <= 0) return res.status(400).json({ error: 'Invalid product ID.' });
    if (!Number.isSafeInteger(returnQty) || returnQty <= 0) return res.status(400).json({ error: 'Return quantity must be positive.' });

    const batch = db.prepare(`
      SELECT * FROM inventory_batches
      WHERE product_id = ? AND batch_number = ? AND purchase_id = ?
    `).get(productId, batchNumber, id);

    if (!batch) {
      return res.status(404).json({ error: `Batch ${batchNumber} for product was not found under this purchase.` });
    }

    const returnUnit = validator.escape(String(body.return_unit || body.purchase_unit || 'base')).trim();
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
    let multiplier = 1;
    if (returnUnit.toLowerCase() === 'box') {
      multiplier = Number(product.units_per_box || 1);
    } else if (returnUnit.toLowerCase() === 'strip') {
      multiplier = Number(product.units_per_strip || 1);
    }
    const baseReturnQty = returnQty * multiplier;

    if (batch.quantity_available < baseReturnQty) {
      return res.status(409).json({
        error: 'Insufficient stock in batch',
        message: `Available stock in batch ${batchNumber} is ${batch.quantity_available}, cannot return ${baseReturnQty} base units.`
      });
    }

    const purchaseItem = db.prepare('SELECT * FROM purchase_items WHERE purchase_id = ? AND product_id = ? AND batch_number = ?').get(id, productId, batchNumber);
    const netUnitCostCents = purchaseItem && purchaseItem.quantity > 0
      ? Math.round(purchaseItem.line_total_cents / purchaseItem.quantity)
      : (batch.unit_cost_cents || 0);
    const uPerPack = purchaseItem && purchaseItem.units_per_pack ? Number(purchaseItem.units_per_pack) : 1;
    const returnUnitLower = returnUnit.toLowerCase();
    let totalReturnCents = 0;

    if (returnUnitLower === 'box' || (purchaseItem && returnUnitLower === String(purchaseItem.purchase_unit || '').toLowerCase())) {
      totalReturnCents = netUnitCostCents * returnQty;
    } else if (returnUnitLower === 'strip') {
      const stripSize = Number(product.units_per_strip || 1);
      totalReturnCents = Math.round((netUnitCostCents * stripSize * returnQty) / (product.units_per_box || uPerPack || 1));
    } else {
      totalReturnCents = Math.round((netUnitCostCents * baseReturnQty) / uPerPack);
    }
    const unitCostCents = baseReturnQty > 0 ? Math.round(totalReturnCents / baseReturnQty) : batch.unit_cost_cents;
    const returnNumber = `PRET-${id}-${Date.now().toString().slice(-6)}`;
    const returnDate = new Date().toISOString();

    transaction(() => {
      // 1. Deduct from batch
      if (batch.total_cost_cents != null && batch.total_cost_cents > 0 && batch.initial_quantity > 0) {
        db.prepare(`
          UPDATE inventory_batches
          SET quantity_available = quantity_available - ?,
              initial_quantity = initial_quantity - ?,
              total_cost_cents = total_cost_cents - ?
          WHERE id = ?
        `).run(baseReturnQty, baseReturnQty, totalReturnCents, batch.id);
      } else {
        db.prepare('UPDATE inventory_batches SET quantity_available = quantity_available - ? WHERE id = ?').run(baseReturnQty, batch.id);
      }

      // 2. Deduct from overall inventory
      db.prepare('UPDATE inventory SET quantity = quantity - ? WHERE product_id = ?').run(baseReturnQty, productId);

      // 3. Movement log
      const currentStock = db.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(productId).quantity;
      db.prepare(`
        INSERT INTO stock_movements(product_id, batch_id, movement_type, quantity, balance_after, reference_id, user_id, notes)
        VALUES (?, ?, 'PURCHASE_RETURN', ?, ?, ?, ?, ?)
      `).run(productId, batch.id, -baseReturnQty, currentStock, returnNumber, userId, `Return from Inv #${purchase.invoice_no}: ${reason}`);

      // 4. Insert purchase_returns
      db.prepare(`
        INSERT INTO purchase_returns(return_number, purchase_id, supplier_id, product_id, batch_id, quantity, unit_cost_cents, total_cents, reason, return_date, user_id, return_unit, pack_multiplier, base_quantity)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(returnNumber, id, purchase.supplier_id, productId, batch.id, returnQty, unitCostCents, totalReturnCents, reason, returnDate, userId, returnUnit, multiplier, baseReturnQty);

      // 5. Accounting adjustment:
      // Debit: Accounts Payable (2010) (reduces payable to supplier)
      // Credit: Merchandise Inventory (1200) (reduces inventory value)
      postJournalEntry({
        entryDate: returnDate,
        referenceType: 'PURCHASE_RETURN',
        referenceId: returnNumber,
        description: `Purchase return: Batch ${batchNumber} to Supplier ID ${purchase.supplier_id}`,
        userId,
        lines: [
          {
            accountId: 2010, // Accounts Payable
            debitCents: totalReturnCents,
            creditCents: 0,
            partyType: 'supplier',
            partyId: purchase.supplier_id,
            lineDescription: `Return adjustment for Inv #${purchase.invoice_no}`
          },
          {
            accountId: 1200, // Merchandise Inventory
            debitCents: 0,
            creditCents: totalReturnCents,
            lineDescription: `Inventory reduced by return`
          }
        ]
      });

      audit(userId, 'PURCHASE_RETURN', 'purchase_return', returnNumber, {
        purchase_id: id,
        product_id: productId,
        batch_number: batchNumber,
        quantity: returnQty,
        total: pkr(totalReturnCents)
      });
    });

    res.json({ message: 'Purchase return processed successfully.', return_number: returnNumber, total_refund: pkr(totalReturnCents) });
  } catch (error) {
    console.error('Error processing purchase return:', error);
    res.status(400).json({ error: error.message });
  }
});

module.exports = app;
