// Test suite for Item 5: Decimal Amounts in Payment Calculator & Keypad
const assert = require('node:assert');

console.log('=== TEST: DECIMAL AMOUNTS IN PAYMENT CALCULATOR (ITEM 5) ===\n');

// 1. Simulate the keypad / typing handler from assets/js/checkout.js
function simulatePaymentInput(currentVal, key) {
  let val = String(currentVal || '');

  if (key === 'clear') {
    return '';
  } else if (key === 'backspace') {
    return val.slice(0, -1);
  } else if (key === '.' || key === 'point') {
    if (val === '') {
      return '0.';
    }
    if (!val.includes('.')) {
      return val + '.';
    }
    return val; // ignore double dot
  } else if (/^[0-9]$/.test(key)) {
    if (val.includes('.')) {
      const parts = val.split('.');
      if (parts[1].length >= 2) {
        return val; // max 2 decimal places
      }
    }
    return val + key;
  }
  return val;
}

// 2. Simulate paste sanitization
function simulatePasteSanitize(pastedText) {
  let cleaned = String(pastedText || '').replace(/[^0-9.]/g, '');
  const parts = cleaned.split('.');
  if (parts.length > 2) {
    cleaned = parts[0] + '.' + parts.slice(1).join('');
  }
  if (cleaned.includes('.')) {
    const p = cleaned.split('.');
    cleaned = p[0] + '.' + p[1].slice(0, 2);
  }
  return cleaned;
}

// 3. Simulate calculateChange from assets/js/checkout.js
function calculateChange(payable, payment) {
  const payableCents = Math.round(Number(payable || 0) * 100);
  const paymentCents = Math.round(Number(payment || 0) * 100);
  const diffCents = paymentCents - payableCents;

  if (diffCents >= 0) {
    return {
      type: 'change',
      amountCents: diffCents,
      display: (diffCents / 100).toFixed(2)
    };
  } else {
    return {
      type: 'due',
      amountCents: Math.abs(diffCents),
      display: (Math.abs(diffCents) / 100).toFixed(2)
    };
  }
}

// --- Test 1: Typing decimal point on empty field prepends 0. ---
console.log('Test 1: Decimal point on empty input...');
let input = simulatePaymentInput('', '.');
assert.strictEqual(input, '0.', 'Empty input with dot should produce "0."');
console.log('  Passed: "" + "." -> "0."');

// --- Test 2: Typing digits after decimal point ---
console.log('Test 2: Typing digits after dot...');
input = simulatePaymentInput(input, '5');
assert.strictEqual(input, '0.5');
input = simulatePaymentInput(input, '5');
assert.strictEqual(input, '0.55');
console.log('  Passed: "0." + "5" + "5" -> "0.55"');

// --- Test 3: Third decimal digit is blocked ---
console.log('Test 3: Third decimal digit blocked...');
input = simulatePaymentInput(input, '9');
assert.strictEqual(input, '0.55', 'Should not allow 3 decimal places');
console.log('  Passed: "0.55" + "9" -> "0.55" (blocked)');

// --- Test 4: Second dot is blocked ---
console.log('Test 4: Second dot blocked...');
input = simulatePaymentInput('150.5', '.');
assert.strictEqual(input, '150.5', 'Should ignore duplicate dot');
console.log('  Passed: "150.5" + "." -> "150.5" (ignored)');

// --- Test 5: Backspace and Delete handling ---
console.log('Test 5: Backspace handling...');
input = simulatePaymentInput('150.50', 'backspace');
assert.strictEqual(input, '150.5');
input = simulatePaymentInput(input, 'backspace');
assert.strictEqual(input, '150.');
input = simulatePaymentInput(input, 'backspace');
assert.strictEqual(input, '150');
console.log('  Passed: "150.50" backspace -> "150.5" -> "150." -> "150"');

// --- Test 6: Paste sanitization ---
console.log('Test 6: Paste sanitization...');
assert.strictEqual(simulatePasteSanitize('PKR 1,250.758'), '1250.75');
assert.strictEqual(simulatePasteSanitize('12.34.56'), '12.34');
console.log('  Passed: Paste sanitization strips non-numeric, limits to 1 dot and 2 decimal places');

// --- Test 7: Integer cents math eliminates floating point drift ---
console.log('Test 7: Integer cents math (no floating point drift)...');
// Float drift example: in native JS, 0.1 + 0.2 = 0.30000000000000004
// With integer cents math:
const resFloat = calculateChange(100.10, 100.30);
assert.strictEqual(resFloat.type, 'change');
assert.strictEqual(resFloat.display, '0.20');
assert.strictEqual(resFloat.amountCents, 20);

const resExact = calculateChange(150.25, 200.00);
assert.strictEqual(resExact.type, 'change');
assert.strictEqual(resExact.display, '49.75');
assert.strictEqual(resExact.amountCents, 4975);
console.log('  Passed: Payable 150.25, Paid 200.00 -> Change 49.75 (exact)');

// --- Test 8: Due calculation for partial payment ---
console.log('Test 8: Due calculation for partial payment...');
const resDue = calculateChange(150.50, 100.25);
assert.strictEqual(resDue.type, 'due');
assert.strictEqual(resDue.display, '50.25');
assert.strictEqual(resDue.amountCents, 5025);
console.log('  Passed: Payable 150.50, Paid 100.25 -> Due 50.25 (exact)');

console.log('\n>>> ITEM 5 DECIMAL AMOUNTS: ALL TESTS PASSED! <<<');
