import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, deleteDoc, doc, getDoc, onSnapshot, query, runTransaction, serverTimestamp, setDoc, where } from 'firebase/firestore';
import { Landmark, Wallet, ArrowDownToLine, Scale, Plus, X, CheckCircle2, Clock3, AlertTriangle, ArrowLeftRight, Image, Loader2, Pencil, Trash2, Truck } from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import { safeSessionGet } from '../../lib/safeStorage';
import { isAdminEmail } from '../../lib/adminEmails';
import { getLocalizedCurrency } from '../../lib/currencyUtils';
import { SUPPORTED_ACCOUNT_CURRENCIES, calculateAccountBalance, calculateCashLedger, collectedSaleAmount, completedSale, isCashSale, ledgerCurrency, ledgerDay, ledgerNumber, orderLedgerDay, roundMoney, validExpenseApproval, validateDeposit } from '../../lib/accountsLedger';

const inputStyle = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-bold text-slate-800 outline-none focus:border-blue-500 dark:border-white/10 dark:bg-slate-900 dark:text-white';
const panelStyle = 'rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 shadow-sm dark:border-white/10 dark:bg-slate-900/80';
const buttonStyle = 'inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-black text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50';
const today = () => ledgerDay(new Date());
const monthNow = () => today().slice(0, 7);
const formatEditableAmount = value => {
    const normalized = String(value ?? '').replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit)).replace(/[۰-۹]/g, digit => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)).replace(/[٬٫]/g, '.').replace(/[^0-9.]/g, '');
    if (!normalized) return '';
    const [whole = '', ...fractions] = normalized.split('.');
    const formattedWhole = (whole || '0').replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return fractions.length ? `${formattedWhole}.${fractions.join('').slice(0, 2)}` : formattedWhole;
};
const validSettlementDate = value => {
    if (!/^[0-9]{4}\/[0-9]{2}\/[0-9]{2}$/.test(value)) return false;
    const date = value.replaceAll('/', '-');
    return date <= today() && ledgerDay(new Date(`${date}T00:00:00`)) === date;
};

// Receipt pixels stay in the private Firestore deposit, never in a public image host.
const receiptData = async file => {
    if (!file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('اختر صورة إيصال بصيغة JPG أو PNG أو WEBP.');
    if (file.size > 10 * 1024 * 1024) throw new Error('الحد الأقصى للصورة 10 ميجابايت.');
    const url = URL.createObjectURL(file);
    try {
        const image = await new Promise((resolve, reject) => {
            const img = new window.Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('تعذر قراءة صورة الإيصال.'));
            img.src = url;
        });
        const canvas = document.createElement('canvas');
        let width = Math.min(image.naturalWidth, 1600);
        let dataUrl = '';
        for (let attempt = 0; attempt < 6; attempt += 1) {
            canvas.width = width;
            canvas.height = Math.round(image.naturalHeight * width / image.naturalWidth);
            const context = canvas.getContext('2d');
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            dataUrl = canvas.toDataURL('image/jpeg', Math.max(0.55, 0.85 - attempt * 0.05));
            if (dataUrl.length <= 480000) return { dataUrl, name: file.name.slice(0, 150) };
            width = Math.round(width * 0.8);
        }
        throw new Error('حجم الإيصال كبير؛ اختر صورة أصغر وواضحة.');
    } finally { URL.revokeObjectURL(url); }
};

const Field = ({ label, children }) => <label className="block space-y-2"><span className="text-xs font-black text-slate-600 dark:text-slate-300">{label}</span>{children}</label>;
const Metric = ({ title, value, currency, color = 'blue', hint, trimZeros = false }) => {
    const colors = { blue: 'from-blue-600 to-indigo-700', teal: 'from-teal-500 to-cyan-700', purple: 'from-violet-500 to-purple-800', amber: 'from-amber-500 to-orange-600', green: 'from-emerald-500 to-teal-700', red: 'from-rose-500 to-red-700' };
    return <article className={`rounded-2xl bg-gradient-to-br ${colors[color]} p-5 text-white shadow-sm`}><h3 className="text-sm font-black">{title}</h3><div className="mt-4 flex flex-wrap items-baseline gap-2"><strong dir="ltr" className="text-2xl font-black tabular-nums">{roundMoney(value).toLocaleString('en-US', { minimumFractionDigits: trimZeros ? 0 : 2, maximumFractionDigits: 2 })}</strong><span className="text-xs font-bold">{currency}</span></div>{hint && <p className="mt-3 text-xs font-bold leading-5 text-white/80">{hint}</p>}</article>;
};

const CardActions = ({ onEdit, onDelete, disabled, text }) => <div className="flex shrink-0 items-center gap-1.5"><button type="button" disabled={disabled} onClick={onEdit} className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2 py-1.5 text-[11px] font-bold text-white hover:bg-blue-700 disabled:opacity-50"><Pencil size={13} />{text('تعديل', 'Edit')}</button><button type="button" disabled={disabled} onClick={onDelete} className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2 py-1.5 text-[11px] font-bold text-white hover:bg-red-700 disabled:opacity-50"><Trash2 size={13} />{text('حذف', 'Delete')}</button></div>;

const AccountsDepositsView = ({ lang = 'ar', generalSettings = {} }) => {
    const text = useCallback((ar, en) => lang === 'ar' ? ar : en, [lang]);
    const isWorker = safeSessionGet('isPOSWorkerAuthenticated') === 'true';
    const workerId = safeSessionGet('posWorkerId') || '';
    const [canManage, setCanManage] = useState(false);
    const [section, setSection] = useState('accounts');
    const [currency, setCurrency] = useState(generalSettings.currency || 'YER');
    const [settlementDate, setSettlementDate] = useState(today);
    const [settlementDateInput, setSettlementDateInput] = useState(() => settlementDate.replaceAll('-', '/'));
    const month = settlementDate.slice(0, 7);
    const [employee, setEmployee] = useState(isWorker ? workerId : 'all');
    const [data, setData] = useState({ accounts: [], orders: [], deposits: [], handovers: [], movements: [], approvals: [], expenses: [], shippingExpenses: [], assignments: [], ownerCollections: [], workers: [], methods: [], cashBoxes: [] });
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [shippingReady, setShippingReady] = useState(false);
    const [shippingError, setShippingError] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const saving = useRef(false);
    const [modal, setModal] = useState(null);
    const [draft, setDraft] = useState({});
    const [receipt, setReceipt] = useState(null);
    const [preview, setPreview] = useState(null);
    const [receiptPreviews, setReceiptPreviews] = useState({});
    const [approvalWorkers, setApprovalWorkers] = useState({});
    const [editingExpenseId, setEditingExpenseId] = useState(null);

    useEffect(() => {
        let mounted = true;
        isAdminEmail(auth.currentUser?.email).then(allowed => { if (mounted) setCanManage(!isWorker && allowed); });
        return () => { mounted = false; };
    }, [isWorker]);
    useEffect(() => {
        const sources = { cashBoxes: 'financial_cash_box_settings', accounts: isWorker ? 'financial_account_directory' : 'financial_accounts', orders: 'orders', deposits: 'cash_deposits', approvals: 'cash_expense_approvals', expenses: 'expenses', ...(isWorker ? { handovers: 'cash_approved_handovers' } : { movements: 'account_movements' }), assignments: 'cash_order_assignments' };
        const pending = new Set(Object.keys(sources));
        let failed = false;
        setLoading(true);
        setLoadError('');
        const listeners = Object.entries(sources).map(([key, name]) => onSnapshot(key === 'deposits' && isWorker ? query(collection(db, name), where('createdByUid', '==', auth.currentUser?.uid || 'no-user')) : collection(db, name), { includeMetadataChanges: true }, snapshot => {
            setData(previous => ({ ...previous, [key]: snapshot.docs.map(item => ({ ...item.data(), id: item.id })) }));
            if (snapshot.metadata?.fromCache || snapshot.metadata?.hasPendingWrites) pending.add(key);
            else pending.delete(key);
            setLoading(!failed && Boolean(pending.size));
        }, failure => {
            failed = true;
            pending.delete(key);
            console.error(`Accounts ledger ${name}:`, failure);
            setLoadError(text('تعذر تحميل بيانات الحسابات. تحقق من الاتصال والصلاحيات؛ لن يتم عرض أرصدة ناقصة أو السماح بالحفظ.', 'Could not load ledger data. Check connection and permissions. Balances and saving are blocked.'));
            setLoading(false);
        }));
        listeners.push(onSnapshot(collection(db, 'settings', 'pos', 'workers'), snapshot => setData(previous => ({ ...previous, workers: snapshot.docs.map(item => ({ id: item.id, name: item.data().username || item.id })) })), failure => { console.error(failure); setLoadError(text('تعذر تحميل الموظفين.', 'Could not load employees.')); }));
        listeners.push(onSnapshot(doc(db, 'settings', 'payments'), snapshot => setData(previous => ({ ...previous, methods: snapshot.data()?.custom_methods || [] })), failure => { console.error(failure); setLoadError(text('تعذر تحميل طرق الدفع.', 'Could not load payment methods.')); }));
        return () => listeners.forEach(unsubscribe => unsubscribe());
    }, [text, isWorker]);
    useEffect(() => {
        if (!canManage) return undefined;
        return onSnapshot(collection(db, 'cash_owner_collections'), snapshot => setData(previous => ({ ...previous, ownerCollections: snapshot.docs.map(item => ({ ...item.data(), id: item.id })) })), failure => {
            console.error('Owner cash collections:', failure);
            setData(previous => ({ ...previous, ownerCollections: [] }));
        });
    }, [canManage]);

    // This private, independent ledger must never block the existing accounts.
    useEffect(() => {
        setShippingReady(false);
        setShippingError('');
        setData(previous => ({ ...previous, shippingExpenses: [] }));
        if (!canManage) return;
        return onSnapshot(collection(db, 'shipping_customs_expenses'), { includeMetadataChanges: true }, snapshot => {
            const confirmed = !snapshot.metadata?.fromCache && !snapshot.metadata?.hasPendingWrites;
            setShippingReady(confirmed);
            if (confirmed) {
                setData(previous => ({ ...previous, shippingExpenses: snapshot.docs.map(item => ({ ...item.data(), id: item.id })) }));
                setShippingError('');
            }
        }, failure => {
            console.error('Shipping/customs ledger:', failure);
            setShippingReady(false);
            setData(previous => ({ ...previous, shippingExpenses: [] }));
            setShippingError(failure.code === 'permission-denied'
                ? text('سجل الشحن والجمارك غير متاح حاليًا بسبب صلاحيات Firebase. الحسابات والإيداعات الأخرى تعمل بشكل مستقل.', 'Shipping/customs is unavailable due to Firebase permissions. Other accounts and deposits remain independent.')
                : text('تعذر تحميل سجل الشحن والجمارك. تحقق من الاتصال ثم أعد فتح القسم.', 'Could not load shipping/customs. Check your connection and reopen this section.'));
        });
    }, [canManage, text]);

    const currencyLabel = code => getLocalizedCurrency(code, lang);
    const formatAmount = amount => roundMoney(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const formatExpenseAmount = amount => roundMoney(amount).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    const formatOwnerCashAmount = amount => roundMoney(amount).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    const money = (amount, code = currency) => `${formatAmount(amount)} ${currencyLabel(code)}`;
    const employeeOptions = useMemo(() => [
        { id: 'unassigned', name: text('عهدة مبيعات غير منسوبة', 'Unassigned sales custody') },
        ...data.workers.map(worker => String(worker.id).toLowerCase() === 'ali' || String(worker.name).trim().toLowerCase() === 'ali' ? { ...worker, name: 'علي حزام' } : worker),
        ...[...new Set([...data.orders.map(item => item.workerId), ...data.deposits.map(item => item.workerId)])].filter(id => id && id !== 'unassigned' && !data.workers.some(worker => worker.id === id)).map(id => ({ id, name: id.startsWith('manager:') ? text('مبيعات المدير', 'Manager sales') : id }))
    ], [data.workers, data.orders, data.deposits, text]);
    const employeeName = id => employeeOptions.find(item => item.id === id)?.name || id || text('غير محدد', 'Not assigned');
    const accountName = id => data.accounts.find(item => item.id === id)?.name || text('الحساب غير متاح', 'Unavailable account');
    const cashArguments = useMemo(() => ({ orders: data.orders, deposits: isWorker ? data.handovers : data.deposits, approvals: data.approvals, expenses: data.expenses, assignments: data.assignments, currency, workerId: employee }), [data, currency, employee, isWorker]);
    const cash = useMemo(() => calculateCashLedger(cashArguments), [cashArguments]);
    const reconciliationBase = useMemo(() => calculateCashLedger({ ...cashArguments, month }), [cashArguments, month]);
    const ownerCashReceived = useMemo(() => data.ownerCollections
        .filter(item => item.currency === currency && item.month === month && (employee === 'all' || item.workerId === employee))
        .reduce((sum, item) => sum + ledgerNumber(item.amount), 0), [data.ownerCollections, currency, month, employee]);
    const reconciliation = useMemo(() => ({ ...reconciliationBase, ownerCashReceived, difference: roundMoney(reconciliationBase.difference - ownerCashReceived) }), [reconciliationBase, ownerCashReceived]);
    const accountBalances = useMemo(() => isWorker ? [] : data.accounts.map(account => ({ ...account, ...calculateAccountBalance(account, data) })), [data, isWorker]);
    const shownDeposits = data.deposits.filter(item => item.currency === currency && item.settlementMonth === month && (employee === 'all' || item.workerId === employee)).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0) || String(b.date).localeCompare(String(a.date)));
    const monthExpenses = data.expenses.filter(item => ledgerCurrency(item) === currency && ledgerDay(item.date || item.createdAt).startsWith(`${month}-`) && ['cash', 'manual', 'نقدي', 'كاش'].includes(String(item.paymentMethod || 'cash').toLowerCase())).sort((a, b) => String(ledgerDay(b.date || b.createdAt)).localeCompare(String(ledgerDay(a.date || a.createdAt))) || (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));

    useEffect(() => {
        let active = true;
        if (!shownDeposits.length) {
            setReceiptPreviews({});
            return () => { active = false; };
        }
        Promise.all(shownDeposits.map(async item => {
            try {
                const snapshot = await getDoc(doc(db, 'cash_deposit_receipts', item.id));
                return [item.id, snapshot.data()?.dataUrl || ''];
            } catch {
                return [item.id, ''];
            }
        })).then(entries => {
            if (active) setReceiptPreviews(Object.fromEntries(entries));
        });
        return () => { active = false; };
    }, [data.deposits, currency, month, employee]);
    const failedApprovals = data.approvals.filter(item => item.currency === currency && item.date?.startsWith(`${month}-`) && !validExpenseApproval(item, data.expenses));
    const activeAccounts = data.accounts.filter(account => !account.archived);
    const cashBox = data.cashBoxes.find(box => box.id === currency) || { name: text('صندوق عهدة المبيعات', 'Employee Cash Box'), hidden: false, revision: -1 };
    const selectedAccount = activeAccounts.find(item => item.id === draft.accountId);
    const shippingExpenses = data.shippingExpenses.filter(item => item.currency === currency).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0) || String(b.date).localeCompare(String(a.date)));
    const shippingTotal = shippingExpenses.reduce((sum, item) => sum + ledgerNumber(item.amount), 0);
    const approvedDepositsTotal = code => data.deposits.filter(item => item.currency === code && item.status === 'approved').reduce((sum, item) => sum + ledgerNumber(item.amount), 0);
    const shippingAvailable = Math.max(0, approvedDepositsTotal(currency) - shippingTotal);
    const paymentOptions = [{ id: 'card', name: text('محفظة جيب', 'Jib Wallet') }, ...data.methods.map(method => ({ id: String(method.id || method.value || '').toLowerCase(), name: method.name || method.label || method.title || method.id })).filter(method => method.id && method.id !== 'transfer')].filter((method, index, options) => options.findIndex(item => item.id === method.id) === index);

    const ownerCollectionId = (code, monthValue, worker) => [code, monthValue, worker].map(value => encodeURIComponent(value)).join('__');
    const openModal = type => {
        setError('');
        setReceipt(null);
        setDraft(type === 'account' ? { name: '', bankName: '', accountNumber: '', currency, openingBalance: '0', openingDate: `${monthNow()}-01`, paymentMethods: [] }
            : type === 'deposit' ? { idempotencyId: crypto.randomUUID(), bankReference: '', accountId: activeAccounts.find(item => item.currency === currency)?.id || '', amount: '', date: today(), settlementMonth: month, workerId: isWorker ? workerId : employee === 'all' ? 'unassigned' : employee, notes: '' }
                : type === 'shipping-expense' ? { amount: '', currency, date: today(), company: '', notes: '' }
                    : type === 'owner-cash' ? { amount: String(data.ownerCollections.find(item => item.id === ownerCollectionId(currency, month, employee))?.amount || ''), ownerWorkerId: employee === 'all' ? '' : employee }
                : { fromAccountId: activeAccounts.find(item => item.currency === currency)?.id || '', toAccountId: '', amount: '', date: today(), notes: '' });
        setModal(type);
    };
    const editCard = (kind, account) => {
        setError('');
        setDraft(kind === 'account' ? { accountId: account.id, revision: account.revision || 0, name: account.name, bankName: account.bankName || '', accountNumber: account.accountNumber || '', currency: account.currency, openingBalance: String(account.openingBalance || 0), openingDate: account.openingDate, paymentMethods: account.paymentMethods || [] }
            : { name: cashBox.name, currency, revision: cashBox.revision, hidden: cashBox.hidden });
        setModal(kind === 'account' ? 'edit-account' : 'edit-cash-box');
    };
    const confirmCardDelete = (kind, account) => {
        setError('');
        setDraft(kind === 'account' ? { target: kind, accountId: account.id, name: account.name, revision: account.revision || 0 }
            : { target: kind, name: cashBox.name, currency, revision: cashBox.revision });
        setModal('delete-card');
    };
    const perform = async action => {
        if (saving.current || loading || loadError) return;
        saving.current = true;
        setBusy(true);
        setError('');
        setNotice('');
        try { await action(); }
        catch (failure) { console.error('Accounts action:', failure); setError(failure.code === 'permission-denied' ? text('لا تملك صلاحية تنفيذ هذه العملية.', 'You do not have permission for this action.') : failure.message || text('تعذر الحفظ. حاول مرة أخرى.', 'Saving failed. Please try again.')); }
        finally { saving.current = false; setBusy(false); }
    };
    const requireManager = () => { if (!canManage) throw new Error(text('الاعتماد وإدارة الحسابات متاحان للمدير فقط.', 'Only the manager can approve and manage accounts.')); };
    const saveOwnerCash = event => {
        event.preventDefault();
        perform(async () => {
            requireManager();
            const worker = String(draft.ownerWorkerId || '').trim();
            const amount = roundMoney(ledgerNumber(draft.amount));
            if (!worker || worker === 'all' || worker === 'unassigned') throw new Error(text('اختر العامل صاحب العهدة أولًا.', 'Choose the employee responsible for the custody.'));
            if (!/^\d{4}-\d{2}$/.test(month) || amount < 0 || amount > Math.max(0, reconciliationBase.difference)) throw new Error(text(`أدخل مبلغًا من صفر إلى ${formatAmount(Math.max(0, reconciliationBase.difference))} ${currencyLabel(currency)} فقط.`, 'Enter an amount between zero and the current shortage.'));
            const reference = doc(db, 'cash_owner_collections', ownerCollectionId(currency, month, worker));
            await setDoc(reference, { currency, month, workerId: worker, amount, notes: String(draft.notes || '').trim(), createdByUid: data.ownerCollections.find(item => item.id === reference.id)?.createdByUid || auth.currentUser.uid, updatedByUid: auth.currentUser.uid, updatedAt: serverTimestamp() }, { merge: true });
            setModal(null);
            setNotice(text('تم خصم المبلغ مباشرة من العجز. لم يُسجل كمصروف ولم يغيّر رصيد البنك.', 'The amount was deducted directly from the shortage. It was not recorded as an expense and did not change the bank balance.'));
        });
    };
    const saveShippingExpense = event => {
        event.preventDefault();
        perform(async () => {
            requireManager();
            if (!shippingReady || shippingError) throw new Error(text('لا يمكن تسجيل دفعة قبل تحميل سجل الشحن والجمارك من الخادم.', 'Wait for confirmed shipping/customs data before recording a payment.'));
            const amount = roundMoney(ledgerNumber(draft.amount));
            const company = String(draft.company || '').trim();
            const available = Math.max(0, approvedDepositsTotal(draft.currency) - data.shippingExpenses.filter(item => item.currency === draft.currency).reduce((sum, item) => sum + ledgerNumber(item.amount), 0));
            if (amount <= 0 || amount > 1000000000000 || !draft.date || draft.date > today() || !company) throw new Error(text('أدخل مبلغًا صحيحًا وتاريخًا غير مستقبلي واسم شركة الشحن أو الجمارك.', 'Enter a valid amount, a non-future date, and the shipping or customs company name.'));
            if (amount > available) throw new Error(text(`المبلغ المتاح من الإيداعات المعتمدة هو ${money(available, draft.currency)} فقط.`, `Only ${money(available, draft.currency)} is available from approved deposits.`));
            await setDoc(doc(collection(db, 'shipping_customs_expenses')), { amount, currency: draft.currency, date: draft.date, company, notes: String(draft.notes || '').trim(), funding: 'approved_employee_deposits', createdByUid: auth.currentUser.uid, createdAt: serverTimestamp() });
            setModal(null);
            setNotice(text('تم تسجيل دفعة الشحن والجمارك من رصيد الإيداعات المعتمدة، دون تغيير الإيداع أو التقارير الأخرى.', 'Shipping/customs payment recorded against approved deposits without changing deposits or other reports.'));
        });
    };
    const saveAccount = event => {
        event.preventDefault();
        perform(async () => {
            requireManager();
            if (!draft.name.trim() || !draft.openingDate || ledgerNumber(draft.openingBalance) < 0) throw new Error(text('أدخل اسم الحساب وتاريخ بدايته ورصيدًا افتتاحيًا غير سالب.', 'Enter the name, opening date and a non-negative opening balance.'));
            if (draft.openingDate > today()) throw new Error(text('لا يمكن بدء الحساب بتاريخ مستقبلي.', 'Opening date cannot be in the future.'));
            if (data.accounts.some(account => account.id !== draft.accountId && account.currency === draft.currency && (account.paymentMethods || []).some(method => draft.paymentMethods.includes(method)))) throw new Error(text('طريقة الدفع مرتبطة بحساب آخر بنفس العملة؛ لا يمكن احتساب المبيعات مرتين.', 'This payment method is already linked to an account in this currency.'));
            if (modal === 'edit-account') {
                const account = data.accounts.find(item => item.id === draft.accountId);
                if (!account || account.archived) throw new Error(text('الحساب غير متاح للتعديل.', 'Account is unavailable for editing.'));
                if ([...data.deposits.filter(item => item.accountId === account.id), ...data.movements.filter(item => item.fromAccountId === account.id || item.toAccountId === account.id)].some(item => item.date < draft.openingDate)) throw new Error(text('تاريخ البداية الجديد يستبعد إيداعات أو حركات محفوظة. اختر تاريخًا لا يتجاوز أول حركة.', 'The new opening date excludes saved deposits or movements. Choose a date no later than the first movement.'));
                await runTransaction(db, async transaction => {
                    const reference = doc(db, 'financial_accounts', account.id);
                    const saved = await transaction.get(reference);
                    if (!saved.exists() || saved.data().archived || (saved.data().revision || 0) !== draft.revision) throw new Error(text('تغير الحساب أثناء التعديل. أغلق النافذة وراجع بياناته.', 'Account changed during editing. Close the dialog and review it.'));
                    transaction.update(reference, { name: draft.name.trim(), bankName: draft.bankName.trim(), accountNumber: draft.accountNumber.trim(), openingBalance: roundMoney(ledgerNumber(draft.openingBalance)), openingDate: draft.openingDate, revision: draft.revision + 1, updatedByUid: auth.currentUser.uid, updatedAt: serverTimestamp() });
                    transaction.set(doc(db, 'financial_account_directory', account.id), { name: draft.name.trim(), currency: saved.data().currency, openingDate: draft.openingDate, archived: false });
                });
                setModal(null);
                setNotice(text('تم حفظ تعديل الحساب دون تغيير المبيعات أو الإيداعات أو الحركات السابقة.', 'Account updated without changing saved sales, deposits or movements.'));
                return;
            }
            const reference = doc(collection(db, 'financial_accounts'));
            await runTransaction(db, async transaction => {
                const routes = draft.paymentMethods.map(method => doc(db, 'financial_payment_routes', `${draft.currency}_${encodeURIComponent(method)}`));
                for (const route of routes) {
                    if ((await transaction.get(route)).exists()) throw new Error(text('طريقة الدفع مرتبطة بحساب آخر بالفعل.', 'Payment method already belongs to another account.'));
                }
                transaction.set(reference, { ...draft, name: draft.name.trim(), openingBalance: roundMoney(ledgerNumber(draft.openingBalance)), revision: 0, createdByUid: auth.currentUser.uid, createdAt: serverTimestamp() });
                transaction.set(doc(db, 'financial_account_directory', reference.id), { name: draft.name.trim(), currency: draft.currency, openingDate: draft.openingDate });
                routes.forEach((route, index) => transaction.set(route, { accountId: reference.id, currency: draft.currency, paymentMethod: draft.paymentMethods[index] }));
            });
            setModal(null);
            setNotice(text('تم تسجيل الحساب. الأرصدة محسوبة من بداية التاريخ المحدد.', 'Account created. Balances start from its opening date.'));
        });
    };
    const saveCashBox = (hidden = false) => perform(async () => {
        requireManager();
        const name = String(draft.name || '').trim();
        if (!name || name.length > 100 || !SUPPORTED_ACCOUNT_CURRENCIES.includes(draft.currency)) throw new Error(text('أدخل اسمًا صحيحًا لصندوق العهدة.', 'Enter a valid cash-box name.'));
        await runTransaction(db, async transaction => {
            const reference = doc(db, 'financial_cash_box_settings', draft.currency);
            const saved = await transaction.get(reference);
            const revision = saved.exists() ? saved.data().revision : -1;
            if (revision !== draft.revision) throw new Error(text('تغيرت بيانات البطاقة. أغلق النافذة وأعد المحاولة.', 'Card settings changed. Close the dialog and try again.'));
            transaction.set(reference, { name, hidden, revision: revision + 1, updatedByUid: auth.currentUser.uid, updatedAt: serverTimestamp() });
        });
        setModal(null);
        setNotice(hidden ? text('تم حذف بطاقة صندوق العهدة من العرض فقط؛ المبيعات والتسوية والأرصدة لم تتغير.', 'Cash-box card removed from display only. Sales, reconciliation and balances are unchanged.') : text('تم تعديل اسم صندوق العهدة دون تغيير الرصيد المحسوب تلقائيًا.', 'Cash-box name updated without changing its automatically calculated balance.'));
    });
    const deleteCard = () => {
        if (draft.target === 'cash') { saveCashBox(true); return; }
        perform(async () => {
            requireManager();
            await runTransaction(db, async transaction => {
                const reference = doc(db, 'financial_accounts', draft.accountId);
                const saved = await transaction.get(reference);
                if (!saved.exists() || saved.data().archived || (saved.data().revision || 0) !== draft.revision) throw new Error(text('تغير الحساب. أغلق النافذة وراجع بياناته.', 'Account changed. Close the dialog and review it.'));
                const account = saved.data();
                transaction.update(reference, { archived: true, revision: draft.revision + 1, updatedByUid: auth.currentUser.uid, updatedAt: serverTimestamp() });
                transaction.set(doc(db, 'financial_account_directory', draft.accountId), { name: account.name, currency: account.currency, openingDate: account.openingDate, archived: true });
            });
            setModal(null);
            setNotice(text('تم حذف بطاقة الحساب وأرشفته؛ جميع المبيعات والإيداعات والحركات السابقة محفوظة دون تغيير.', 'Account card removed and archived. All saved sales, deposits and movements are unchanged.'));
        });
    };
    const saveDeposit = event => {
        event.preventDefault();
        perform(async () => {
            if (!auth.currentUser?.uid) throw new Error(text('سجل الدخول أولًا.', 'Sign in first.'));
            if (!selectedAccount || selectedAccount.archived) throw new Error(text('اختر حسابًا نشطًا للإيداع.', 'Select an active deposit account.'));
            if (!receipt) throw new Error(text('أرفق صورة إيصال الإيداع.', 'Attach the bank deposit receipt.'));
            const image = await receiptData(receipt);
            const { idempotencyId, ...fields } = draft;
            if (!/^[A-Z0-9_-]{1,100}$/.test(fields.bankReference || '')) throw new Error(text('أدخل رقم إيصال البنك أو مرجع العملية الصحيح بالأحرف الإنجليزية والأرقام.', 'Enter the bank receipt / transaction reference using English letters and digits.'));
            const payload = { ...fields, receiptKey: `${draft.accountId}_${fields.bankReference}`, amount: roundMoney(ledgerNumber(draft.amount)), currency: selectedAccount?.currency || currency, workerId: isWorker ? workerId : draft.workerId, createdByUid: auth.currentUser.uid, attachmentUrl: image.dataUrl, attachmentName: image.name, status: 'pending', createdAt: serverTimestamp() };
            validateDeposit(payload, selectedAccount);
            if (draft.settlementMonth > monthNow()) throw new Error(text('لا يمكن تسوية شهر مستقبلي.', 'Settlement month cannot be in the future.'));
            const reference = doc(db, 'cash_deposits', idempotencyId);
            const reservation = doc(db, 'bank_deposit_references', payload.receiptKey);
            const { attachmentUrl, ...depositRecord } = payload;
            await runTransaction(db, async transaction => {
                const existing = await transaction.get(reference);
                if (existing.exists()) {
                    if (['accountId', 'receiptKey', 'amount', 'currency', 'workerId', 'date', 'settlementMonth', 'bankReference', 'notes', 'createdByUid', 'attachmentName'].some(key => existing.data()[key] !== payload[key])) throw new Error(text('هذه المحاولة محفوظة مسبقًا ببيانات مختلفة. افتح إيداعًا جديدًا.', 'This request was already saved with different details. Open a new deposit.'));
                    return;
                }
                if ((await transaction.get(reservation)).exists()) throw new Error(text('رقم إيصال البنك مسجل مسبقًا لهذا الحساب. لا يمكن تكرار الإيداع.', 'This bank reference already exists for this account. Duplicate deposits are not allowed.'));
                transaction.set(reference, depositRecord);
                transaction.set(doc(db, 'cash_deposit_receipts', reference.id), { dataUrl: attachmentUrl, name: image.name, createdByUid: auth.currentUser.uid });
                transaction.set(reservation, { depositId: reference.id, createdByUid: auth.currentUser.uid });
            });
            setModal(null);
            setNotice(text('تم تسجيل الإيداع كمعلّق. لم يتغير رصيد البنك أو العهدة.', 'Deposit saved as pending. Bank and cash custody balances are unchanged.'));
        });
    };
    const changeDepositStatus = (deposit, status) => perform(async () => {
        requireManager();
        await runTransaction(db, async transaction => {
            const reference = doc(db, 'cash_deposits', deposit.id);
            const saved = await transaction.get(reference);
            if (!saved.exists() || saved.data().status !== 'pending') throw new Error(text('تمت معالجة هذا الإيداع مسبقًا. لا يمكن اعتماده مرتين.', 'This deposit was already processed. It cannot be approved twice.'));
            const reservation = saved.data().receiptKey ? doc(db, 'bank_deposit_references', saved.data().receiptKey) : null;
            if (status === 'rejected' && reservation) await transaction.get(reservation);
            if (status === 'approved') {
                const account = await transaction.get(doc(db, 'financial_accounts', saved.data().accountId));
                const image = await transaction.get(doc(db, 'cash_deposit_receipts', deposit.id));
                validateDeposit({ ...saved.data(), attachmentUrl: image.data()?.dataUrl }, account.exists() ? { ...account.data(), id: account.id } : null);
                transaction.update(account.ref, { revision: (account.data().revision || 0) + 1 });
                const { amount, currency: depositCurrency, date, settlementMonth, workerId: depositedWorker } = saved.data();
                transaction.set(doc(db, 'cash_approved_handovers', deposit.id), { amount, currency: depositCurrency, date, settlementMonth, workerId: depositedWorker, status: 'approved' });
            }
            transaction.update(reference, { status, approvedByUid: auth.currentUser.uid, approvedAt: serverTimestamp() });
            if (status === 'rejected' && reservation) transaction.delete(reservation);
        });
        setNotice(status === 'approved' ? text('تم اعتماد الإيداع وإضافته للبنك وخصمه من العهدة مرة واحدة.', 'Deposit approved, credited to the bank and deducted from custody once.') : text('تم رفض الإيداع دون تغيير الأرصدة.', 'Deposit rejected without changing balances.'));
        setModal(null);
    });
    const editDeposit = deposit => {
        requireManager();
        setError('');
        setDraft({ ...deposit, amount: String(deposit.amount ?? ''), settlementMonth: deposit.settlementMonth || month, notes: deposit.notes || '' });
        setModal('edit-deposit');
    };
    const saveDepositEdit = event => {
        event.preventDefault();
        perform(async () => {
            requireManager();
            const amount = roundMoney(ledgerNumber(draft.amount));
            const bankReference = String(draft.bankReference || '').trim().toUpperCase();
            const settlementMonth = String(draft.settlementMonth || '').trim();
            const nextReceiptKey = `${draft.accountId}_${bankReference}`;
            if (!draft.id || !draft.accountId || !draft.date || !/^[A-Z0-9_-]{1,100}$/.test(bankReference) || !/^\d{4}-\d{2}$/.test(settlementMonth) || amount <= 0) throw new Error(text('أدخل بيانات الإيداع كاملة وصحيحة.', 'Enter complete and valid deposit details.'));
            if (settlementMonth > monthNow() || draft.date > today()) throw new Error(text('لا يمكن استخدام تاريخ أو شهر مستقبلي.', 'Future dates and settlement months are not allowed.'));
            const account = activeAccounts.find(item => item.id === draft.accountId);
            if (!account || account.archived) throw new Error(text('اختر حسابًا بنكيًا نشطًا.', 'Choose an active bank account.'));
            const replacementImage = receipt ? await receiptData(receipt) : null;
            await runTransaction(db, async transaction => {
                const reference = doc(db, 'cash_deposits', draft.id);
                const saved = await transaction.get(reference);
                if (!saved.exists()) throw new Error(text('الإيداع غير موجود.', 'Deposit no longer exists.'));
                const current = saved.data();
                const oldReservation = current.receiptKey ? doc(db, 'bank_deposit_references', current.receiptKey) : null;
                const newReservation = doc(db, 'bank_deposit_references', nextReceiptKey);
                const reserved = await transaction.get(newReservation);
                if (reserved.exists() && reserved.data().depositId !== draft.id) throw new Error(text('رقم إيصال البنك مستخدم مسبقًا.', 'This bank reference is already in use.'));
                const receipt = await transaction.get(doc(db, 'cash_deposit_receipts', draft.id));
                const payload = { ...current, accountId: account.id, amount, currency: account.currency, workerId: isWorker ? workerId : draft.workerId, date: draft.date, settlementMonth, bankReference, receiptKey: nextReceiptKey, notes: String(draft.notes || '').trim() };
                validateDeposit({ ...payload, attachmentUrl: receipt.data()?.dataUrl }, { ...account, id: account.id });
                transaction.update(reference, payload);
                if (replacementImage) transaction.set(doc(db, 'cash_deposit_receipts', draft.id), { dataUrl: replacementImage.dataUrl, name: replacementImage.name, createdByUid: current.createdByUid || auth.currentUser.uid });
                if (oldReservation && current.receiptKey !== nextReceiptKey) transaction.delete(oldReservation);
                transaction.set(newReservation, { depositId: draft.id, createdByUid: current.createdByUid || auth.currentUser.uid });
                if (current.status === 'approved') transaction.set(doc(db, 'cash_approved_handovers', draft.id), { amount, currency: account.currency, date: draft.date, settlementMonth, workerId: payload.workerId, status: 'approved' });
            });
            setModal(null);
            setReceipt(null);
            setNotice(text('تم حفظ تعديل الإيداع وتحديث تسويته المرتبطة.', 'Deposit and its linked handover were updated.'));
        });
    };
    const deleteDeposit = deposit => {
        requireManager();
        setError('');
        setDraft(deposit);
        setModal('delete-deposit');
    };
    const confirmDepositDelete = () => perform(async () => {
        requireManager();
        await runTransaction(db, async transaction => {
            const reference = doc(db, 'cash_deposits', draft.id);
            const saved = await transaction.get(reference);
            if (!saved.exists()) throw new Error(text('الإيداع غير موجود.', 'Deposit no longer exists.'));
            transaction.delete(reference);
            transaction.delete(doc(db, 'cash_deposit_receipts', draft.id));
            transaction.delete(doc(db, 'cash_approved_handovers', draft.id));
            if (saved.data().receiptKey) transaction.delete(doc(db, 'bank_deposit_references', saved.data().receiptKey));
        });
        setModal(null);
        setNotice(text('تم حذف الإيداع وتسوية السجل المرتبط به دون حذف أي فاتورة.', 'Deposit and its linked handover were deleted without deleting any invoice.'));
    });
    const showReceipt = (deposit, review = false) => perform(async () => {
        const image = await getDoc(doc(db, 'cash_deposit_receipts', deposit.id));
        if (!image.exists()) throw new Error(text('لم يتم العثور على صورة الإيصال.', 'Receipt image not found.'));
        const details = { ...deposit, attachmentUrl: image.data().dataUrl };
        if (review) { requireManager(); setDraft(details); setModal('approve'); }
        else setPreview(details);
    });
    const saveMovement = event => {
        event.preventDefault();
        perform(async () => {
            requireManager();
            const source = activeAccounts.find(item => item.id === draft.fromAccountId);
            const target = activeAccounts.find(item => item.id === draft.toAccountId);
            const amount = roundMoney(ledgerNumber(draft.amount));
            if (!source || amount <= 0 || !draft.notes.trim()) throw new Error(text('حدد الحساب والمبلغ وسبب العملية.', 'Select an account, positive amount and reason.'));
            if (modal === 'transfer' && (!target || target.id === source.id || target.currency !== source.currency)) throw new Error(text('التحويل بين حسابين مختلفين بنفس العملة فقط.', 'Transfer requires two different accounts in the same currency.'));
            if (!draft.date || draft.date > today() || draft.date < source.openingDate || (target && draft.date < target.openingDate)) throw new Error(text('تاريخ الحركة غير صالح.', 'Invalid movement date.'));
            if (calculateAccountBalance(source, data).balance < amount) throw new Error(text('رصيد الحساب لا يكفي للعملية.', 'Insufficient account balance.'));
            // One immutable movement debits the source and credits the destination together.
            const movementRef = doc(collection(db, 'account_movements'));
            await runTransaction(db, async transaction => {
                const sourceSnap = await transaction.get(doc(db, 'financial_accounts', source.id));
                const targetSnap = modal === 'transfer' ? await transaction.get(doc(db, 'financial_accounts', target.id)) : null;
                if (!sourceSnap.exists() || sourceSnap.data().archived || (targetSnap && (!targetSnap.exists() || targetSnap.data().archived)) || (sourceSnap.data().revision || 0) !== (source.revision || 0) || (targetSnap && (targetSnap.data().revision || 0) !== (target.revision || 0))) throw new Error(text('تغير رصيد الحساب أثناء العملية؛ راجع الرصيد ثم أعد المحاولة.', 'Account changed during this operation. Review its balance and try again.'));
                const impactingOrders = data.orders.filter(order => calculateAccountBalance(source, { orders: [order] }).electronicSales > 0 || (target && calculateAccountBalance(target, { orders: [order] }).electronicSales > 0));
                for (const order of impactingOrders) {
                    const current = await transaction.get(doc(db, 'orders', order.id));
                    if (!current.exists() || calculateAccountBalance(source, { orders: [{ ...current.data(), id: current.id }] }).electronicSales !== calculateAccountBalance(source, { orders: [order] }).electronicSales || (target && calculateAccountBalance(target, { orders: [{ ...current.data(), id: current.id }] }).electronicSales !== calculateAccountBalance(target, { orders: [order] }).electronicSales)) throw new Error(text('تم تعديل فاتورة مؤثرة في الرصيد أثناء العملية؛ راجع الرصيد وأعد المحاولة.', 'An invoice affecting the balance changed. Review the balance and try again.'));
                }
                transaction.update(sourceSnap.ref, { revision: (sourceSnap.data().revision || 0) + 1 });
                if (targetSnap) transaction.update(targetSnap.ref, { revision: (targetSnap.data().revision || 0) + 1 });
                transaction.set(movementRef, { fromAccountId: source.id, toAccountId: modal === 'transfer' ? target.id : '', amount, currency: source.currency, date: draft.date, notes: draft.notes.trim(), type: modal === 'transfer' ? 'transfer' : 'withdrawal', status: 'approved', approvedByUid: auth.currentUser.uid, createdAt: serverTimestamp() });
            });
            setModal(null);
            setNotice(text('تم تسجيل الحركة وتحديث الأرصدة.', 'Movement saved and balances updated.'));
        });
    };
    const approveExpense = (expense, assignedOverride, onSuccess) => perform(async () => {
        requireManager();
        const assigned = assignedOverride || approvalWorkers[expense.id] || (employee !== 'all' ? employee : 'unassigned');
        const reference = doc(db, 'cash_expense_approvals', expense.id);
        const current = await getDoc(doc(db, 'expenses', expense.id));
        if (!current.exists()) throw new Error(text('لم يعد المصروف موجودًا.', 'Expense no longer exists.'));
        const record = { ...current.data(), id: current.id };
        const payload = { expenseId: expense.id, amount: roundMoney(ledgerNumber(record.amount)), currency: ledgerCurrency(record), date: ledgerDay(record.date || record.createdAt), workerId: assigned, status: 'approved', approvedByUid: auth.currentUser.uid, approvedAt: serverTimestamp() };
        if (payload.amount <= 0 || !validExpenseApproval(payload, [record])) throw new Error(text('المصروف ليس مصروفًا نقديًا صالحًا.', 'This is not a valid cash expense.'));
        await setDoc(reference, payload);
        setNotice(text('تم اعتماد خصم المصروف من عهدة الموظف المحدد فقط؛ لم يتغير سجل المصروف.', 'Expense approved against the selected employee custody. The expense record is unchanged.'));
        onSuccess?.();
    });
    const unapproveExpense = expense => perform(async () => {
        requireManager();
        await deleteDoc(doc(db, 'cash_expense_approvals', expense.id));
        setApprovalWorkers(previous => { const next = { ...previous }; delete next[expense.id]; return next; });
        setEditingExpenseId(null);
        setNotice(text('تم إلغاء اعتماد المصروف وإرجاع المبلغ إلى التسوية.', 'Expense approval was removed and the amount was returned to reconciliation.'));
    });
    const EmployeeSelect = ({ value, onChange, includeAll = false, disabled = isWorker }) => <select className={inputStyle} value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>{includeAll && <option value="all">{text('جميع الموظفين والعهدة', 'All employees and custody')}</option>}{employeeOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select>;
    const blocked = loading || Boolean(loadError);

    return <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className="space-y-5 font-['Cairo'] text-slate-900 dark:text-white">
        <header><h1 className="text-2xl font-black">{text('الحسابات والإيداعات', 'Accounts & Deposits')}</h1><p className="mt-2 text-sm font-bold leading-6 text-slate-500 dark:text-slate-300">{text('أرصدة الحسابات، توريد المبيعات واعتماد الإيداعات وتسوية عهدة الموظفين.', 'Account balances, sales handover, deposit approval and employee cash reconciliation.')}</p></header>
        <div className="grid gap-3 md:grid-cols-3">{[
            ['accounts', Landmark, 'أرصدة الحسابات والخزائن', 'Accounts & Wallets', 'blue'],
            ['deposits', ArrowDownToLine, 'توريد وإيداع المبيعات الشهرية', 'Cash Handover & Deposits', 'teal'],
            ['reconciliation', Scale, 'تسوية العهدة الشهرية', 'Monthly Reconciliation', 'amber']
        ].map(([id, Icon, ar, en, color], index) => <button key={id} onClick={() => setSection(id)} className={`flex items-center gap-3 rounded-2xl border p-4 text-start transition-colors ${section === id ? color === 'blue' ? 'border-blue-600 bg-blue-600 text-white' : color === 'teal' ? 'border-teal-600 bg-teal-600 text-white' : 'border-amber-500 bg-amber-500 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 dark:border-white/10 dark:bg-slate-900 dark:text-white'}`}>{React.createElement(Icon, { size: 25 })}<span><span className="block text-xs opacity-75">{text('الشاشة', 'Screen')} {index + 1}</span><span className="text-sm font-black">{text(ar, en)}</span></span></button>)}</div>
        <div className={`${panelStyle} grid items-end gap-3 sm:grid-cols-3`}><Field label={text('العملة — لا يتم خلط أرصدة العملات', 'Currency — balances are never mixed')}><select className={inputStyle} value={currency} onChange={event => setCurrency(event.target.value)}>{SUPPORTED_ACCOUNT_CURRENCIES.map(code => <option key={code} value={code}>{currencyLabel(code)}</option>)}</select></Field><Field label={text('شهر تسوية المبيعات', 'Sales settlement month')}><div className="flex items-center gap-2"><input type="text" inputMode="numeric" dir="ltr" aria-label={text('شهر تسوية المبيعات', 'Sales settlement month')} placeholder="YYYY/MM/DD" maxLength={10} pattern="[0-9]{4}/[0-9]{2}/[0-9]{2}" autoComplete="off" className={`${inputStyle} min-w-0 flex-1 text-right font-sans tabular-nums`} value={settlementDateInput} onChange={event => {
            const digits = event.target.value.replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit)).replace(/[۰-۹]/g, digit => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)).replace(/[^0-9]/g, '').slice(0, 8);
            const value = [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 8)].filter(Boolean).join('/');
            setSettlementDateInput(value);
        }} /><button type="button" className="inline-flex h-[42px] shrink-0 items-center justify-center rounded-xl bg-blue-600 px-3 text-sm font-black text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50" disabled={loading || Boolean(loadError)} onClick={() => {
            if (!validSettlementDate(settlementDateInput)) {
                setError(text('اكتب تاريخًا صحيحًا بصيغة YYYY/MM/DD ثم اضغط بحث.', 'Enter a valid date in YYYY/MM/DD format, then press Search.'));
                return;
            }
            setError('');
            setSettlementDate(settlementDateInput.replaceAll('/', '-'));
        }}>{text('بحث', 'Search')}</button></div></Field><Field label={text('الموظف / العهدة', 'Employee / custody')}><EmployeeSelect value={employee} onChange={setEmployee} includeAll={!isWorker} /></Field></div>
        {(error || loadError) && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700 dark:bg-red-950/50">{error || loadError}</div>}
        {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-bold text-emerald-700 dark:bg-emerald-950/50">{notice}</div>}
        {loading && !loadError ? <div className={`${panelStyle} flex items-center justify-center gap-3 py-14`}><Loader2 className="animate-spin" />{text('انتظار بيانات مؤكدة من الخادم… تحقق من الإنترنت إذا استمر الانتظار.', 'Waiting for confirmed server data… check your connection if this persists.')}</div> : blocked ? <div className={panelStyle}>{text('الأرصدة غير متاحة حتى اكتمال تحميل البيانات.', 'Balances are unavailable until all data loads.')}</div> : <>
            {section === 'accounts' && <>
                <div className="flex flex-wrap gap-2">{canManage && <><button className={buttonStyle} onClick={() => openModal('account')}><Plus size={17} />{text('إضافة حساب بنكي / خزينة', 'Add bank / treasury account')}</button><button className={buttonStyle} disabled={!activeAccounts.length} onClick={() => openModal('withdrawal')}>{text('تسجيل سحب', 'Record withdrawal')}</button><button className={buttonStyle} disabled={activeAccounts.length < 2} onClick={() => openModal('transfer')}><ArrowLeftRight size={17} />{text('تحويل بين الحسابات', 'Transfer between accounts')}</button></>}</div>
                {isWorker && <p className="rounded-xl bg-blue-50 p-4 text-xs font-bold text-blue-700">{text('تفاصيل أرصدة البنوك والسحوبات خاصة بالمدير. يمكنك متابعة عهدتك وتسجيل إيداعك ومراجعة حالته.', 'Bank balances and withdrawals are manager-only. You can track your cash custody and submit deposits.')}</p>}{!activeAccounts.length && <div className={panelStyle}><Landmark className="mb-3 text-blue-600" /><h2 className="font-black">{text('لم تُسجل حسابات بعد', 'No accounts registered yet')}</h2><p className="mt-2 text-sm leading-6 text-slate-500">{text('يضيف المدير الحساب الحقيقي ورصيده الافتتاحي وتاريخ بدايته. لا يتم افتراض أو اختراع رصيد بنكي.', 'The manager adds the actual account, opening balance and start date. Bank balances are not guessed.')}</p></div>}
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{accountBalances.filter(account => !account.archived && account.currency === currency).map(account => <div key={account.id} className={panelStyle}><div className="mb-4 flex items-start justify-between gap-2"><div><h3 className="font-black">{account.name}</h3><p className="mt-1 text-xs text-slate-500">{account.bankName} <span dir="ltr">{account.accountNumber}</span></p></div><div className="flex flex-col items-end gap-2"><Landmark className="text-blue-600" />{canManage && <CardActions text={text} disabled={busy} onEdit={() => editCard('account', account)} onDelete={() => confirmCardDelete('account', account)} />}</div></div><Metric title={text('رصيد الحساب', 'Account balance')} value={account.balance} currency={currencyLabel(account.currency)} color="blue" trimZeros /><dl className="mt-4 space-y-2 text-xs font-bold"><div className="flex items-center justify-between gap-3"><dt>{text('الرصيد الافتتاحي', 'Opening balance')}</dt><dd dir="ltr" className="flex min-w-[7.5rem] items-center justify-between gap-2"><span>{currencyLabel(account.currency)}</span><span dir="ltr">{formatExpenseAmount(account.openingBalance)}</span></dd></div><div className="flex items-center justify-between gap-3"><dt>{text('مبيعات إلكترونية مكتملة', 'Completed electronic sales')}</dt><dd dir="ltr" className="flex min-w-[7.5rem] items-center justify-between gap-2"><span>{currencyLabel(account.currency)}</span><span dir="ltr">{formatExpenseAmount(account.electronicSales)}</span></dd></div><div className="flex items-center justify-between gap-3"><dt>{text('إيداعات معتمدة', 'Approved deposits')}</dt><dd dir="ltr" className="flex min-w-[7.5rem] items-center justify-between gap-2"><span>{currencyLabel(account.currency)}</span><span dir="ltr">{formatExpenseAmount(account.approvedDeposits)}</span></dd></div><div className="flex items-center justify-between gap-3"><dt>{text('صافي السحب والتحويل', 'Net withdrawals / transfers')}</dt><dd dir="ltr" className="flex min-w-[7.5rem] items-center justify-between gap-2"><span>{currencyLabel(account.currency)}</span><span dir="ltr">{formatExpenseAmount(account.netMovements)}</span></dd></div></dl><p className="mt-4 text-xs text-slate-400">{text('بداية احتساب الحركات:', 'Movements since:')} <span dir="ltr">{account.openingDate}</span></p></div>)}{!cashBox.hidden && <div className={panelStyle}><div className="mb-4 flex items-center justify-between gap-2"><Wallet className="text-teal-600" />{canManage && <CardActions text={text} disabled={busy} onEdit={() => editCard('cash')} onDelete={() => confirmCardDelete('cash', cash)} />}</div><Metric title={cashBox.name} value={cash.difference} currency={currencyLabel(currency)} color={cash.difference < 0 ? 'amber' : 'teal'} trimZeros hint={text('الرصيد التراكمي لجميع الأشهر: المبيعات النقدية − المصروفات الموافق عليها − الإيداعات المعتمدة.', 'Cumulative custody: cash sales − approved expenses − approved deposits.')} /><p className="mt-4 text-xs leading-6 text-slate-500">{text('الإيداع الجزئي يخفض العهدة بمبلغه فقط. تصفّر العهدة عند توريد كامل المبلغ، ولا يغيّر الإيداع المعلّق أي رصيد.', 'A partial deposit only reduces custody by its amount. Pending deposits never change balances.')}</p></div>}{false && canManage && <div className="rounded-2xl border border-red-200/70 bg-gradient-to-br from-red-500/90 via-rose-500/85 to-red-700/90 p-5 text-white shadow-sm backdrop-blur-sm"><div className="mb-4 flex items-start justify-between gap-3"><div><h3 className="text-sm font-black">{text('مصاريف الشحن والجمارك', 'Shipping & Customs Expenses')}</h3><p className="mt-1 text-xs font-bold text-white/80">{text('دفعات المالك من الإيداعات البنكية المعتمدة', 'Owner payments from approved bank deposits')}</p></div><Truck size={25} /></div>{shippingReady ? <><div className="flex flex-wrap items-baseline gap-2"><strong dir="ltr" className="text-2xl font-black tabular-nums">{formatAmount(shippingTotal)}</strong><span className="text-xs font-bold">{currencyLabel(currency)}</span></div><p className="mt-3 text-xs font-bold leading-5 text-white/80">{text(`المتاح من الإيداعات المعتمدة: ${money(shippingAvailable)}`, `Available from approved deposits: ${money(shippingAvailable)}`)}</p></> : <p role={shippingError ? 'alert' : 'status'} className="rounded-xl bg-white/15 p-3 text-xs font-bold leading-6">{shippingError || text('جارِ تحميل سجل الشحن والجمارك…', 'Loading shipping/customs records…')}</p>}{canManage && <button type="button" className="mt-4 inline-flex items-center gap-2 rounded-xl bg-white px-3 py-2 text-xs font-black text-red-700 hover:bg-red-50" onClick={() => openModal('shipping-expense')} disabled={busy || !shippingReady || Boolean(shippingError) || shippingAvailable <= 0}><Plus size={15} />{text('تسجيل دفعة شحن أو جمارك', 'Record shipping/customs payment')}</button>}</div>}</div>
                <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-xs font-bold leading-6 text-blue-800 dark:border-blue-500/20 dark:bg-blue-950/40 dark:text-blue-200">{text('هذه أرصدة محاسبية من سجلات النظام، وليست اتصالًا مباشرًا بالبنك. تُحتسب المبيعات الإلكترونية للحساب عند اكتمال الفاتورة وارتباط طريقة الدفع به. تُستبعد مدفوعات محفظة العميل من النقد الجديد، ولا تُضاف سندات القبض عشوائيًا.', 'These are system ledger balances, not a live bank connection. Completed electronic sales use their linked payment account. Customer-wallet debits are not new cash. Receipt bonds are not added indiscriminately.')}</div>
                {data.movements.length > 0 && <div className={panelStyle}><h2 className="mb-4 font-black">{text('سجل السحب والتحويلات', 'Withdrawal and transfer log')}</h2><div className="space-y-3">{data.movements.filter(item => item.currency === currency).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)).map(item => <div key={item.id} className="flex flex-wrap justify-between gap-2 rounded-xl border border-slate-100 p-3 text-xs font-bold dark:border-white/10"><span>{accountName(item.fromAccountId)} {item.toAccountId ? `← ${accountName(item.toAccountId)}` : text('— سحب', '— withdrawal')}<span className="mt-1 block text-slate-500">{item.notes}</span></span><span dir="ltr">{money(item.amount, item.currency)}<span className="mt-1 block text-slate-500">{item.date}</span></span></div>)}</div></div>}
            </>}
            {section === 'deposits' && <>
                <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-black">{text('توريد وإيداع المبيعات الشهرية', 'Monthly cash handover & deposits')}</h2><button className={buttonStyle} onClick={() => openModal('deposit')} disabled={!activeAccounts.length || busy}><Plus size={17} />{text('تسجيل إيداع بنكي جديد', 'Record bank deposit')}</button></div>
                <div className="grid gap-3 sm:grid-cols-3"><Metric title={text('المودع المعتمد', 'Approved deposits')} value={reconciliation.deposited} currency={currencyLabel(currency)} color="green" trimZeros /><Metric title={text('إيداعات معلّقة', 'Pending deposits')} value={shownDeposits.filter(item => item.status === 'pending').reduce((sum, item) => sum + ledgerNumber(item.amount), 0)} currency={currencyLabel(currency)} color="amber" trimZeros /><Metric title={text('باقي عهدة الشهر', 'Remaining monthly custody')} value={reconciliation.difference} currency={currencyLabel(currency)} color={reconciliation.difference > 0 ? 'red' : 'green'} trimZeros /></div>
                <div className={`${panelStyle} overflow-x-auto`}><table className="w-full min-w-[760px] table-fixed text-start text-xs"><colgroup><col className="w-[12%]" /><col className="w-[17%]" /><col className="w-[19%]" /><col className="w-[15%]" /><col className="w-[13%]" /><col className="w-[11%]" /><col className="w-[13%]" /></colgroup><thead><tr className="border-b border-slate-200 text-slate-500 dark:border-white/10">{[text('الموظف', 'Employee'), text('الحساب البنكي', 'Bank account'), text('التاريخ / شهر التسوية', 'Date / settlement month'), text('المبلغ', 'Amount'), text('الإيصال', 'Receipt'), text('الحالة', 'Status'), text('الإجراءات', 'Actions')].map((label, index) => <th key={label} className="whitespace-nowrap p-3 text-center font-black">{label}</th>)}</tr></thead><tbody>{shownDeposits.map(item => <tr key={item.id} className="border-b border-slate-100 align-middle last:border-0 dark:border-white/5"><td className="p-3 text-center font-bold"><div className="whitespace-nowrap leading-5">{employeeName(item.workerId)}</div></td><td className="p-3 align-top text-center font-bold"><div className="whitespace-nowrap leading-5">{accountName(item.accountId)}</div></td><td className="p-3 align-top text-center font-bold" dir="ltr"><div className="whitespace-nowrap leading-5">{item.date} / {item.settlementMonth}</div></td><td className="p-3 align-top text-center font-black text-red-600"><div className="flex items-center justify-center gap-2 whitespace-nowrap" dir="ltr"><span className="text-xs font-bold">{currencyLabel(item.currency)}</span><span className="font-black">{formatExpenseAmount(item.amount)}</span></div></td><td className="p-3 align-top text-center"><div className="flex items-start justify-center"><button type="button" aria-label={text('فتح صورة الإيصال', 'Open receipt image')} disabled={busy || (isWorker && item.createdByUid !== auth.currentUser?.uid)} onClick={() => showReceipt(item)} className="block"><img src={receiptPreviews[item.id]} alt={text('صورة الإيصال', 'Receipt image')} className="h-16 w-24 rounded-lg border border-slate-200 object-cover shadow-sm transition hover:scale-105 dark:border-white/10" /></button></div></td><td className="p-3 text-center"><span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 font-black ${item.status === 'approved' ? 'bg-emerald-100 text-emerald-700' : item.status === 'rejected' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>{item.status === 'approved' ? <CheckCircle2 size={13} /> : <Clock3 size={13} />}{item.status === 'approved' ? text('معتمد', 'Approved') : item.status === 'rejected' ? text('مرفوض', 'Rejected') : text('معلّق', 'Pending')}</span></td><td className="p-3 text-center"><div className="flex min-w-[125px] flex-wrap items-center justify-center gap-1.5">{canManage && item.status === 'pending' && <><button type="button" disabled={busy} className="rounded-lg bg-emerald-600 px-2 py-1.5 text-[11px] font-black text-white disabled:opacity-50" onClick={() => showReceipt(item, true)}>{text('اعتماد', 'Approve')}</button><button type="button" disabled={busy} className="rounded-lg bg-red-50 px-2 py-1.5 text-[11px] font-bold text-red-600" onClick={() => { setDraft(item); setModal('reject'); }}>{text('رفض', 'Reject')}</button></>}{canManage && <><button type="button" aria-label={text('تعديل الإيداع', 'Edit deposit')} title={text('تعديل الإيداع', 'Edit deposit')} disabled={busy} className="rounded-lg bg-blue-500/10 p-1.5 text-blue-600 transition hover:bg-blue-500/20 disabled:cursor-not-allowed disabled:opacity-40" onClick={() => editDeposit(item)}><Pencil size={14} /></button><button type="button" aria-label={text('حذف الإيداع', 'Delete deposit')} title={text('حذف الإيداع', 'Delete deposit')} disabled={busy} className="rounded-lg bg-red-500/10 p-1.5 text-red-600 transition hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40" onClick={() => deleteDeposit(item)}><Trash2 size={14} /></button></>}</div></td></tr>)}</tbody></table>{!shownDeposits.length && <p className="py-10 text-center text-sm font-bold text-slate-500">{text('لا توجد إيداعات لهذه الفترة والعهدة.', 'No deposits for this month and custody.')}</p>}</div>
            </>}
            {section === 'reconciliation' && <>
                <h2 className="text-lg font-black">{text('تسوية العهدة وكشف العجز / الزيادة', 'Cash reconciliation — shortage / surplus')}</h2>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Metric title={text('المبيعات النقدية المكتملة', 'Completed cash sales')} value={reconciliation.salesTotal} currency={currencyLabel(currency)} trimZeros /><Metric title={text('مصروفات العهدة الموافق عليها', 'Approved custody expenses')} value={reconciliation.expenseTotal} currency={currencyLabel(currency)} color="amber" trimZeros /><Metric title={text('المطلوب من الموظف', 'Required handover')} value={reconciliation.required} currency={currencyLabel(currency)} color="purple" trimZeros /><Metric title={text('المودع فعليًا والمعتمد', 'Actually deposited & approved')} value={reconciliation.deposited} currency={currencyLabel(currency)} color="green" trimZeros /></div>
                <div className="relative"><Metric title={reconciliation.difference > 0 ? text('عجز / مبلغ لم يتم توريده', 'Shortage / cash not handed over') : reconciliation.difference < 0 ? text('زيادة في التوريد', 'Handover surplus') : text('تمت التسوية بالكامل', 'Fully reconciled')} value={Math.abs(reconciliation.difference)} currency={currencyLabel(currency)} color={reconciliation.difference > 0 ? 'red' : 'green'} trimZeros hint={text('الفرق = المبيعات النقدية − المصروفات الموافق عليها − الإيداعات المعتمدة لنفس شهر المبيعات. لا يُرحّل عجز الشهر السابق كأنه مبيعات جديدة.', 'Difference = cash sales − approved expenses − approved deposits for the same sales month. Previous deficits are not counted as new sales.')} />{canManage && <button type="button" disabled={busy || reconciliationBase.difference <= 0} onClick={() => openModal('owner-cash')} className="absolute left-5 top-5 inline-flex items-center gap-1.5 rounded-lg border-2 border-white bg-white px-3 py-2 text-xs font-black text-red-700 shadow-md transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60"><Pencil size={14} />{text('تعديل العجز', 'Adjust shortage')}</button>}{ownerCashReceived > 0 && <p className="absolute bottom-2 left-5 rounded-lg bg-cyan-500/80 px-3 py-1.5 text-sm font-black text-white shadow-sm">{text('مبلغ استلمه المالك وخصمه من العجز:', 'Owner cash received and deducted:')} <span dir="ltr" className="inline-flex items-center gap-1 whitespace-nowrap">{formatOwnerCashAmount(ownerCashReceived)} {currencyLabel(currency)}</span></p>}</div>
                {failedApprovals.length > 0 && <div className="rounded-xl bg-amber-50 p-4 text-sm font-bold text-amber-800"><AlertTriangle className="mb-2" />{text('تم تعديل أو حذف مصروف سبق اعتماده؛ توقف خصمه من العهدة حتى مراجعة بياناته واعتماده من جديد.', 'A previously approved expense was edited or deleted. Its custody deduction is suspended until reviewed and approved again.')}</div>}
                {canManage && <div className={panelStyle}><h3 className="mb-2 font-black">{text('اعتماد المصروفات المدفوعة من عهدة الموظف', 'Approve expenses paid from employee custody')}</h3><p className="mb-4 text-xs leading-6 text-slate-500">{text('لا يُخصم أي مصروف تلقائيًا لمجرد تسجيله. حدد الموظف ووافق على أنه دُفع من درج المبيعات؛ يسجل المصروف مرة واحدة فقط.', 'An expense is not deducted merely because it exists. Select the employee and approve payment from their cash drawer. Each expense is counted once.')}</p><div className="space-y-3">{monthExpenses.map(expense => { const approval = data.approvals.find(item => item.expenseId === expense.id); const approved = approval && validExpenseApproval(approval, data.expenses); return <div key={expense.id} className="grid items-center gap-3 rounded-xl border border-slate-100 p-3 sm:grid-cols-[1fr_240px_auto] dark:border-white/10"><div><p className="text-sm font-black">{expense.title || expense.category}</p><p className="mt-1 text-xs text-slate-500">{formatExpenseAmount(expense.amount)} {currencyLabel(ledgerCurrency(expense))} — <span dir="ltr">{ledgerDay(expense.date || expense.createdAt)}</span></p>{approved && <p className="mt-1 text-xs font-bold text-emerald-600">{text('معتمد لعهدة:', 'Approved against:')} {employeeName(approval.workerId)}</p>}</div><EmployeeSelect value={approvalWorkers[expense.id] || approval?.workerId || (employee === 'all' ? 'unassigned' : employee)} disabled={Boolean(approved) && editingExpenseId !== expense.id} onChange={id => { setApprovalWorkers(previous => ({ ...previous, [expense.id]: id })); if (approved && editingExpenseId === expense.id) approveExpense(expense, id, () => setEditingExpenseId(null)); }} /><div className="flex items-center justify-center gap-1.5">{approved && editingExpenseId === expense.id ? <select aria-label={text('حالة اعتماد المصروف', 'Expense approval status')} defaultValue="approved" className="h-[42px] rounded-xl border border-slate-200 bg-slate-100 px-3 text-sm font-black text-slate-700 outline-none focus:border-blue-500" disabled={busy} onChange={event => { if (event.target.value === 'unapproved') unapproveExpense(expense); else setEditingExpenseId(null); }}><option value="approved">{text('معتمد', 'Approved')}</option><option value="unapproved">{text('غير معتمد', 'Not approved')}</option></select> : <button className={buttonStyle} disabled={busy || Boolean(approved)} onClick={() => approveExpense(expense)}>{approved ? text('معتمد', 'Approved') : text('موافقة وخصم من العهدة', 'Approve custody deduction')}</button>}{approved && <button type="button" aria-label={text('تعديل موظف العهدة', 'Edit custody employee')} title={text('تعديل موظف العهدة', 'Edit custody employee')} className="rounded-lg bg-blue-500/10 p-2 text-blue-600 transition hover:bg-blue-500/20 disabled:cursor-not-allowed disabled:opacity-40" disabled={busy} onClick={() => setEditingExpenseId(expense.id)}><Pencil size={16} /></button>}</div></div>; })}{!monthExpenses.length && <p className="py-6 text-center text-xs text-slate-500">{text('لا توجد مصروفات نقدية في هذا الشهر.', 'No cash expenses this month.')}</p>}</div></div>}
            </>}
        </>}
            {modal && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm"><div role="dialog" aria-modal="true" aria-label={text('تفاصيل العملية', 'Operation details')} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 sm:p-7 dark:bg-slate-900"><div className="mb-5 flex items-center justify-between"><h2 className="text-lg font-black">{modal === 'owner-cash' ? text('تعديل مبلغ استلمه المالك من العجز', 'Adjust owner cash received from shortage') : modal === 'edit-account' ? text('تعديل الحساب / الخزينة', 'Edit account / treasury') : modal === 'edit-cash-box' ? text('تعديل صندوق عهدة المبيعات', 'Edit cash-box card') : modal === 'delete-card' ? text('تأكيد حذف البطاقة', 'Confirm card deletion') : modal === 'edit-deposit' ? text('تعديل بيانات الإيداع', 'Edit deposit') : modal === 'delete-deposit' ? text('تأكيد حذف الإيداع', 'Confirm deposit deletion') : modal === 'account' ? text('إضافة حساب بنكي / خزينة', 'Add bank / treasury account') : modal === 'deposit' ? text('تسجيل إيداع بنكي جديد', 'New bank deposit') : modal === 'shipping-expense' ? text('تسجيل دفعة شحن أو جمارك', 'Record shipping/customs payment') : modal === 'approve' ? text('مراجعة واعتماد الإيداع', 'Review and approve deposit') : modal === 'reject' ? text('رفض الإيداع', 'Reject deposit') : modal === 'transfer' ? text('تحويل بين الحسابات', 'Account transfer') : text('تسجيل سحب', 'Record withdrawal')}</h2><button aria-label={text('إغلاق', 'Close')} disabled={busy} onClick={() => { setModal(null); setError(''); }} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X size={20} /></button></div>
            {modal === 'owner-cash' && <form onSubmit={saveOwnerCash} className="space-y-4"><div className="grid gap-4 sm:grid-cols-2"><Field label={<>{text('الموظف صاحب العهدة', 'Employee responsible for custody')} <span className="text-red-600">*</span></>}><select required className={inputStyle} value={draft.ownerWorkerId || ''} onChange={event => setDraft({ ...draft, ownerWorkerId: event.target.value })}><option value="">{text('اختر العامل', 'Choose employee')}</option>{employeeOptions.filter(item => item.id !== 'unassigned').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field><Field label={<>{text('المبلغ المستلم من الموظف (ريال يمني)', 'Amount received from employee (Yemeni rial)')} <span className="text-red-600">*</span></>}><input required min="0" inputMode="decimal" className={`${inputStyle} h-[52px]`} value={formatEditableAmount(draft.amount)} onChange={event => setDraft({ ...draft, amount: formatEditableAmount(event.target.value) })} /></Field></div><Field label={text('ملاحظة (اختياري)', 'Note (optional)')}><textarea rows={2} maxLength={500} className={inputStyle} value={draft.notes || ''} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></Field><p className="rounded-xl bg-blue-50 p-3 text-xs font-bold leading-6 text-blue-800 dark:bg-blue-950/40 dark:text-blue-200">{text(`سيتم خصم المبلغ من عجز ${month} للعامل المحدد فقط. الحد الأقصى الحالي: ${formatAmount(Math.max(0, reconciliationBase.difference))} ${currencyLabel(currency)}. لا يدخل هذا المبلغ في المصروفات أو رصيد البنك.`, `This amount reduces the ${month} shortage for the selected employee only. Current maximum: ${formatAmount(Math.max(0, reconciliationBase.difference))} ${currencyLabel(currency)}. It does not enter expenses or bank balance.`)}</p><button className={buttonStyle} disabled={busy}>{busy ? text('جارِ الحفظ...', 'Saving...') : text('حفظ وخصم من العجز', 'Save and deduct from shortage')}</button></form>}
            {modal === 'shipping-expense' && <form onSubmit={saveShippingExpense} className="space-y-4"><div className="grid gap-4 sm:grid-cols-2"><Field label={text('المبلغ المدفوع', 'Paid amount')}><input required inputMode="decimal" className={inputStyle} value={draft.amount} onChange={event => setDraft({ ...draft, amount: event.target.value.replace(/[^0-9٠-٩.,٫٬]/g, '') })} /></Field><Field label={text('العملة', 'Currency')}><select className={inputStyle} value={draft.currency} onChange={event => setDraft({ ...draft, currency: event.target.value })}>{SUPPORTED_ACCOUNT_CURRENCIES.map(code => <option key={code} value={code}>{currencyLabel(code)}</option>)}</select></Field><Field label={text('تاريخ الدفع', 'Payment date')}><input required type="date" max={today()} className={inputStyle} value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} /></Field><Field label={text('شركة الشحن أو الجمارك', 'Shipping or customs company')}><input required maxLength={150} className={inputStyle} value={draft.company} onChange={event => setDraft({ ...draft, company: event.target.value })} /></Field></div><Field label={text('البيان / رقم الشحنة (اختياري)', 'Description / shipment number (optional)')}><textarea maxLength={1000} className={inputStyle} value={draft.notes} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></Field><p className="rounded-xl bg-orange-50 p-3 text-xs font-bold leading-6 text-orange-800 dark:bg-orange-950/40 dark:text-orange-200">{text(`سيُسجل المبلغ من الإيداعات البنكية المعتمدة فقط. المتاح حاليًا: ${money(Math.max(0, approvedDepositsTotal(draft.currency) - data.shippingExpenses.filter(item => item.currency === draft.currency).reduce((sum, item) => sum + ledgerNumber(item.amount), 0)), draft.currency)}`, 'The amount will be recorded only against approved bank deposits.')}</p><button className={buttonStyle} disabled={busy || !shippingReady || Boolean(shippingError)}>{busy ? text('جارِ الحفظ...', 'Saving...') : text('حفظ دفعة الشحن والجمارك', 'Save shipping/customs payment')}</button></form>}
            {(modal === 'account' || modal === 'edit-account') && <form onSubmit={saveAccount} className="space-y-4"><div className="grid gap-4 sm:grid-cols-2"><Field label={text('اسم الحساب / الخزينة', 'Account / treasury name')}><input required maxLength={100} className={inputStyle} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></Field><Field label={text('اسم البنك (اختياري للخزينة)', 'Bank name (optional for treasury)')}><input maxLength={100} className={inputStyle} value={draft.bankName} onChange={event => setDraft({ ...draft, bankName: event.target.value })} /></Field><Field label={text('رقم الحساب (اختياري)', 'Account number (optional)')}><input maxLength={100} dir="ltr" className={inputStyle} value={draft.accountNumber} onChange={event => setDraft({ ...draft, accountNumber: event.target.value })} /></Field><Field label={text('عملة الحساب', 'Account currency')}><select className={inputStyle} value={draft.currency} disabled={modal === 'edit-account'} onChange={event => setDraft({ ...draft, currency: event.target.value })}>{SUPPORTED_ACCOUNT_CURRENCIES.map(code => <option key={code} value={code}>{currencyLabel(code)}</option>)}</select></Field><Field label={text('الرصيد قبل بداية يوم الافتتاح', 'Balance before opening day')}><input required inputMode="decimal" className={inputStyle} value={draft.openingBalance} onChange={event => setDraft({ ...draft, openingBalance: event.target.value.replace(/[^0-9٠-٩.,٫٬]/g, '') })} /></Field><Field label={text('تاريخ بداية الحساب', 'Account opening date')}><input required type="date" max={today()} className={inputStyle} value={draft.openingDate} onChange={event => setDraft({ ...draft, openingDate: event.target.value })} /></Field></div><div><p className="mb-2 text-xs font-black">{text('طرق الدفع الإلكترونية المرتبطة بهذا الحساب', 'Electronic payment methods linked to this account')}</p><p className="mb-3 text-xs leading-5 text-slate-500">{text('اختر فقط الطرق التي تصل مبالغها إلى هذا الحساب فعليًا. عند اكتمال فاتورتها تضاف تلقائيًا. لا تختَر التواصل عبر واتساب أو الدفع عند الاستلام.', 'Link only payment methods actually received in this account. Completed invoices credit it automatically. Do not link WhatsApp contact or cash on delivery.')}</p><div className="flex flex-wrap gap-3">{paymentOptions.map(method => <label key={method.id} className="flex items-center gap-2 rounded-lg border border-slate-200 p-2 text-xs font-bold dark:border-white/10"><input type="checkbox" disabled={modal === 'edit-account'} checked={draft.paymentMethods.includes(method.id)} onChange={event => setDraft({ ...draft, paymentMethods: event.target.checked ? [...draft.paymentMethods, method.id] : draft.paymentMethods.filter(id => id !== method.id) })} />{method.name}</label>)}</div></div>{modal === 'edit-account' && <p className="rounded-xl bg-blue-50 p-3 text-xs leading-6 text-blue-800 dark:bg-blue-950/40 dark:text-blue-200">{text('العملة وطرق الدفع تبقى مرتبطة بالحساب لحماية سجل المبيعات. تصحيح الرصيد الافتتاحي أو تاريخ البداية يعيد حساب رصيد هذا الحساب فقط، دون تغيير الفواتير أو التقارير المالية.', 'Currency and payment routes remain linked to protect sales history. Correcting opening balance or date recalculates only this account, without changing invoices or financial reports.')}</p>}<button className={buttonStyle} disabled={busy}>{busy ? text('جارِ الحفظ...', 'Saving...') : modal === 'edit-account' ? text('حفظ التعديل', 'Save changes') : text('حفظ الحساب', 'Save account')}</button></form>}
            {modal === 'edit-cash-box' && <form onSubmit={event => { event.preventDefault(); saveCashBox(false); }} className="space-y-4"><Field label={text('اسم صندوق العهدة', 'Cash-box name')}><input required maxLength={100} className={inputStyle} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></Field><p className="rounded-xl bg-blue-50 p-3 text-xs font-bold leading-6 text-blue-800 dark:bg-blue-950/40 dark:text-blue-200">{text('رصيد العهدة محسوب تلقائيًا من المبيعات والمصروفات والإيداعات المعتمدة؛ تعديل الاسم لا يغيّر أي مبلغ.', 'Custody is calculated from sales, approved expenses and deposits. Renaming does not change any amount.')}</p><button className={buttonStyle} disabled={busy}>{busy ? text('جارِ الحفظ...', 'Saving...') : text('حفظ التعديل', 'Save changes')}</button></form>}
            {modal === 'delete-card' && <div className="space-y-4"><p className="font-black">{draft.name}</p><p className="rounded-xl bg-red-50 p-3 text-sm font-bold leading-6 text-red-800 dark:bg-red-950/40 dark:text-red-200">{draft.target === 'account' ? text('هل تريد حذف بطاقة هذا الحساب؟ سيُؤرشف الحساب ويُمنع تسجيل إيداعات وحركات جديدة عليه، دون حذف المبيعات أو الإيداعات أو الحركات السابقة أو تغيير التقارير المالية.', 'Remove this account card? The account will be archived and closed to new deposits and movements. Saved sales, deposits, movements and financial reports are not deleted or changed.') : text('هل تريد حذف بطاقة صندوق العهدة من العرض؟ لن تُحذف المبيعات أو الإيداعات، ولن يتغير حساب العهدة أو التسوية الشهرية.', 'Remove the cash-box card from display? Sales and deposits remain saved; custody and monthly reconciliation are unchanged.')}</p><div className="flex gap-2"><button type="button" disabled={busy} className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-black text-white hover:bg-red-700 disabled:opacity-50" onClick={deleteCard}>{busy ? text('جارِ الحذف...', 'Deleting...') : text('تأكيد الحذف', 'Confirm deletion')}</button><button type="button" disabled={busy} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold dark:border-white/10" onClick={() => setModal(null)}>{text('إلغاء', 'Cancel')}</button></div></div>}
            {modal === 'edit-deposit' && <form onSubmit={saveDepositEdit} className="space-y-4"><div className="grid gap-4 sm:grid-cols-2"><Field label={text('الحساب البنكي', 'Bank account')}><select required className={inputStyle} value={draft.accountId || ''} onChange={event => setDraft({ ...draft, accountId: event.target.value })}>{activeAccounts.map(account => <option key={account.id} value={account.id}>{account.name} — {currencyLabel(account.currency)}</option>)}</select></Field><Field label={text('الموظف صاحب العهدة', 'Employee responsible for custody')}><EmployeeSelect value={draft.workerId || ''} onChange={id => setDraft({ ...draft, workerId: id })} /></Field><Field label={text('المبلغ المودع', 'Deposited amount')}><input required inputMode="decimal" className={inputStyle} value={draft.amount || ''} onChange={event => setDraft({ ...draft, amount: event.target.value.replace(/[^0-9٠-٩.,٫٬]/g, '') })} /></Field><Field label={text('تاريخ الإيداع الفعلي', 'Actual bank deposit date')}><input required type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="YYYY-MM-DD" pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}" className={`${inputStyle} text-right font-sans tabular-nums`} value={draft.date || ''} onChange={event => setDraft({ ...draft, date: event.target.value.replace(/[^0-9-]/g, '').slice(0, 10) })} /></Field><Field label={text('شهر المبيعات الذي يتم تسويته', 'Sales month being settled')}><input required type="text" inputMode="numeric" dir="ltr" maxLength={7} placeholder="YYYY-MM" pattern="[0-9]{4}-[0-9]{2}" className={`${inputStyle} text-right font-sans tabular-nums`} value={draft.settlementMonth || ''} onChange={event => setDraft({ ...draft, settlementMonth: event.target.value.replace(/[^0-9-]/g, '').slice(0, 7) })} /></Field><Field label={text('رقم إيصال البنك / مرجع العملية', 'Bank receipt / transaction reference')}><input required maxLength={100} dir="ltr" className={`${inputStyle} text-right font-sans`} value={draft.bankReference || ''} onChange={event => setDraft({ ...draft, bankReference: event.target.value.replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit)).toUpperCase().replace(/[^A-Z0-9_-]/g, '') })} /></Field></div><Field label={text('تغيير صورة السند', 'Change receipt image')}><div className="flex items-center gap-3"><label htmlFor="edit-deposit-receipt-file" className="inline-flex cursor-pointer items-center justify-center rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-black text-white transition hover:bg-blue-700">{text('اختيار صورة', 'Choose image')}</label><input id="edit-deposit-receipt-file" type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={event => setReceipt(event.target.files?.[0] || null)} />{receipt?.name && <span className="truncate text-xs font-bold text-slate-500">{receipt.name}</span>}</div></Field><Field label={text('ملاحظات', 'Notes')}><textarea rows={2} maxLength={1000} className={inputStyle} value={draft.notes || ''} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></Field><p className="rounded-xl bg-blue-50 p-3 text-xs font-bold leading-6 text-blue-800">{text('سيتم تحديث الإيداع وسجل التسوية المرتبط به معًا دون حذف أي فاتورة.', 'The deposit and linked handover will be updated together without deleting any invoice.')}</p><button className={buttonStyle} disabled={busy}>{busy ? text('جارِ الحفظ...', 'Saving...') : text('حفظ تعديل الإيداع', 'Save deposit changes')}</button></form>}
            {modal === 'delete-deposit' && <div className="space-y-4"><p className="font-black">{accountName(draft.accountId)} — {money(draft.amount, draft.currency)}</p><p className="rounded-xl bg-red-50 p-3 text-sm font-bold leading-6 text-red-800 dark:bg-red-950/40 dark:text-red-200">{text('هل تريد حذف هذا الإيداع؟ سيتم حذف سجل الإيداع وتسوية العهدة المرتبطة به فقط، ولن يتم حذف أي فاتورة مبيعات.', 'Delete this deposit? Only the deposit and its linked handover will be deleted; no sales invoice will be removed.')}</p><div className="flex gap-2"><button type="button" disabled={busy} className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-black text-white hover:bg-red-700 disabled:opacity-50" onClick={confirmDepositDelete}>{busy ? text('جارِ الحذف...', 'Deleting...') : text('تأكيد حذف الإيداع', 'Confirm deposit deletion')}</button><button type="button" disabled={busy} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold dark:border-white/10" onClick={() => setModal(null)}>{text('إلغاء', 'Cancel')}</button></div></div>}
        {modal === 'deposit' && <form onSubmit={saveDeposit} className="space-y-4"><div className="grid gap-4 sm:grid-cols-2"><Field label={text('الحساب البنكي', 'Bank account')}><select required className={inputStyle} value={draft.accountId} onChange={event => setDraft({ ...draft, accountId: event.target.value })}><option value="">{text('اختر الحساب', 'Choose account')}</option>{activeAccounts.map(account => <option key={account.id} value={account.id}>{account.name} — {currencyLabel(account.currency)}</option>)}</select></Field><Field label={text('الموظف صاحب العهدة', 'Employee responsible for custody')}><EmployeeSelect value={draft.workerId} onChange={id => setDraft({ ...draft, workerId: id })} /></Field><Field label={`${text('المبلغ المودع', 'Deposited amount')} (${currencyLabel(selectedAccount?.currency || currency)})`}><input required inputMode="decimal" className={inputStyle} value={draft.amount} onChange={event => setDraft({ ...draft, amount: event.target.value.replace(/[^0-9٠-٩.,٫٬]/g, '') })} /></Field><Field label={text('تاريخ الإيداع الفعلي', 'Actual bank deposit date')}><input required type="text" inputMode="numeric" dir="ltr" maxLength={10} placeholder="YYYY-MM-DD" pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}" className={`${inputStyle} text-right font-sans tabular-nums`} value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value.replace(/[^0-9-]/g, '').slice(0, 10) })} /></Field><Field label={text('شهر المبيعات الذي يتم تسويته', 'Sales month being settled')}><input required type="text" inputMode="numeric" dir="ltr" maxLength={7} placeholder="YYYY-MM" pattern="[0-9]{4}-[0-9]{2}" className={`${inputStyle} text-right font-sans tabular-nums`} style={{ fontVariantNumeric: 'lining-nums' }} value={draft.settlementMonth} onChange={event => setDraft({ ...draft, settlementMonth: event.target.value.replace(/[^0-9-]/g, '').slice(0, 7) })} /></Field><Field label={text('رقم إيصال البنك / مرجع العملية', 'Bank receipt / transaction reference')}><input required maxLength={100} dir="ltr" className={`${inputStyle} text-right font-sans`} value={draft.bankReference} onChange={event => setDraft({ ...draft, bankReference: event.target.value.replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit)).toUpperCase().replace(/[^A-Z0-9_-]/g, '') })} /></Field><Field label={text('صورة إيصال الإيداع البنكي', 'Bank receipt image')}><div className="flex items-center gap-3"><label htmlFor="deposit-receipt-file" className="inline-flex cursor-pointer items-center justify-center rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-black text-white transition hover:bg-blue-700">{text('اختيار صورة', 'Choose image')}</label><input id="deposit-receipt-file" required type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={event => setReceipt(event.target.files?.[0] || null)} />{receipt?.name && <span className="truncate text-xs font-bold text-slate-500">{receipt.name}</span>}</div></Field></div><Field label={text('ملاحظات', 'Notes')}><textarea rows={2} maxLength={1000} className={inputStyle} value={draft.notes} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></Field><p className="rounded-xl bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-800">{text('يُسجل الإيداع معلّقًا حتى يتحقق المدير من وصول المبلغ للبنك ويعتمده. صورة الإيصال تُحفظ داخل سجل الإيداع الخاص ولا تُرفع إلى رابط صور عام.', 'The deposit stays pending until the manager verifies the bank receipt and approves it. The receipt is stored privately in the deposit record, not a public image URL.')}</p><button className={buttonStyle} disabled={busy || !selectedAccount}>{busy ? text('جارِ الحفظ...', 'Saving...') : text('تسجيل الإيداع كمعلّق', 'Save pending deposit')}</button></form>}
            {(modal === 'withdrawal' || modal === 'transfer') && <form onSubmit={saveMovement} className="space-y-4"><Field label={text('من الحساب', 'From account')}><select required className={inputStyle} value={draft.fromAccountId} onChange={event => setDraft({ ...draft, fromAccountId: event.target.value, toAccountId: '' })}>{activeAccounts.map(account => <option key={account.id} value={account.id}>{account.name} — {currencyLabel(account.currency)}</option>)}</select></Field>{modal === 'transfer' && <Field label={text('إلى الحساب', 'To account')}><select required className={inputStyle} value={draft.toAccountId} onChange={event => setDraft({ ...draft, toAccountId: event.target.value })}><option value="">{text('اختر حساب الاستلام', 'Choose receiving account')}</option>{activeAccounts.filter(account => account.id !== draft.fromAccountId && account.currency === data.accounts.find(item => item.id === draft.fromAccountId)?.currency).map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></Field>}<div className="grid gap-4 sm:grid-cols-2"><Field label={text('المبلغ', 'Amount')}><input required inputMode="decimal" className={inputStyle} value={draft.amount} onChange={event => setDraft({ ...draft, amount: event.target.value.replace(/[^0-9٠-٩.,٫٬]/g, '') })} /></Field><Field label={text('تاريخ الحركة', 'Movement date')}><input required type="date" max={today()} className={inputStyle} value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} /></Field></div><Field label={text('سبب الحركة / البيان', 'Reason / description')}><textarea required maxLength={1000} className={inputStyle} value={draft.notes} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></Field><p className="text-xs leading-6 text-slate-500">{text('توثيق محاسبي للحركة المنفذة فعليًا خارج النظام؛ لا يرسل النظام أموالًا للبنك ولا يكرر المصروف في التقارير المالية.', 'An accounting record of a movement completed outside the app. It does not send bank funds or duplicate expenses in financial reports.')}</p><button className={buttonStyle} disabled={busy}>{text('تسجيل الحركة', 'Record movement')}</button></form>}
            {(modal === 'approve' || modal === 'reject') && <div className="space-y-4"><p className="font-black">{accountName(draft.accountId)} — {money(draft.amount, draft.currency)}</p><p className="text-sm font-bold text-slate-500">{employeeName(draft.workerId)} — <span dir="ltr">{draft.date}</span> — {text('شهر التسوية:', 'Settlement month:')} <span dir="ltr">{draft.settlementMonth}</span></p><p className="text-sm font-bold">{text('مرجع البنك:', 'Bank reference:')} <span dir="ltr">{draft.bankReference}</span></p>{draft.notes && <p className="text-sm">{draft.notes}</p>}{modal === 'approve' && <img src={draft.attachmentUrl} alt={text('إيصال الإيداع البنكي', 'Bank deposit receipt')} className="max-h-[45vh] w-full rounded-xl border object-contain" />}<p className="rounded-xl bg-amber-50 p-3 text-sm font-bold leading-6 text-amber-800">{modal === 'approve' ? text('اعتمد فقط بعد التأكد بنفسك من وصول هذا المبلغ إلى حسابك البنكي الفعلي. لا يمكن اعتماد الإيداع مرة ثانية أو تعديل المبلغ بعد الاعتماد.', 'Approve only after personally verifying the amount arrived in your bank account. Approval cannot be repeated and approved amounts cannot be edited.') : text('رفض الإيداع لا يغير رصيد البنك أو العهدة.', 'Rejecting does not change bank or custody balances.')}</p><button disabled={busy} className={modal === 'approve' ? 'rounded-xl bg-emerald-600 px-5 py-3 text-sm font-black text-white disabled:opacity-50' : 'rounded-xl bg-red-600 px-5 py-3 text-sm font-black text-white disabled:opacity-50'} onClick={() => changeDepositStatus(draft, modal === 'approve' ? 'approved' : 'rejected')}>{busy ? text('جارِ المعالجة...', 'Processing...') : modal === 'approve' ? text('تأكدت من وصول المبلغ — اعتماد الإيداع', 'Bank receipt verified — approve deposit') : text('تأكيد رفض الإيداع', 'Confirm rejection')}</button></div>}
            {error && <p role="alert" className="mt-4 text-sm font-bold text-red-600">{error}</p>}
        </div></div>}
        {preview && <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/70 p-4"><div role="dialog" aria-modal="true" aria-label={text('إيصال الإيداع', 'Deposit receipt')} className="max-h-[92vh] w-full max-w-3xl overflow-auto rounded-2xl bg-white p-4 dark:bg-slate-900"><div className="mb-4 flex justify-between"><h3 className="font-black">{text('إيصال الإيداع', 'Deposit receipt')} — {money(preview.amount, preview.currency)}</h3><button aria-label={text('إغلاق', 'Close')} onClick={() => setPreview(null)}><X /></button></div><img className="max-h-[78vh] w-full object-contain" src={preview.attachmentUrl} alt={text('صورة الإيصال البنكي', 'Bank receipt image')} /></div></div>}
    </div>;
};

export default AccountsDepositsView;
