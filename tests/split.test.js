import test from 'node:test';
import assert from 'node:assert/strict';
import { toPaise, fmt, splitPaise, electricityTotalPaise, actMonthlyPaise, ledger, mergeLedgers, suggestSettlements, prevMonthKey, billAmountPaise } from '../household/split.js';

const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

test('toPaise parses rupees safely', () => {
  assert.equal(toPaise('2,474.46'), 247446);
  assert.equal(toPaise(7000), 700000);
  assert.equal(toPaise('0.5'), 50);
  assert.ok(Number.isNaN(toPaise('abc')));
  assert.ok(Number.isNaN(toPaise('-5')));
  assert.ok(Number.isNaN(toPaise('1.234')));
  assert.ok(Number.isNaN(toPaise('')));
});

test('toPaise reads a comma as the decimal mark when one or two digits follow it', () => {
  assert.equal(toPaise('12,50'), 1250);
  assert.equal(toPaise('12,5'), 1250);
  assert.equal(toPaise('300,75 €'), 30075);
  assert.equal(toPaise('1.234,50'), 123450);
  assert.equal(toPaise('1,234'), 123400);        // three digits: a thousands separator
  assert.equal(toPaise('1,00,000'), 10000000);   // Indian grouping
  assert.equal(toPaise('$1,234.50'), 123450);
  assert.equal(toPaise('1,23'), 123);
  for (const bad of ['12,3456', '1,0000', '1,234,50', '1.234.50', '.5', '5.', '12,50,000.999']) {
    assert.ok(Number.isNaN(toPaise(bad)), bad);
  }
});

test('fmt formats Indian grouping and sign', () => {
  assert.equal(fmt(247446), '₹2,474.46');
  assert.equal(fmt(0), '₹0.00');
  assert.equal(fmt(-1920), '-₹19.20');
  assert.equal(fmt(12345678), '₹1,23,456.78');
});

test('rent 7000 among 3 -> 2333.34 / 2333.33 / 2333.33 and sums exactly', () => {
  const s = splitPaise(700000, ['c', 'a', 'b']);
  assert.deepEqual(s, { a: 233334, b: 233333, c: 233333 });
  assert.equal(sum(s), 700000);
});

test('ACT monthly share 82482 splits evenly among 3', () => {
  assert.equal(actMonthlyPaise(247446, 3), 82482);
  assert.deepEqual(splitPaise(82482, ['a', 'b', 'c']), { a: 27494, b: 27494, c: 27494 });
});

test('split always sums to total for many totals and group sizes', () => {
  for (let n = 1; n <= 7; n++) {
    const ids = Array.from({ length: n }, (_, i) => 'm' + i);
    for (const total of [0, 1, 2, 99, 100, 101, 30000, 247446, 999999, 1234567]) {
      const s = splitPaise(total, ids);
      assert.equal(sum(s), total, 'n=' + n + ' total=' + total);
      const vals = Object.values(s);
      assert.ok(Math.max(...vals) - Math.min(...vals) <= 1);
    }
  }
});

test('weights are honoured and still sum exactly', () => {
  const s = splitPaise(10001, ['a', 'b'], { a: 2, b: 1 });
  assert.equal(sum(s), 10001);
  assert.deepEqual(s, { a: 6667, b: 3334 });
});

test('split ignores duplicate ids and handles empty group', () => {
  assert.deepEqual(splitPaise(100, ['a', 'a']), { a: 100 });
  assert.deepEqual(splitPaise(100, []), {});
});

test('electricity total = units x rate; bad readings are NaN', () => {
  assert.equal(electricityTotalPaise(100, 250, 800), 120000);
  assert.equal(electricityTotalPaise(100, 100.5, 800), 400);
  assert.ok(Number.isNaN(electricityTotalPaise(300, 200, 800)));
  assert.ok(Number.isNaN(electricityTotalPaise('', 5, 800)));
});

test('billAmountPaise uses the monthly ACT share', () => {
  assert.equal(billAmountPaise('act', { quarterPaise: 247446, cycleMonths: 3 }), 82482);
  assert.equal(billAmountPaise('rent', { totalPaise: 700000 }), 700000);
  assert.equal(billAmountPaise('rent', null), 0);
});

test('ledger: each item is split separately; balances net to zero', () => {
  const l = ledger([
    { amountPaise: 30000, paidBy: 'a', participants: ['a', 'b', 'c'] },
    { amountPaise: 10000, paidBy: 'b', participants: ['a', 'b'] },
  ]);
  assert.equal(l.a.paid, 30000); assert.equal(l.a.share, 10000 + 5000);
  assert.equal(l.b.paid, 10000); assert.equal(l.b.share, 10000 + 5000);
  assert.equal(l.c.share, 10000);
  assert.equal(l.a.balance + l.b.balance + l.c.balance, 0);
});

test('ledger skips invalid items', () => {
  assert.deepEqual(ledger([{ amountPaise: 0, paidBy: 'a', participants: ['a'] }, { amountPaise: 5, paidBy: 'a', participants: [] }, null]), {});
});

test('settlements clear every balance', () => {
  const l = ledger([
    { amountPaise: 90000, paidBy: 'a', participants: ['a', 'b', 'c'] },
    { amountPaise: 30000, paidBy: 'b', participants: ['a', 'b', 'c'] },
  ]);
  const s = suggestSettlements(l);
  const bal = Object.fromEntries(Object.entries(l).map(([k, v]) => [k, v.balance]));
  s.forEach(t => { bal[t.from] += t.amountPaise; bal[t.to] -= t.amountPaise; });
  Object.values(bal).forEach(v => assert.equal(v, 0));
});

test('mergeLedgers adds food and bills separately computed', () => {
  const f = ledger([{ amountPaise: 100, paidBy: 'a', participants: ['a', 'b'] }]);
  const b = ledger([{ amountPaise: 200, paidBy: 'b', participants: ['a', 'b'] }]);
  const m = mergeLedgers(f, b);
  assert.equal(m.a.balance, 50 - 100);
  assert.equal(m.b.balance, -50 + 100);
});

test('prevMonthKey wraps the year', () => {
  assert.equal(prevMonthKey('2027-01'), '2026-12');
  assert.equal(prevMonthKey('2026-12'), '2026-11');
});
