import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCashLedger, calculateAccountBalance, collectedSaleAmount, ledgerNumber, validExpenseApproval, validateDeposit } from '../src/lib/accountsLedger.js';

const sale = { id: 'invoice-1', status: 'completed', paymentMethod: 'cash', total: 100000, currency: 'YER', workerId: 'worker-1', createdAt: '2026-12-15' };
const account = { id: 'bank-1', name: 'Bank', currency: 'YER', openingBalance: 5000, openingDate: '2026-12-01', paymentMethods: ['card'] };
const expense = { id: 'expense-1', amount: 11500, currency: 'YER', date: '2026-12-15', paymentMethod: 'cash' };
const approval = { id: expense.id, expenseId: expense.id, amount: expense.amount, currency: 'YER', date: expense.date, workerId: 'worker-1', status: 'approved' };
const deposit = { id: 'deposit-1', accountId: account.id, amount: 85000, currency: 'YER', workerId: 'worker-1', date: '2026-12-31', settlementMonth: '2026-12', status: 'approved', createdByUid: 'worker-auth', attachmentUrl: 'data:image/jpeg;base64,dGVzdA==' };
const fixture = { orders: [sale], expenses: [expense], approvals: [approval], deposits: [deposit], currency: 'YER', month: '2026-12', workerId: 'worker-1' };

test('required handover deducts only manager-approved cash expenses', () => {
    const result = calculateCashLedger(fixture);
    assert.equal(result.salesTotal, 100000);
    assert.equal(result.expenseTotal, 11500);
    assert.equal(result.required, 88500);
    assert.equal(result.deposited, 85000);
    assert.equal(result.difference, 3500);
    assert.equal(calculateCashLedger({ ...fixture, approvals: [] }).required, 100000);
});
test('pending and rejected deposits affect neither bank balance nor custody', () => {
    for (const status of ['pending', 'rejected']) {
        const deposits = [{ ...deposit, status }];
        assert.equal(calculateCashLedger({ ...fixture, deposits }).difference, 88500);
        assert.equal(calculateAccountBalance(account, { orders: [], deposits }).balance, 5000);
    }
});
test('partial approved deposits reduce custody only by their own amount', () => {
    const deposits = [deposit, { ...deposit, id: 'deposit-2', amount: 3500 }];
    assert.equal(calculateCashLedger({ ...fixture, deposits }).difference, 0);
    assert.equal(calculateAccountBalance(account, { deposits }).balance, 93500);
});
test('positive shortage and negative surplus are both represented correctly', () => {
    assert.equal(calculateCashLedger(fixture).difference, 3500);
    assert.equal(calculateCashLedger({ ...fixture, deposits: [{ ...deposit, amount: 90000 }] }).difference, -1500);
});
test('deposit in the next month settles the named sales month, not the bank date month', () => {
    const deposits = [{ ...deposit, date: '2027-01-03' }];
    assert.equal(calculateCashLedger({ ...fixture, deposits }).deposited, 85000);
    assert.equal(calculateCashLedger({ ...fixture, deposits, month: '2027-01' }).deposited, 0);
});
test('currencies are never combined or converted implicitly', () => {
    const result = calculateCashLedger({ ...fixture, orders: [sale, { ...sale, id: 'sar-sale', currency: 'SAR' }], deposits: [deposit, { ...deposit, currency: 'SAR' }] });
    assert.equal(result.salesTotal, 100000);
    assert.equal(result.deposited, 85000);
    assert.equal(calculateCashLedger({ ...fixture, currency: 'USD' }).difference, 0);
});
test('incomplete, deleted, cancelled and returned sales do not create cash', () => {
    for (const status of ['new', 'cancelled', 'returned', 'processing']) assert.equal(calculateCashLedger({ ...fixture, orders: [{ ...sale, status }] }).salesTotal, 0);
    assert.equal(calculateCashLedger({ ...fixture, orders: [] }).salesTotal, 0);
});
test('editing or deleting an approved expense invalidates its previous approval', () => {
    assert.equal(validExpenseApproval(approval, [expense]), true);
    const invalidExpenses = [
        [{ ...expense, amount: 15000 }],
        [{ ...expense, currency: 'SAR' }],
        [{ ...expense, date: '2026-12-16' }],
        [{ ...expense, paymentMethod: 'card' }],
        [],
    ];
    for (const expenses of invalidExpenses) {
        assert.equal(validExpenseApproval(approval, expenses), false);
        const result = calculateCashLedger({ ...fixture, expenses });
        assert.equal(result.expenseTotal, 0);
        assert.equal(result.required, sale.total);
        assert.equal(result.difference, sale.total - deposit.amount);
    }
});
test('bank balance includes linked Jib Wallet sales, approved deposits and movements once', () => {
    const electronic = { ...sale, id: 'electronic', paymentMethod: 'card', total: 14000 };
    const result = calculateAccountBalance(account, { orders: [sale, electronic, { ...electronic, status: 'new' }], deposits: [deposit], movements: [{ fromAccountId: account.id, toAccountId: '', amount: 1000, currency: 'YER', date: '2026-12-20', status: 'approved' }] });
    assert.equal(result.electronicSales, 14000);
    assert.equal(result.approvedDeposits, 85000);
    assert.equal(result.balance, 103000);
});
test('bank transfer sales belong to employee custody, not the bank account', () => {
    const transfer = { ...sale, id: 'bank-transfer', paymentMethod: 'transfer', total: 14000 };
    assert.equal(calculateCashLedger({ ...fixture, orders: [transfer], deposits: [], expenses: [], approvals: [] }).salesTotal, 14000);
    assert.equal(calculateAccountBalance(account, { orders: [transfer] }).electronicSales, 0);
});
test('all Jib Wallet labels are excluded from employee custody, including legacy form fields', () => {
    const jibOrders = [
        { ...sale, id: 'jib-card', paymentMethod: 'card', total: 10000 },
        { ...sale, id: 'jib-wallet', paymentMethod: 'wallet', total: 20000 },
        { ...sale, id: 'jib-arabic', paymentMethod: 'محفظة جيب', total: 30000 },
        { ...sale, id: 'jib-legacy', paymentMethod: 'cash', formData: { paymentMethod: 'wallet' }, total: 40000 },
    ];
    assert.equal(calculateCashLedger({ ...fixture, orders: jibOrders, deposits: [], expenses: [], approvals: [] }).salesTotal, 0);
    assert.equal(calculateAccountBalance(account, { orders: jibOrders }).electronicSales, 100000);
});
test('internal transfers debit and credit together and preserve combined assets', () => {
    const second = { ...account, id: 'bank-2', openingBalance: 2000, paymentMethods: [] };
    const movements = [{ fromAccountId: account.id, toAccountId: second.id, amount: 1000, currency: 'YER', date: '2026-12-20', status: 'approved' }];
    const source = calculateAccountBalance(account, { movements });
    const destination = calculateAccountBalance(second, { movements });
    assert.equal(source.balance, 4000);
    assert.equal(destination.balance, 3000);
    assert.equal(source.netMovements, -1000);
    assert.equal(destination.netMovements, 1000);
    assert.equal(source.netMovements + destination.netMovements, 0);
    assert.equal(source.balance + destination.balance, account.openingBalance + second.openingBalance);
});
test('customer wallet use does not create cash or bank receipts', () => {
    assert.equal(collectedSaleAmount({ ...sale, walletAmountUsed: 10000 }), 90000);
    assert.equal(collectedSaleAmount({ ...sale, amountDueAfterWallet: 80000, walletAmountUsed: 20000 }), 80000);
    assert.equal(collectedSaleAmount({ ...sale, amountDueAfterWallet: 0 }), 0);
});
test('walletApplied uses the edited invoice total instead of a stale amount due', () => {
    const original = { ...sale, walletApplied: 10000, amountDueAfterWallet: 90000 };
    const edited = { ...original, total: 120000 };
    assert.equal(collectedSaleAmount(original), 90000);
    assert.equal(collectedSaleAmount(edited), 110000);
    const cash = calculateCashLedger({ ...fixture, orders: [edited], expenses: [], approvals: [], deposits: [] });
    assert.equal(cash.salesTotal, 110000);
    assert.equal(cash.required, 110000);
    const bank = calculateAccountBalance(account, { orders: [{ ...edited, paymentMethod: 'card' }] });
    assert.equal(bank.electronicSales, 110000);
    assert.equal(bank.balance, account.openingBalance + 110000);
});
test('walletApplied respects alternative and recalculated invoice totals', () => {
    for (const totalField of ['totalAmount', 'grandTotal']) {
        assert.equal(collectedSaleAmount({ ...sale, total: undefined, [totalField]: 120000, walletApplied: 10000 }), 110000);
    }
    const recalculated = {
        ...sale,
        total: undefined,
        cartItems: [{ price: 1000, quantity: 2 }, { price: 500, qty: 1 }],
        discount: 100,
        discountPercentage: 10,
        deliveryCost: 50,
        walletApplied: 200,
        amountDueAfterWallet: 9999,
    };
    assert.equal(collectedSaleAmount(recalculated), 2000);
    assert.equal(calculateCashLedger({ ...fixture, orders: [recalculated] }).salesTotal, 2000);
});
test('walletApplied zero takes precedence and wallet-only sales never create negative receipts', () => {
    assert.equal(collectedSaleAmount({ ...sale, walletApplied: 0, walletAmountUsed: 10000, amountDueAfterWallet: 80000 }), sale.total);
    for (const walletApplied of [sale.total, sale.total + 1]) {
        const paidByWallet = { ...sale, walletApplied };
        assert.equal(collectedSaleAmount(paidByWallet), 0);
        assert.equal(calculateCashLedger({ ...fixture, orders: [paidByWallet] }).salesTotal, 0);
        assert.equal(calculateAccountBalance(account, { orders: [{ ...paidByWallet, paymentMethod: 'transfer' }] }).electronicSales, 0);
    }
});
test('card represents Jib Wallet and credits only its linked electronic account, not cash custody', () => {
    const jib = { ...account, id: 'jib-1', name: 'محفظة جيب', paymentMethods: ['card'] };
    const unrelatedAccount = { ...account, paymentMethods: [] };
    const order = { ...sale, paymentMethod: 'card', walletApplied: 10000 };
    const cash = calculateCashLedger({ ...fixture, orders: [order] });
    assert.equal(cash.salesTotal, 0);
    assert.equal(cash.salesCount, 0);
    const result = calculateAccountBalance(jib, { orders: [order] });
    assert.equal(result.electronicSales, 90000);
    assert.equal(result.balance, jib.openingBalance + 90000);
    assert.equal(calculateAccountBalance(unrelatedAccount, { orders: [order] }).electronicSales, 0);
    assert.equal(calculateAccountBalance(jib, { orders: [{ ...order, status: 'new' }] }).electronicSales, 0);
});
test('Jib Wallet receipts are routed by currency without combining or converting them', () => {
    const currencies = ['YER', 'SAR', 'AED', 'USD'];
    const orders = currencies.map(currency => ({ ...sale, id: `jib-${currency}`, paymentMethod: 'card', currency }));
    for (const currency of currencies) {
        const jib = { ...account, id: `account-${currency}`, currency, paymentMethods: ['card'] };
        const result = calculateAccountBalance(jib, { orders });
        assert.equal(result.electronicSales, sale.total);
        assert.equal(result.balance, jib.openingBalance + sale.total);
    }
});
test('an explicit invoice bank overrides payment-method routing but never currency matching', () => {
    const jib = { ...account, id: 'jib-1', paymentMethods: ['card'] };
    const bank = { ...account, id: 'bank-2', paymentMethods: [] };
    const order = { ...sale, paymentMethod: 'card', bankAccountId: bank.id };
    assert.equal(calculateAccountBalance(bank, { orders: [order] }).electronicSales, sale.total);
    assert.equal(calculateAccountBalance(jib, { orders: [order] }).electronicSales, 0);
    assert.equal(calculateAccountBalance(bank, { orders: [{ ...order, currency: 'SAR' }] }).electronicSales, 0);
    const unknownBank = { ...order, bankAccountId: 'missing-bank' };
    assert.equal(calculateAccountBalance(jib, { orders: [unknownBank] }).electronicSales, 0);
    assert.equal(calculateAccountBalance(bank, { orders: [unknownBank] }).electronicSales, 0);
});
test('opening dates exclude transactions already included in the opening balance', () => {
    assert.equal(calculateAccountBalance(account, { orders: [{ ...sale, paymentMethod: 'card', createdAt: '2026-11-30' }], deposits: [{ ...deposit, date: '2026-11-30' }] }).balance, 5000);
});
test('historical employee assignment does not mutate original invoice', () => {
    const legacy = { ...sale, workerId: undefined };
    assert.equal(calculateCashLedger({ ...fixture, orders: [legacy] }).salesTotal, 0);
    assert.equal(calculateCashLedger({ ...fixture, orders: [legacy], assignments: [{ id: legacy.id, workerId: 'worker-1' }] }).salesTotal, 100000);
    assert.equal(legacy.workerId, undefined);
});
test('Arabic numerals and decimal money are normalized without truncation', () => {
    assert.equal(ledgerNumber('١١٬٥٠٠٫٢٥'), 11500.25);
    assert.equal(ledgerNumber('۱۱٬۵۰۰٫۲۵'), 11500.25);
});
test('deposit validation rejects missing receipts, negative amounts and currency mismatches', () => {
    assert.doesNotThrow(() => validateDeposit({ ...deposit, date: '2026-12-01' }, account));
    assert.throws(() => validateDeposit({ ...deposit, amount: -1 }, account));
    assert.throws(() => validateDeposit({ ...deposit, currency: 'USD' }, account));
    assert.throws(() => validateDeposit({ ...deposit, attachmentUrl: '' }, account));
});
