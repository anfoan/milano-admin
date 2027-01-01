// This ledger is a view of saved invoices and approved cash handovers, not a bank API.
export const SUPPORTED_ACCOUNT_CURRENCIES = ['YER', 'SAR', 'AED', 'USD'];
export const ledgerNumber = value => {
    const text = String(value ?? '').replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit)).replace(/[۰-۹]/g, digit => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)).replace(/[٬,\s]/g, '').replace(/٫/g, '.');
    const number = Number(text);
    return Number.isFinite(number) ? number : 0;
};
export const roundMoney = value => Math.round((value + Number.EPSILON) * 100) / 100;
export const ledgerDay = value => {
    if (!value) return '';
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const date = typeof value?.toDate === 'function' ? value.toDate() : value?.seconds !== undefined ? new Date(value.seconds * 1000) : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
export const orderLedgerDay = order => ledgerDay(order.createdAt || order.date || order.completedAt);
export const ledgerCurrency = record => String(record?.currency || 'YER').toUpperCase();
export const completedSale = order => ['completed', 'complete', 'مكتمل'].includes(String(order?.status || '').trim().toLowerCase());
export const paymentMethodKey = order => String(order?.paymentMethod || order?.formData?.paymentMethod || 'cash').trim().toLowerCase();
export const isJibWalletSale = order => [order?.paymentMethod, order?.formData?.paymentMethod].filter(Boolean).some(value => ['card', 'wallet', 'jib_wallet', 'jib wallet', 'محفظة جيب'].includes(String(value).trim().toLowerCase()));
export const isCashSale = order => !isJibWalletSale(order) && ['cash', 'manual', 'cod', 'cash_on_delivery', 'transfer', 'الدفع عند الاستلام', 'نقدي', 'نقدي / كاش', 'كاش', 'تحويل بنكي'].includes(paymentMethodKey(order));
export const collectedSaleAmount = order => {
    // A customer-wallet debit is not new cash or a new bank receipt.
    const items = order?.cartItems || order?.items || [];
    const subtotal = order?.subTotal ?? order?.subtotal ?? items.reduce((sum, item) => sum + ledgerNumber(item.price) * ledgerNumber(item.quantity ?? item.qty ?? 1), 0);
    const total = order?.total ?? order?.totalAmount ?? order?.grandTotal ?? Math.max(0, ledgerNumber(subtotal) - ledgerNumber(order.discount) - Math.round(ledgerNumber(subtotal) * ledgerNumber(order.discountPercentage) / 100) + ledgerNumber(order.deliveryCost));
    const walletDebit = order?.walletApplied ?? order?.walletAmountUsed ?? order?.walletUsed ?? order?.walletDeduction;
    if (walletDebit !== undefined && walletDebit !== null) return Math.max(0, roundMoney(ledgerNumber(total) - ledgerNumber(walletDebit)));
    if (order?.amountDueAfterWallet !== undefined && order?.amountDueAfterWallet !== null) return Math.max(0, ledgerNumber(order.amountDueAfterWallet));
    return Math.max(0, roundMoney(ledgerNumber(total)));
};
export const saleWorkerId = (order, assignments = []) => String(assignments.find(item => item.id === order.id)?.workerId || order.workerId || order.cashierId || 'unassigned');
export const validExpenseApproval = (approval, expenses) => {
    const expense = expenses.find(item => item.id === approval.expenseId);
    return Boolean(expense && approval.status === 'approved' && approval.currency === ledgerCurrency(expense)
        && approval.date === ledgerDay(expense.date || expense.createdAt)
        && ledgerNumber(approval.amount) === ledgerNumber(expense.amount)
        && ['cash', 'manual', 'نقدي', 'كاش'].includes(String(expense.paymentMethod || 'cash').toLowerCase()));
};
export const calculateCashLedger = ({ orders = [], deposits = [], approvals = [], expenses = [], assignments = [], currency = 'YER', month = '', workerId = 'all' }) => {
    const matchWorker = id => workerId === 'all' ? String(id || 'unassigned') !== 'unassigned' : String(id || 'unassigned') === workerId;
    const matchMonth = day => Boolean(day) && (!month || day.startsWith(`${month}-`));
    const sales = orders.filter(order => completedSale(order) && isCashSale(order) && ledgerCurrency(order) === currency && matchWorker(saleWorkerId(order, assignments)) && matchMonth(orderLedgerDay(order)));
    const approvedExpenses = approvals.filter(item => validExpenseApproval(item, expenses) && item.currency === currency && matchWorker(item.workerId) && matchMonth(item.date));
    // settlementMonth identifies the sales month even if the bank deposit is next month.
    const approvedDeposits = deposits.filter(item => item.status === 'approved' && item.currency === currency && matchWorker(item.workerId) && (!month || item.settlementMonth === month));
    const salesTotal = roundMoney(sales.reduce((sum, order) => sum + collectedSaleAmount(order), 0));
    const expenseTotal = roundMoney(approvedExpenses.reduce((sum, item) => sum + ledgerNumber(item.amount), 0));
    const deposited = roundMoney(approvedDeposits.reduce((sum, item) => sum + ledgerNumber(item.amount), 0));
    const required = roundMoney(salesTotal - expenseTotal);
    return { salesTotal, expenseTotal, required, deposited, difference: roundMoney(required - deposited), salesCount: sales.length };
};
export const calculateAccountBalance = (account, { orders = [], deposits = [], movements = [] }) => {
    const openingDay = account.openingDate || '';
    const eligible = day => Boolean(day) && (!openingDay || day >= openingDay);
    const receipts = orders.filter(order => completedSale(order) && isJibWalletSale(order) && ledgerCurrency(order) === account.currency && eligible(orderLedgerDay(order))
        && (order.bankAccountId ? order.bankAccountId === account.id : (account.paymentMethods || []).some(method => ['card', 'wallet'].includes(String(method).trim().toLowerCase()))));
    const electronicSales = roundMoney(receipts.reduce((sum, order) => sum + collectedSaleAmount(order), 0));
    const approvedDeposits = roundMoney(deposits.filter(item => item.status === 'approved' && item.accountId === account.id && item.currency === account.currency && eligible(item.date)).reduce((sum, item) => sum + ledgerNumber(item.amount), 0));
    const netMovements = roundMoney(movements.filter(item => item.status === 'approved' && item.currency === account.currency && eligible(item.date)).reduce((sum, item) => sum + (item.toAccountId === account.id ? ledgerNumber(item.amount) : 0) - (item.fromAccountId === account.id ? ledgerNumber(item.amount) : 0), 0));
    return { balance: roundMoney(ledgerNumber(account.openingBalance) + electronicSales + approvedDeposits + netMovements), electronicSales, approvedDeposits, netMovements };
};
export const validateDeposit = (deposit, account) => {
    if (!account || deposit.accountId !== account.id || deposit.currency !== account.currency) throw new Error('اختر حسابًا صحيحًا وبنفس العملة.');
    if (ledgerNumber(deposit.amount) <= 0) throw new Error('يجب أن يكون مبلغ الإيداع أكبر من صفر.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(deposit.date || '') || !/^\d{4}-\d{2}$/.test(deposit.settlementMonth || '')) throw new Error('حدد تاريخ الإيداع وشهر تسوية المبيعات.');
    if (account.openingDate && deposit.date < account.openingDate) throw new Error('تاريخ الإيداع يسبق بداية رصيد الحساب.');
    if (deposit.date > ledgerDay(new Date())) throw new Error('لا يمكن تسجيل إيداع بتاريخ مستقبلي.');
    if (!deposit.workerId || !deposit.createdByUid || !/^data:image\/jpeg;base64,/.test(deposit.attachmentUrl || '') || deposit.attachmentUrl.length > 480000) throw new Error('حدد الموظف وأرفق صورة إيصال الإيداع.');
};
