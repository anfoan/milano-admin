import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, deleteDoc, doc, onSnapshot, runTransaction, setDoc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { Check, CheckCircle2, ChevronDown, Clock3, Gift, KeyRound, MapPin, Package, Pencil, Power, Printer, Save, Search, Trash2, Truck, Wallet, WalletMinimal, X } from 'lucide-react';
import { db } from '../../lib/firebase';
import { getOrderRewardWalletId, isCompletedOrderStatus, isOrderEligibleForWalletReward, syncWalletRewardForOrderStatus, WALLET_REWARD_MINIMUM_SAR, WALLET_REWARD_MINIMUM_YER } from '../../lib/walletRewards';
import { adjustCustomerWalletBalance, ensureWalletSpendLedgerForOrder, setCustomerWalletBalance } from '../../lib/walletLedger';
import { deleteCustomerOrderHistory, syncCustomerOrderHistory, syncCustomerOrderHistoryById } from '../../lib/customerOrderHistory';
import InvoiceTemplate from '../InvoiceTemplate';

const toMillis = value => value?.toMillis?.() || (value?.seconds ? value.seconds * 1000 : new Date(value || 0).getTime() || 0);
const WALLET_SAR_EXCHANGE_RATE = 140;
const walletCurrencyLabel = code => code === 'SAR' ? 'ريال سعودي' : 'ريال يمني';
const walletConvertedAmount = (value, code) => {
    const baseValue = Number(value || 0);
    const converted = code === 'SAR' ? baseValue / WALLET_SAR_EXCHANGE_RATE : baseValue;
    return Math.round(converted).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
};
const walletBaseAmount = (value, code) => Math.max(0, Number(value || 0) * (code === 'SAR' ? WALLET_SAR_EXCHANGE_RATE : 1));
const walletRewardMinimumText = order => String(order?.currency || order?.currencyCode || order?.formData?.currency || 'YER').toUpperCase() === 'SAR'
    ? `${WALLET_REWARD_MINIMUM_SAR.toLocaleString('en-US')} ريال سعودي`
    : `${WALLET_REWARD_MINIMUM_YER.toLocaleString('en-US')} ريال يمني`;
const isValidWalletPassword = value => /^[0-9]{4,6}$/.test(String(value || ''));
const hashWalletPassword = async password => {
    const bytes = new TextEncoder().encode(`milano-wallet-v1:${password}`);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
};
const normalizeWalletCustomerPhone = value => {
    const digits = String(value || '')
        .replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit))
        .replace(/[^0-9]/g, '');
    if (digits.startsWith('00967')) return digits.slice(5);
    return digits.startsWith('967') ? digits.slice(3) : digits;
};
const walletIdForCustomerPhone = value => {
    const phone = normalizeWalletCustomerPhone(value);
    return phone.length >= 7 ? `phone-${phone}` : '';
};
const customerName = order => order.formData?.name || order.customer?.name || order.customerName || order.name || 'عميل المتجر';
const customerPhone = order => normalizeWalletCustomerPhone(order.formData?.fullPhone || order.formData?.phone || order.customer?.phone || order.phone) || '---';
const orderDate = value => {
    const date = value?.toDate?.() || new Date(value || Date.now());
    if (Number.isNaN(date.getTime())) return '---';
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Riyadh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).formatToParts(date);
    const getPart = type => parts.find(part => part.type === type)?.value || '';
    const hour24 = Number(getPart('hour'));
    const hour12 = String(hour24 % 12 || 12).padStart(2, '0');
    return `${getPart('day')}/${getPart('month')}/${getPart('year')} ${hour12}:${getPart('minute')} ${hour24 < 12 ? 'ص' : 'م'}`;
};
const statusKey = status => {
    const value = String(status || '').toLowerCase();
    if (value.includes('return') || value.includes('مسترجع')) return 'returned';
    if (isCompletedOrderStatus(status)) return 'completed';
    if (value.includes('ship') || value.includes('توصيل')) return 'shipping';
    if (value.includes('process') || value.includes('تجهيز')) return 'processing';
    return 'new';
};
const statusText = key => ({ new: 'طلب جديد', processing: 'قيد التجهيز', shipping: 'قيد التوصيل', completed: 'مكتمل', returned: 'مسترجع' }[key] || 'طلب جديد');
const paymentText = (value, paymentSettings = {}) => {
    const method = String(value || '').toLowerCase();
    const customMethod = (Array.isArray(paymentSettings.custom_methods) ? paymentSettings.custom_methods : [])
        .find(item => String(item.id || '').toLowerCase() === method);
    if (customMethod) return customMethod.title || customMethod.name || customMethod.label || String(value);
    return ({
        cod: paymentSettings.cod_title || 'الدفع عند الاستلام',
        cash: 'نقدي / كاش',
        wallet: 'المحفظة',
        jib_wallet: 'محفظة جيب',
        bank: 'تحويل بنكي',
        whatsapp: paymentSettings.whatsapp_label || 'تحويل واتساب'
    }[method] || '---');
};
// Wallet invoice cards belong only to storefront checkout. POS and external
// invoices remain available in the main orders/receipts sections.
const isStorefrontInvoice = order => order?.isPOS !== true && order?.isExternal !== true;
const movementMeta = type => ({ reward: { label: 'مكافأة طلب مكتمل', tone: 'emerald', sign: '+' }, reward_reversal: { label: 'استرجاع مكافأة', tone: 'rose', sign: '-' }, credit: { label: 'إضافة رصيد', tone: 'blue', sign: '+' }, bonus: { label: 'رصيد تشجيعي', tone: 'violet', sign: '+' }, debit: { label: 'خصم رصيد', tone: 'rose', sign: '-' }, spend: { label: 'استخدام الرصيد في طلب', tone: 'rose', sign: '-' } }[type] || { label: 'حركة محفظة', tone: 'slate', sign: '' });

const WalletView = ({ generalSettings }) => {
    const [orders, setOrders] = useState([]);
    const [wallets, setWallets] = useState([]);
    const [walletTransactions, setWalletTransactions] = useState([]);
    const [customerCredentials, setCustomerCredentials] = useState([]);
    const [settings, setSettings] = useState({ defaultReward: 500, enabled: true });
    const [paymentSettings, setPaymentSettings] = useState({ custom_methods: [] });
    const [walletSettingsLoaded, setWalletSettingsLoaded] = useState(false);
    const [filter, setFilter] = useState('all');
    const [search, setSearch] = useState('');
    const [editingOrder, setEditingOrder] = useState(null);
    const [printingOrder, setPrintingOrder] = useState(null);
    const invoicePopupRef = useRef(null);
    const [rewarding, setRewarding] = useState('');
    const [deletingOrderId, setDeletingOrderId] = useState('');
    const [savingReward, setSavingReward] = useState(false);
    const [togglingWallet, setTogglingWallet] = useState(false);
    const [rewardModalOpen, setRewardModalOpen] = useState(false);
    const [notice, setNotice] = useState('');
    const [walletDisplayCurrency, setWalletDisplayCurrency] = useState('YER');
    const [managingWallet, setManagingWallet] = useState(null);
    const [savingWalletAdjustment, setSavingWalletAdjustment] = useState(false);
    const [customerDataOpen, setCustomerDataOpen] = useState(false);
    const [customerSearch, setCustomerSearch] = useState('');
    const [editingCustomerWallet, setEditingCustomerWallet] = useState(null);
    const [savingCustomerProfile, setSavingCustomerProfile] = useState(false);
    const [customerProfileError, setCustomerProfileError] = useState('');
    const [createWalletOpen, setCreateWalletOpen] = useState(false);
    const spendLedgerSyncRef = useRef(new Set());
    const rewardSyncPromisesRef = useRef(new Map());
    const customerHistorySyncRef = useRef(new Set());

    useEffect(() => {
        const stops = [
            onSnapshot(collection(db, 'orders'), snap => setOrders(snap.docs.map(item => ({ ...item.data(), id: item.id })).sort((a, b) => toMillis(b.createdAt || b.timestamp) - toMillis(a.createdAt || a.timestamp))), error => console.error('Wallet orders listener:', error)),
            onSnapshot(collection(db, 'customer_wallets'), snap => setWallets(snap.docs.map(item => ({ id: item.id, ...item.data() }))), error => console.error('Wallet balance listener:', error)),
            onSnapshot(collection(db, 'wallet_transactions'), snap => setWalletTransactions(snap.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))), error => console.error('Wallet transaction listener:', error)),
            onSnapshot(collection(db, 'wallet_customer_credentials'), snap => setCustomerCredentials(snap.docs.map(item => ({ id: item.id, ...item.data() }))), error => { console.error('Customer credentials listener:', error); setCustomerCredentials([]); }),
            onSnapshot(doc(db, 'settings', 'wallet'), snap => { if (snap.exists()) setSettings(previous => ({ ...previous, ...snap.data() })); setWalletSettingsLoaded(true); }, error => { console.error('Wallet settings listener:', error); setWalletSettingsLoaded(true); }),
            onSnapshot(doc(db, 'settings', 'payments'), snap => { if (snap.exists()) setPaymentSettings(snap.data()); }, error => console.error('Payment settings listener:', error))
        ];
        return () => stops.forEach(stop => stop());
    }, []);

    const storeOrders = useMemo(() => orders.filter(isStorefrontInvoice), [orders]);
    const completedOrders = useMemo(() => storeOrders.filter(order => statusKey(order.status) === 'completed'), [storeOrders]);
    const inProgressOrders = useMemo(() => storeOrders.filter(order => statusKey(order.status) !== 'completed'), [storeOrders]);
    const totalInvoiceValue = useMemo(() => storeOrders.reduce((sum, order) => sum + Number(order.total || 0), 0), [storeOrders]);
    // This is the actual current balance held by all customer wallets.
    // It includes completed-order rewards and admin credits, less wallet usage
    // and any reversed rewards, because each movement updates wallet.balance.
    const totalCustomerWalletBalance = useMemo(() => wallets.reduce((sum, wallet) => {
        return sum + Math.max(0, Number(wallet.balance || 0));
    }, 0), [wallets]);
    const walletMap = useMemo(() => new Map(wallets.map(wallet => [wallet.walletId || wallet.id, wallet])), [wallets]);
    const visibleOrders = useMemo(() => storeOrders.filter(order => {
        const key = `${order.orderId || ''} ${customerName(order)} ${customerPhone(order)}`.toLowerCase();
        const filterMatch = filter === 'all' || (filter === 'completed' ? statusKey(order.status) === 'completed' : statusKey(order.status) !== 'completed');
        return filterMatch && key.includes(search.trim().toLowerCase());
    }), [storeOrders, filter, search]);
    const visibleWallets = useMemo(() => wallets.filter(wallet => `${wallet.customerName || ''} ${wallet.phone || ''} ${wallet.walletId || wallet.id || ''}`.toLowerCase().includes(search.trim().toLowerCase())), [wallets, search]);
    const customerWallets = useMemo(() => wallets
        .filter(wallet => normalizeWalletCustomerPhone(wallet.phone).length >= 7)
        .filter(wallet => `${wallet.customerName || ''} ${wallet.phone || ''}`.toLowerCase().includes(customerSearch.trim().toLowerCase()))
        .sort((a, b) => toMillis(b.createdAt || b.updatedAt) - toMillis(a.createdAt || a.updatedAt)), [wallets, customerSearch]);
    const customerCredentialMap = useMemo(() => new Map(customerCredentials.map(credential => [credential.walletId || credential.id, credential])), [customerCredentials]);
    const recentWalletTransactions = useMemo(() => walletTransactions.slice(0, 8), [walletTransactions]);
    const walletCurrencyText = walletCurrencyLabel(walletDisplayCurrency);
    const walletEnabled = settings.enabled !== false;
    const walletAmount = value => walletConvertedAmount(value, walletDisplayCurrency);
    const toWalletBase = value => walletBaseAmount(value, walletDisplayCurrency);
    const syncRewardOnce = (orderId, status) => {
        const existing = rewardSyncPromisesRef.current.get(orderId);
        if (existing) return existing;
        let promise;
        promise = syncWalletRewardForOrderStatus(orderId, status).finally(() => {
            if (rewardSyncPromisesRef.current.get(orderId) === promise) rewardSyncPromisesRef.current.delete(orderId);
        });
        rewardSyncPromisesRef.current.set(orderId, promise);
        return promise;
    };

    useEffect(() => {
        if (!notice.startsWith('لن يتم إيداع مكافأة العميل')) return undefined;
        const timeout = window.setTimeout(() => setNotice(''), 15000);
        return () => window.clearTimeout(timeout);
    }, [notice]);

    useEffect(() => {
        // Preserve a complete customer-facing archive for every existing storefront
        // invoice. The signature prevents unchanged snapshot data from rewriting it.
        orders.filter(isStorefrontInvoice).forEach(order => {
            const signature = `${order.id}:${order.status}:${order.total}:${order.walletRewardAmount}:${order.walletRewardGranted}:${order.walletRewardReversed}:${order.updatedAt?.seconds || order.updatedAt || ''}`;
            if (!order.id || customerHistorySyncRef.current.has(signature)) return;
            customerHistorySyncRef.current.add(signature);
            syncCustomerOrderHistory(order).catch(error => console.error('Customer order history sync:', error));
        });
    }, [orders]);

    useEffect(() => {
        if (settings.enabled === false) return;
        orders.filter(order => Number(order.walletApplied || 0) > 0 && !order.walletSpendLedgerCreated).forEach(order => {
            if (spendLedgerSyncRef.current.has(order.id)) return;
            spendLedgerSyncRef.current.add(order.id);
            ensureWalletSpendLedgerForOrder(order.id).catch(error => console.error('Wallet spend ledger sync:', error)).finally(() => spendLedgerSyncRef.current.delete(order.id));
        });
    }, [orders, settings.enabled]);

    // Reconcile existing and updated invoices: only eligible completed orders earn
    // a reward, and any previously issued ineligible reward is returned.
    useEffect(() => {
        if (!walletSettingsLoaded || settings.enabled === false) return;
        orders.forEach(order => {
            const rewardWalletId = getOrderRewardWalletId(order);
            const rewardWallet = rewardWalletId ? walletMap.get(rewardWalletId) : null;
            if (!order.id || !rewardWalletId || rewardWallet?.pinConfigured !== true) return;
            const completed = isCompletedOrderStatus(order.status);
            const eligible = isOrderEligibleForWalletReward(order);
            const needsCredit = completed && eligible && (!order.walletRewardGranted || order.walletRewardReversed);
            const needsReversal = (!completed || !eligible) && order.walletRewardGranted && !order.walletRewardReversed;
            if (!needsCredit && !needsReversal) return;
            syncRewardOnce(order.id, order.status)
                .catch(error => console.error('Wallet reward reconciliation:', error));
        });
    }, [orders, settings.defaultReward, settings.enabled, walletMap, walletSettingsLoaded]);

    const toggleWalletEnabled = async enabled => {
        if (enabled === walletEnabled || togglingWallet) return;
        setTogglingWallet(true);
        try {
            await setDoc(doc(db, 'settings', 'wallet'), {
                enabled,
                defaultReward: Math.max(0, Number(settings.defaultReward || 0)),
                updatedAt: serverTimestamp()
            }, { merge: true });
            setSettings(previous => ({ ...previous, enabled }));
            if (!enabled) {
                setRewardModalOpen(false);
                setCustomerDataOpen(false);
                setManagingWallet(null);
                setEditingOrder(null);
                setEditingCustomerWallet(null);
                setPrintingOrder(null);
            }
            setNotice(enabled
                ? 'تم تفعيل المحفظة. عادت خدمات المحفظة للعمل في لوحة التحكم والمتجر.'
                : 'تم تعطيل المحفظة. توقفت خدماتها واختفت من واجهة العملاء.');
        } catch (error) {
            console.error('Wallet activation update failed:', error);
            setNotice('تعذّر تحديث حالة المحفظة. تأكد من صلاحية لوحة التحكم ثم حاول مرة أخرى.');
        } finally { setTogglingWallet(false); }
    };

    const saveReward = async (amount = settings.defaultReward) => {
        const defaultReward = Math.max(0, Number(amount || 0));
        setSavingReward(true);
        try {
            await setDoc(doc(db, 'settings', 'wallet'), { defaultReward, enabled: settings.enabled !== false, updatedAt: serverTimestamp() }, { merge: true });
            setSettings(previous => ({ ...previous, defaultReward }));
            setRewardModalOpen(false);
            setNotice('تم حفظ مكافأة المتجر وتطبيقها على الطلبات المكتملة الجديدة.');
        } catch (error) { console.error(error); setNotice('تعذّر حفظ قيمة المكافأة.'); }
        finally { setSavingReward(false); }
    };
    const issueReward = async order => {
        setRewarding(order.id);
        try {
            const result = await syncRewardOnce(order.id, order.status);
            setNotice(result.granted
                ? `تم إيداع $ ${walletAmount(result.amount)} ${walletCurrencyText} في محفظة العميل.`
                : result.reason === 'below-minimum-order-total'
                    ? `لا تُضاف مكافأة لهذه الفاتورة لأن إجماليها أقل من ${walletRewardMinimumText(order)}.`
                    : 'هذه المكافأة مودعة مسبقًا أو غير متاحة لهذا الطلب.');
        } catch (error) { console.error(error); setNotice('تعذّر إيداع المكافأة.'); }
        finally { setRewarding(''); }
    };
    const saveStatus = async (order, status) => {
        const previousStatus = order.status;
        setOrders(currentOrders => currentOrders.map(currentOrder => currentOrder.id === order.id ? { ...currentOrder, status } : currentOrder));
        try {
            await updateDoc(doc(db, 'orders', order.id), { status, updatedAt: serverTimestamp() });
            const [walletResult] = await Promise.all([
                syncRewardOnce(order.id, status),
                syncCustomerOrderHistoryById(order.id),
            ]);
            setNotice(walletResult.reversed
                ? `تم تحديث الحالة واسترجاع $ ${walletAmount(walletResult.amount)} ${walletCurrencyText} من مكافأة العميل.`
                : walletResult.reason === 'below-minimum-order-total'
                    ? `تم تحديث الحالة. لا تُضاف مكافأة لأن إجمالي الفاتورة أقل من ${walletRewardMinimumText(order)}.`
                    : ['no-customer-phone', 'no-customer-wallet'].includes(walletResult.reason)
                        ? 'لن يتم إيداع مكافأة العميل إلا بعد أن يقوم بفتح محفظة مرتبطة بهذا الرقم.❌'
                    : 'تم تحديث حالة الفاتورة.');
        } catch (error) {
            console.error(error);
            setOrders(currentOrders => currentOrders.map(currentOrder => currentOrder.id === order.id ? { ...currentOrder, status: previousStatus } : currentOrder));
            setNotice('تعذّر تعديل حالة الفاتورة.');
        }
    };
    const saveInvoice = async (draft) => {
        try {
            const phone = String(draft.formData?.fullPhone || draft.formData?.phone || '').trim();
            const newPassword = String(draft.walletPassword || '');
            if (newPassword && !isValidWalletPassword(newPassword)) {
                setNotice('كلمة المرور يجب أن تكون من 4 إلى 6 أرقام إنجليزية.');
                return;
            }
            const orderFormData = { ...draft.formData, fullPhone: phone };
            const walletId = getOrderRewardWalletId({ ...draft, formData: orderFormData }) || draft.customerWalletId || draft.walletId || '';
            const requestedWalletBalance = Math.max(0, Number(draft.walletBalance || 0));
            const walletUpdate = walletId && (phone || newPassword)
                ? {
                    walletId,
                    customerName: String(orderFormData.name || draft.customerName || '').trim(),
                    phone,
                    ...(newPassword ? { pinHash: await hashWalletPassword(newPassword), pinConfigured: true } : {}),
                    updatedAt: serverTimestamp()
                }
                : null;
            await Promise.all([
                updateDoc(doc(db, 'orders', draft.id), {
                    formData: orderFormData,
                    total: Math.max(0, Number(draft.total || 0)),
                    status: draft.status,
                    walletRewardOverride: Math.max(0, Number(draft.walletRewardOverride || 0)),
                    adminNote: draft.adminNote || '',
                    updatedAt: serverTimestamp()
                }),
                walletUpdate ? setDoc(doc(db, 'customer_wallets', walletId), walletUpdate, { merge: true }) : Promise.resolve()
            ]);
            if (walletId) {
                await setCustomerWalletBalance({
                    walletId,
                    balance: requestedWalletBalance,
                    customerName: String(orderFormData.name || draft.customerName || '').trim(),
                    phone,
                    note: `تعديل الرصيد المباشر من الفاتورة ${draft.orderId || draft.id}`
                });
            }
            const walletResult = await syncRewardOnce(draft.id, draft.status);
            await syncCustomerOrderHistoryById(draft.id);
            setEditingOrder(null);
            setNotice(walletResult.reversed ? `تم حفظ التعديلات واسترجاع $ ${walletAmount(walletResult.amount)} ${walletCurrencyText} من مكافأة العميل.` : walletResult.reason === 'below-minimum-order-total' ? `تم حفظ التعديلات. لا تُضاف مكافأة لأن إجمالي الفاتورة أقل من ${walletRewardMinimumText(draft)}.` : 'تم حفظ تعديلات الفاتورة.');
        } catch (error) { console.error(error); setNotice('تعذّر حفظ تعديلات الفاتورة.'); }
    };
    const saveWalletAdjustment = async draft => {
        setSavingWalletAdjustment(true);
        try {
            if (String(draft.targetBalance ?? '').trim() === '') {
                setNotice('أدخل الرصيد الجديد للعميل أولاً.');
                return;
            }
            const targetBalance = toWalletBase(draft.targetBalance);
            const additionalCredit = toWalletBase(draft.additionalCredit);
            const directResult = await setCustomerWalletBalance({
                walletId: draft.walletId,
                balance: targetBalance,
                customerName: draft.customerName,
                phone: draft.phone,
                note: 'تعديل الرصيد الحالي من الفاتورة'
            });
            const additionResult = additionalCredit > 0
                ? await adjustCustomerWalletBalance({
                    walletId: draft.walletId,
                    type: 'credit',
                    amount: additionalCredit,
                    customerName: draft.customerName,
                    phone: draft.phone,
                    note: 'إضافة رصيد جديد غير المكافأة من الفاتورة'
                })
                : null;
            const finalBalance = additionResult?.balance ?? directResult.balance;
            setNotice(`تم حفظ الرصيد. الرصيد الحالي للعميل: $ ${walletAmount(finalBalance)} ${walletCurrencyText}.`);
            setManagingWallet(null);
        } catch (error) {
            console.error(error);
            setNotice('تعذّر حفظ تعديل رصيد العميل.');
        } finally { setSavingWalletAdjustment(false); }
    };
    const saveCustomerProfile = async draft => {
        const phone = normalizeWalletCustomerPhone(draft.phone);
        const nextWalletId = walletIdForCustomerPhone(phone);
        const password = String(draft.password || '');
        const targetBalance = Math.max(0, Number(draft.balance || 0));
        if (!nextWalletId) { setCustomerProfileError('أدخل رقم هاتف صحيح للعميل.'); return; }
        if (!Number.isFinite(targetBalance)) { setCustomerProfileError('أدخل مبلغ رصيد صحيح للعميل.'); return; }
        if (!isValidWalletPassword(password)) { setCustomerProfileError('كلمة المرور يجب أن تكون من 4 إلى 6 أرقام إنجليزية.'); return; }
        setCustomerProfileError('');
        setSavingCustomerProfile(true);
        try {
            const sourceWallet = draft.wallet;
            const sourceId = sourceWallet.id;
            const passwordPatch = { pinHash: await hashWalletPassword(password), pinConfigured: true };
            // The normal edit path keeps the same Firestore document and saves immediately.
            if (sourceId === nextWalletId) {
                await updateDoc(doc(db, 'customer_wallets', sourceId), { phone, ...passwordPatch, updatedAt: serverTimestamp() });
            } else {
                // A changed phone receives a new deterministic phone-wallet ID, while linked invoices follow it.
                await runTransaction(db, async transaction => {
                    const sourceRef = doc(db, 'customer_wallets', sourceId);
                    const sourceSnapshot = await transaction.get(sourceRef);
                    if (!sourceSnapshot.exists()) throw new Error('WALLET_NOT_FOUND');
                    const source = sourceSnapshot.data();
                    const sourceWalletId = source.walletId || sourceId;
                    const targetRef = doc(db, 'customer_wallets', nextWalletId);
                    const targetSnapshot = await transaction.get(targetRef);
                    if (targetSnapshot.exists()) throw new Error('PHONE_ALREADY_REGISTERED');
                    transaction.set(targetRef, { ...source, walletId: nextWalletId, phone, ...passwordPatch, updatedAt: serverTimestamp() });
                    transaction.delete(sourceRef);
                    orders.filter(order => order.customerWalletId === sourceId || order.customerWalletId === sourceWalletId || order.walletRewardWalletId === sourceId || order.walletRewardWalletId === sourceWalletId).forEach(order => {
                        const update = { updatedAt: serverTimestamp() };
                        if (order.customerWalletId === sourceId || order.customerWalletId === sourceWalletId) update.customerWalletId = nextWalletId;
                        if (order.walletRewardWalletId === sourceId || order.walletRewardWalletId === sourceWalletId) update.walletRewardWalletId = nextWalletId;
                        update.formData = { ...(order.formData || {}), fullPhone: phone };
                        transaction.update(doc(db, 'orders', order.id), update);
                    });
                    walletTransactions.filter(item => item.walletId === sourceId || item.walletId === sourceWalletId).forEach(item => {
                        transaction.update(doc(db, 'wallet_transactions', item.id), { walletId: nextWalletId, phone });
                    });
                });
            }
            // Keep the administrator-only support credential aligned with the phone wallet.
            await setDoc(doc(db, 'wallet_customer_credentials', nextWalletId), {
                walletId: nextWalletId,
                phone,
                password,
                updatedAt: serverTimestamp()
            }, { merge: true });
            const previousCredentialId = sourceWallet.walletId || sourceId;
            if (previousCredentialId !== nextWalletId) await deleteDoc(doc(db, 'wallet_customer_credentials', previousCredentialId));
            // Record balance changes in both ledgers, even when the phone does not change.
            await setCustomerWalletBalance({
                walletId: nextWalletId,
                balance: targetBalance,
                customerName: sourceWallet.customerName || '',
                phone,
                note: 'تعديل الرصيد الحالي من بيانات العملاء'
            });
            setEditingCustomerWallet(null);
            setCustomerProfileError('');
            setNotice('تم حفظ رقم الهاتف وكلمة المرور والرصيد الحالي للعميل.');
        } catch (error) {
            console.error('Customer wallet profile save failed:', error);
            const message = error?.message === 'PHONE_ALREADY_REGISTERED'
                ? 'رقم الهاتف هذا مسجل مسبقًا في محفظة ميلانو.'
                : 'تعذّر حفظ بيانات العميل. تأكد من صحة البيانات ثم حاول مرة أخرى.';
            setCustomerProfileError(message);
            setNotice(message);
        } finally { setSavingCustomerProfile(false); }
    };
    const removeOrder = async order => {
        const confirmed = window.confirm(`هل أنت متأكد من حذف الفاتورة ${order.orderId || order.id}؟

سيتم حذفها من قسم المحفظة وقائمة الطلبات بشكل نهائي.`);
        if (!confirmed) return;
        setDeletingOrderId(order.id);
        try {
            // Reverse an active completed-order reward before deleting the shared
            // invoice, so its amount is removed from the customer's wallet total.
            await syncRewardOnce(order.id, 'deleted');
            // Delete the shared orders document so both Wallet and Orders listeners remove it.
            await deleteDoc(doc(db, 'orders', order.id));
            await deleteCustomerOrderHistory(order);
            // Remove it locally as well, so Wallet updates immediately without waiting for a snapshot.
            setOrders(previous => previous.filter(item => item.id !== order.id));
            setNotice('');
        } catch (error) {
            console.error('Wallet invoice deletion failed:', error);
            setNotice('تعذّر حذف الفاتورة. تأكد من صلاحية لوحة التحكم ثم حاول مرة أخرى.');
        } finally { setDeletingOrderId(''); }
    };
    const copy = async value => { await navigator.clipboard?.writeText(value || ''); setNotice('تم نسخ رقم الفاتورة.'); };

    const openWalletInvoice = order => {
        // Open in the button's click event so browsers do not block the preview.
        const popup = window.open('', '_blank', 'width=1000,height=900');
        if (!popup) {
            setNotice('يرجى السماح بالنوافذ المنبثقة لعرض الفاتورة وطباعتها.');
            return;
        }
        invoicePopupRef.current = popup;
        popup.document.write('<!doctype html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>جاري تجهيز الفاتورة</title></head><body>جاري تجهيز الفاتورة...</body></html>');
        popup.document.close();
        setPrintingOrder(order);
    };

    useEffect(() => {
        if (!printingOrder) return;
        const popup = invoicePopupRef.current;
        const content = document.getElementById('wallet-printable-single-invoice');
        if (!popup || popup.closed || !content) {
            setPrintingOrder(null);
            setNotice('تعذّر فتح معاينة الفاتورة. حاول مرة أخرى.');
            return;
        }
        // Identical InvoiceTemplate markup and print rules to the Orders single-invoice preview.
        // No separate wallet print design, no page-level window.print(), and no second template.
        const styles = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
            .map(node => node.tagName === 'LINK'
                ? `<link rel="stylesheet" href="${new URL(node.getAttribute('href'), window.location.href).href}">`
                : node.outerHTML)
            .join('');
        popup.document.open();
        popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>طباعة فاتورة المحفظة</title>
            <base href="${window.location.origin}/">
            ${styles}
            <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;900&display=swap" rel="stylesheet">
            <style>
                @page { size: A4 portrait; margin: 0; }
                html, body { margin: 0 !important; padding: 0 !important; background: #f3f4f6 !important; }
                body { font-family: 'Cairo', Arial, sans-serif; }
                .print-toolbar {
                    position: sticky; top: 0; z-index: 20; display: flex; justify-content: center;
                    padding: 16px; background: rgba(255,255,255,.96); box-shadow: 0 2px 12px rgba(15,23,42,.10);
                }
                .print-button {
                    border: 0; border-radius: 10px; background: #2563eb; color: #fff; padding: 11px 28px;
                    font: 700 15px Cairo, Arial, sans-serif; cursor: pointer; box-shadow: 0 6px 14px rgba(37,99,235,.25);
                }
                .print-button:hover { background: #1d4ed8; }
                .print-container { width: 100% !important; padding: 28px 0 40px; }
                .print-page {
                    width: 210mm !important;
                    min-height: 240mm !important;
                    height: auto !important;
                    margin: 0 auto !important;
                    padding: 20px 40px !important;
                    page-break-after: avoid !important;
                    break-after: avoid-page !important;
                    page-break-inside: avoid !important;
                    background: #fff !important;
                    box-shadow: 0 10px 30px rgba(15,23,42,.18) !important;
                    border: 1px solid #e5e7eb !important;
                    border-radius: 30px !important;
                    overflow: hidden !important;
                }
                /* Keep preview and A4 output at the same width, scaling only invoices
                   that cannot otherwise fit on a single sheet. */
                .invoice-preview .print-page {
                    zoom: var(--wallet-fit-scale, 1) !important;
                    width: var(--wallet-fit-width, 210mm) !important;
                    min-height: var(--wallet-fit-min-height, 240mm) !important;
                }
                .print\:hidden, [data-html2canvas-ignore="true"] { display: none !important; }
                table, tr { page-break-inside: avoid !important; }
                * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
                @media print {
                    html, body { background: #fff !important; }
                    .print-toolbar { display: none !important; }
                    .print-container { padding: 0 !important; }
                    .print-page {
                        box-shadow: none !important; border: 0 !important; border-radius: 0 !important;
                        margin: 0 !important; width: 210mm !important; min-height: 240mm !important;
                    }
                    .print-page thead th { background-color: #111317 !important; color: #fff !important; }
                    .print-page table, .print-page th, .print-page td { border-color: #9ca3af !important; }
                }
            </style>
            <script>
                async function fitWalletInvoiceToA4() {
                    if (document.fonts && document.fonts.ready) await document.fonts.ready;
                    await Promise.all(Array.from(document.images, image => image.complete ? Promise.resolve() : new Promise(resolve => {
                        image.onload = resolve; image.onerror = resolve;
                        setTimeout(resolve, 5000);
                    })));
                    const page = document.querySelector('.invoice-preview .print-page');
                    if (!page) return;
                    const root = document.documentElement;
                    ['--wallet-fit-scale', '--wallet-fit-width', '--wallet-fit-min-height'].forEach(name => root.style.removeProperty(name));
                    const scale = Math.min(1, (285 * 96 / 25.4) / page.scrollHeight);
                    if (scale < 1) {
                        root.style.setProperty('--wallet-fit-scale', String(scale));
                        root.style.setProperty('--wallet-fit-width', (210 / scale) + 'mm');
                        root.style.setProperty('--wallet-fit-min-height', '0');
                    }
                }
                window.addEventListener('load', fitWalletInvoiceToA4);
                async function printWalletInvoice() {
                    await fitWalletInvoiceToA4();
                    window.focus(); window.print();
                }
            <\/script></head><body>
            <div class="print-toolbar no-print"><button type="button" class="print-button" onclick="printWalletInvoice()">طباعة الفاتورة</button></div>
            <div class="invoice-preview">${content.innerHTML}</div>
            </body></html>`);
        popup.document.close();
        popup.focus();
        setPrintingOrder(null);
    }, [printingOrder]);

    return <div dir="rtl" className="mx-auto max-w-7xl space-y-3 rounded-[22px] bg-slate-50/80 px-3 pb-3 pt-0 font-['Cairo'] text-slate-800 dark:bg-[#0d1118] dark:text-white">
        <section className="rounded-[20px] border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-white/10 dark:bg-[#1a1d23]"><div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between"><div className="flex items-center gap-2"><div className="rounded-xl border border-emerald-100 bg-emerald-50 p-2 text-emerald-600 shadow-sm dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300"><Wallet size={19}/></div><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h1 className="text-lg font-black leading-5">قسم المحفظة والفواتير</h1><span className="shrink-0 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[9px] font-black text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-200">مكافآت المتجر <Gift className="mr-1 inline" size={11}/></span><div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50/90 p-1 shadow-sm dark:border-white/10 dark:bg-white/5"><span className={`px-1 text-[8px] font-black ${walletEnabled ? 'text-emerald-700 dark:text-emerald-200' : 'text-rose-600 dark:text-rose-200'}`}>{walletEnabled ? 'المحفظة مفعلة' : 'المحفظة معطلة'}</span><button type="button" disabled={togglingWallet} onClick={() => toggleWalletEnabled(true)} className={`rounded-md border px-2 py-1 text-[9px] font-black transition disabled:opacity-50 ${walletEnabled ? 'border-emerald-400 bg-emerald-100/85 text-emerald-700 ring-1 ring-emerald-300 dark:border-emerald-400/50 dark:bg-emerald-400/20 dark:text-emerald-200' : 'border-emerald-200 bg-emerald-50/75 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-200'}`}>تفعيل</button><button type="button" disabled={togglingWallet} onClick={() => toggleWalletEnabled(false)} className={`rounded-md border px-2 py-1 text-[9px] font-black transition disabled:opacity-50 ${!walletEnabled ? 'border-rose-400 bg-rose-100/85 text-rose-700 ring-1 ring-rose-300 dark:border-rose-400/50 dark:bg-rose-400/20 dark:text-rose-200' : 'border-rose-200 bg-rose-50/75 text-rose-700 hover:bg-rose-100 dark:border-rose-400/25 dark:bg-rose-400/10 dark:text-rose-200'}`}>تعطيل</button></div><button type="button" onClick={() => setCreateWalletOpen(true)} className="mr-2 inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-300 bg-blue-500/10 px-2 py-1 text-[9px] font-black text-blue-700 transition hover:bg-blue-500/20 dark:border-blue-400/30 dark:bg-blue-400/10 dark:text-blue-200"><Wallet size={11}/> إضافة محفظة</button></div><p className="mt-1 text-[10px] font-bold text-slate-400">إدارة فواتير العملاء وتحديث الرصيد تلقائيًا في محفظتهم عند اكتمال الطلب</p></div></div><div dir="ltr" className="flex items-center gap-2 self-start lg:self-auto">{walletEnabled && <><div dir="rtl" className="flex flex-col items-stretch gap-0.5"><button onClick={() => setWalletDisplayCurrency('YER')} className={`rounded-[5px] px-2 py-[2px] text-[8px] font-black leading-3 shadow-sm transition ${walletDisplayCurrency === 'YER' ? 'bg-emerald-600 text-white shadow-emerald-600/25' : 'border border-slate-200 bg-white text-slate-500 hover:border-emerald-300 dark:border-white/10 dark:bg-white/5 dark:text-slate-300'}`}>ريال يمني</button><button onClick={() => setWalletDisplayCurrency('SAR')} className={`rounded-[5px] px-2 py-[2px] text-[8px] font-black leading-3 shadow-sm transition ${walletDisplayCurrency === 'SAR' ? 'bg-emerald-600 text-white shadow-emerald-600/25' : 'border border-slate-200 bg-white text-slate-500 hover:border-emerald-300 dark:border-white/10 dark:bg-white/5 dark:text-slate-300'}`}>ريال سعودي</button></div><div className="inline-flex h-8 min-w-[118px] items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 text-emerald-600 shadow-sm dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-200"><button type="button" onClick={() => setRewardModalOpen(true)} title="تعديل مبلغ المكافأة" className="rounded-md p-1 transition hover:bg-emerald-100 dark:hover:bg-emerald-400/15"><Pencil size={13}/></button><span className="font-sans text-sm font-black">$</span><span className="font-mono text-sm font-black tabular-nums">{walletAmount(settings.defaultReward)}</span><Wallet size={14}/></div></>}</div></div></section>

        {!walletEnabled ? <section className="rounded-[20px] border border-rose-200 bg-white px-5 py-14 text-center shadow-sm dark:border-rose-400/25 dark:bg-[#1a1d23]"><div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-200 bg-rose-50 text-rose-600 dark:border-rose-400/25 dark:bg-rose-400/10 dark:text-rose-300"><Power size={22}/></div><h2 className="mt-4 text-base font-black">المحفظة متوقفة حاليًا</h2><p className="mx-auto mt-2 max-w-md text-[11px] font-bold leading-6 text-slate-500 dark:text-slate-300">توقفت المكافآت والخصم من الرصيد وإدارة فواتير المحفظة، كما اختفت المحفظة من واجهة العملاء في المتجر. استخدم زر تفعيل لإعادة جميع الخدمات.</p></section> : <>
        <section className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4"><Metric tone="emerald" icon={<CheckCircle2 size={18}/>} label="إجمالي فواتير المتجر المكتملة" value={completedOrders.length}/><Metric tone="blue" icon={<Package size={18}/>} label="إجمالي كافة فواتير المتجر" value={storeOrders.length}/><Metric tone="violet" icon={<Gift size={18}/>} label="مبيعات الفواتير المكتملة للمتجر" value={<span dir="ltr" className="inline-flex items-baseline gap-1 tabular-nums"><span dir="rtl" className="font-['Cairo',Arial,sans-serif] text-[13px] font-black leading-none text-slate-700 dark:text-slate-100">{walletCurrencyText}</span><span className="text-[15px]" style={{ fontFamily: 'Arial, Helvetica, sans-serif', lineHeight: 'inherit', fontWeight: 'inherit' }}>{walletAmount(totalInvoiceValue)}</span></span>}/><Metric tone="emerald" icon={<Wallet size={18}/>} label="إجمالي أرصدة محافظ العملاء" value={<span dir="ltr" className="inline-flex items-center gap-1 font-sans tabular-nums not-italic"><span className="font-['Arial','Helvetica',sans-serif] not-italic font-bold leading-none">$</span><span>{walletAmount(totalCustomerWalletBalance)}</span></span>} currencyLabel={walletCurrencyText} openDigits/></section>

        <section className="rounded-[18px] border border-slate-200 bg-white p-3 shadow-sm dark:border-white/10 dark:bg-[#1a1d23]"><div className="flex flex-col gap-3 md:flex-row-reverse md:items-center md:justify-between"><div className="flex flex-wrap gap-2"><Filter active={filter === 'all'} tone="blue" onClick={() => setFilter('all')}>جميع الفواتير ({storeOrders.length})</Filter><Filter active={filter === 'completed'} tone="emerald" onClick={() => setFilter('completed')}>فواتير مكتملة ومدفوعة ({completedOrders.length})</Filter><Filter active={filter === 'processing'} tone="maroon" onClick={() => setFilter('processing')}>فواتير قيد المعالجة ({inProgressOrders.length})</Filter></div><div dir="ltr" className="flex w-full flex-col gap-2 sm:flex-row sm:items-stretch md:w-auto"><button dir="rtl" type="button" onClick={() => setCustomerDataOpen(value => !value)} className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-[10px] font-black text-blue-700 shadow-sm transition hover:bg-blue-100 dark:border-blue-400/30 dark:bg-blue-400/10 dark:text-blue-200 dark:hover:bg-blue-400/15"><Wallet size={14}/><span>بيانات العملاء</span><span className="rounded-md bg-white/75 px-1.5 py-0.5 text-[8px] dark:bg-blue-400/15">{wallets.filter(wallet => normalizeWalletCustomerPhone(wallet.phone).length >= 7).length}</span><ChevronDown size={13} className={`transition ${customerDataOpen ? 'rotate-180' : ''}`}/></button><div dir="rtl" className="relative min-w-0 flex-1 md:w-72"><Search size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"/><input value={search} onChange={event => setSearch(event.target.value)} placeholder="ابحث بالعميل أو الهاتف أو رقم الفاتورة..." className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pr-9 pl-3 text-right text-[10px] font-bold outline-none focus:border-emerald-400 dark:border-white/10 dark:bg-white/5"/></div></div></div></section>

        <section className="space-y-2">{visibleOrders.map((order, index) => <InvoiceCard key={order.id} order={order} wallet={walletMap.get(order.customerWalletId)} paymentSettings={paymentSettings} position={visibleOrders.length - index} isLatest={order.id === storeOrders[0]?.id} rewarding={rewarding === order.id} deleting={deletingOrderId === order.id} defaultReward={settings.defaultReward} formatAmount={walletAmount} currencyLabel={walletCurrencyText} onReward={() => issueReward(order)} onEdit={() => setEditingOrder(order)} onDelete={() => removeOrder(order)} onPrint={() => openWalletInvoice(order)} onChangeStatus={status => saveStatus(order, status)} onManageWallet={() => { const wallet = walletMap.get(order.customerWalletId); if (wallet) setManagingWallet({ wallet, order }); else setNotice('لا توجد محفظة مرتبطة بهذه الفاتورة بعد.'); }}/>) }{visibleOrders.length === 0 && <div className="rounded-[18px] border border-slate-200 bg-white py-16 text-center text-sm font-bold text-slate-400 shadow-sm dark:border-white/10 dark:bg-[#1a1d23]">لا توجد فواتير مطابقة للبحث الحالي.</div>}</section>

        {rewardModalOpen && <RewardSettingsModal amount={settings.defaultReward} currencyCode={walletDisplayCurrency} saving={savingReward} onClose={() => setRewardModalOpen(false)} onSave={saveReward}/>}
        {managingWallet && <WalletAdjustmentModal wallet={managingWallet.wallet} order={managingWallet.order} defaultReward={settings.defaultReward} currencyCode={walletDisplayCurrency} currencyLabel={walletCurrencyText} formatAmount={walletAmount} saving={savingWalletAdjustment} onClose={() => setManagingWallet(null)} onSave={saveWalletAdjustment}/>}
        {customerDataOpen && <CustomerDataModal wallets={customerWallets} credentials={customerCredentialMap} search={customerSearch} onSearch={setCustomerSearch} currencyLabel={walletCurrencyText} formatAmount={walletAmount} onClose={() => setCustomerDataOpen(false)} onEdit={wallet => { setCustomerProfileError(''); setCustomerDataOpen(false); setEditingCustomerWallet({ wallet, credential: customerCredentialMap.get(wallet.walletId || wallet.id) }); }}/>}
        {editingCustomerWallet && <CustomerWalletProfileModal wallet={editingCustomerWallet.wallet} credential={editingCustomerWallet.credential} currencyCode={walletDisplayCurrency} currencyLabel={walletCurrencyText} formatAmount={walletAmount} saving={savingCustomerProfile} error={customerProfileError} onClose={() => { setCustomerProfileError(''); setEditingCustomerWallet(null); }} onSave={draft => saveCustomerProfile({ ...draft, balance: toWalletBase(draft.balance) })}/>}
        {createWalletOpen && <CreateCustomerWalletModal onClose={() => setCreateWalletOpen(false)} onSaved={wallet => { setWallets(previous => [{ ...wallet, createdAt: Date.now() }, ...previous.filter(item => (item.walletId || item.id) !== wallet.walletId)]); setCreateWalletOpen(false); setNotice('تمت إضافة محفظة العميل وربطها برقم الهاتف بنجاح.'); }} />}
        </>}

        {notice && <div dir="rtl" className={`fixed inset-x-0 bottom-5 z-[160] mx-auto w-fit max-w-[calc(100vw-2rem)] -translate-x-5 rounded-xl border px-4 py-3 text-center text-xs font-black shadow-xl ${notice.startsWith('لن يتم إيداع مكافأة العميل') ? 'border-rose-400/70 bg-rose-500/20 text-rose-700 backdrop-blur-sm dark:border-rose-400/55 dark:bg-rose-500/20 dark:text-rose-200' : 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-400/40 dark:bg-[#183127] dark:text-emerald-200'}`}>{notice}</div>}
        {editingOrder && <InvoiceEditModal key={editingOrder.id} order={editingOrder} wallet={walletMap.get(editingOrder.customerWalletId)} defaultReward={settings.defaultReward} currencyCode={walletDisplayCurrency} currencyLabel={walletCurrencyText} formatAmount={walletAmount} onClose={() => setEditingOrder(null)} onSave={draft => saveInvoice({ ...draft, total: toWalletBase(draft.total), walletRewardOverride: toWalletBase(draft.walletRewardOverride), walletBalance: toWalletBase(draft.walletBalance) })}/>}
        {printingOrder && <div style={{ position: 'fixed', left: '-10000px', top: 0 }}><div id="wallet-printable-single-invoice"><InvoiceTemplate orders={[{ ...printingOrder, date: orderDate(printingOrder.createdAt || printingOrder.date), formData: { ...printingOrder.formData, phone: customerPhone(printingOrder) } }]} lang="ar" generalSettings={generalSettings} paymentSettings={paymentSettings} hideHeader={true}/></div></div>}
    </div>;
};

const CreateCustomerWalletModal = ({ onClose, onSaved }) => {
    const [customerName, setCustomerName] = useState('');
    const [phone, setPhone] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [balance, setBalance] = useState('0');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const submit = async event => {
        event.preventDefault();
        const normalizedPhone = normalizeWalletCustomerPhone(phone);
        if (!walletIdForCustomerPhone(normalizedPhone)) return setError('أدخل رقم هاتف صحيح للعميل.');
        if (!isValidWalletPassword(password)) return setError('كلمة المرور يجب أن تكون من 4 إلى 6 أرقام إنجليزية.');
        if (password !== confirmPassword) return setError('كلمتا المرور غير متطابقتين.');
        const targetBalance = Math.max(0, Number(balance || 0));
        if (!Number.isFinite(targetBalance)) return setError('أدخل رصيدًا صحيحًا.');
        const walletId = walletIdForCustomerPhone(normalizedPhone);
        setSaving(true);
        setError('');
        try {
            const pinHash = await hashWalletPassword(password);
            let savedBalance = targetBalance;
            await runTransaction(db, async transaction => {
                const walletRef = doc(db, 'customer_wallets', walletId);
                const credentialRef = doc(db, 'wallet_customer_credentials', walletId);
                const walletSnapshot = await transaction.get(walletRef);
                const previous = walletSnapshot.exists() ? walletSnapshot.data() : {};
                if (walletSnapshot.exists() && previous.pinConfigured === true) throw new Error('PHONE_ALREADY_REGISTERED');
                savedBalance = walletSnapshot.exists() ? Number(previous.balance || 0) : targetBalance;
                const walletData = {
                    walletId,
                    phone: normalizedPhone,
                    balance: walletSnapshot.exists() ? Number(previous.balance || 0) : 0,
                    pinHash,
                    pinConfigured: true,
                    deviceBound: true,
                    updatedAt: serverTimestamp()
                };
                if (!walletSnapshot.exists()) walletData.createdAt = serverTimestamp();
                transaction.set(walletRef, walletData, { merge: true });
                transaction.set(credentialRef, { walletId, phone: normalizedPhone, password, updatedAt: serverTimestamp() }, { merge: true });
            });
            await updateDoc(doc(db, 'customer_wallets', walletId), {
                customerName: customerName.trim() || 'عميل المتجر',
                balance: savedBalance,
                updatedAt: serverTimestamp()
            });
            onSaved?.({
                id: walletId,
                walletId,
                customerName: customerName.trim() || 'عميل المتجر',
                phone: normalizedPhone,
                balance: savedBalance,
                pinConfigured: true,
                deviceBound: true
            });
        } catch (saveError) {
            console.error('Wallet creation from wallet section failed:', saveError);
            setError(saveError?.message === 'PHONE_ALREADY_REGISTERED' ? 'هذا الرقم لديه محفظة مسجلة مسبقًا.' : 'تعذّر إنشاء المحفظة، حاول مرة أخرى.');
        } finally {
            setSaving(false);
        }
    };

    return <div className="fixed inset-0 z-[220] flex items-center justify-center bg-slate-950/65 p-3 backdrop-blur-sm"><form dir="rtl" autoComplete="off" onSubmit={submit} className="w-full max-w-[410px] overflow-hidden rounded-[22px] border border-blue-100 bg-white shadow-2xl dark:border-blue-400/20 dark:bg-[#1a1d23]"><header dir="ltr" className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-white/10"><button type="button" onClick={onClose} className="rounded-lg bg-rose-50 p-2 text-rose-600 transition hover:bg-rose-100 dark:bg-rose-400/10 dark:text-rose-300 dark:hover:bg-rose-400/20"><X size={19}/></button><div dir="rtl" className="flex items-center gap-2 text-right"><div className="rounded-lg bg-blue-50 p-2 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300"><Wallet size={17}/></div><div><h2 className="text-sm font-black">إضافة محفظة عميل</h2><p className="mt-0.5 text-[9px] font-bold text-slate-400">إنشاء وربط محفظة جديدة بالهاتف</p></div></div></header><div className="space-y-3 px-5 py-4"><input autoComplete="off" name="wallet-customer-name" value={customerName} onChange={event => setCustomerName(event.target.value)} placeholder="اسم العميل (اختياري)" className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-right text-xs font-bold outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5"/><input required autoComplete="off" name="wallet-customer-phone" dir="ltr" value={phone} onChange={event => setPhone(event.target.value)} inputMode="tel" placeholder="رقم الهاتف" className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-center font-mono text-sm font-black outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5"/><div className="grid grid-cols-2 gap-2"><input required autoComplete="new-password" name="wallet-customer-password" dir="ltr" type="password" inputMode="numeric" value={password} onChange={event => setPassword(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="كلمة المرور" className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2 text-center font-mono text-sm font-black outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5"/><input required autoComplete="new-password" name="wallet-customer-password-confirm" dir="ltr" type="password" inputMode="numeric" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="تأكيد كلمة المرور" className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2 text-center font-mono text-sm font-black outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5"/></div><div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-400/25 dark:bg-blue-400/10"><label className="flex items-center justify-between gap-2 text-[10px] font-black text-blue-700 dark:text-blue-200"><span>الرصيد الابتدائي</span><input dir="ltr" inputMode="decimal" value={balance} onChange={event => setBalance(event.target.value.replace(/[^0-9.]/g, ''))} className="w-28 rounded-lg border border-blue-200 bg-white px-2 py-1.5 text-center font-mono text-sm font-black text-blue-700 outline-none dark:border-blue-400/25 dark:bg-white/10 dark:text-blue-200"/></label></div>{error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-center text-[10px] font-black text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-200">{error}</p>}</div><footer className="flex items-center gap-3 border-t border-slate-100 px-5 py-3 dark:border-white/10"><button type="submit" disabled={saving} className="flex-1 rounded-xl bg-blue-600 py-2.5 text-xs font-black text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-700 disabled:opacity-60">{saving ? 'جاري الحفظ...' : 'حفظ وإضافة المحفظة'}</button><button type="button" onClick={onClose} className="px-2 text-xs font-black text-slate-500">إلغاء</button></footer></form></div>;
};

const RewardSettingsModal = ({ amount, currencyCode, saving, onClose, onSave }) => {
    const baseAmount = Math.max(0, Number(amount || 0));
    const displayedInitialAmount = currencyCode === 'SAR' ? Math.round(baseAmount / WALLET_SAR_EXCHANGE_RATE) : baseAmount;
    const [value, setValue] = useState(String(displayedInitialAmount));
    const presets = currencyCode === 'SAR' ? [2, 4, 7, 11, 14] : [300, 500, 1000, 1500, 2000];
    const selected = Number(value || 0);
    const nextBaseAmount = currencyCode === 'SAR'
        ? (selected === displayedInitialAmount ? baseAmount : Math.round(selected * WALLET_SAR_EXCHANGE_RATE))
        : Math.max(0, selected);
    return <div className="fixed inset-0 z-[190] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm"><div dir="rtl" className="w-full max-w-[440px] overflow-hidden rounded-[22px] bg-white shadow-2xl dark:bg-[#1a1d23]"><header dir="ltr" className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-white/10"><button onClick={onClose} className="text-slate-300 transition hover:text-rose-500"><X size={20}/></button><div dir="rtl" className="flex items-center gap-2"><div className="rounded-lg bg-emerald-50 p-1.5 text-emerald-600 dark:bg-emerald-400/10 dark:text-emerald-300"><Wallet size={16} strokeWidth={2.5}/></div><h2 className="text-sm font-black">تعديل مبلغ مكافأة محفظة العميل</h2></div></header><div className="space-y-4 px-5 py-4"><div className="rounded-xl border border-emerald-200 bg-emerald-50/85 px-4 py-3 text-right dark:border-emerald-400/25 dark:bg-emerald-400/10"><p className="text-[10px] font-black leading-5 text-emerald-700 dark:text-emerald-200">المبلغ المحدد هنا هو الذي يحصل عليه كل عميل تلقائيًا في محفظته عند اكتمال الطلب بنجاح.</p><p className="mt-1 text-[8px] font-bold leading-4 text-emerald-700/75 dark:text-emerald-200/75">يمكن تعديل القيمة في أي وقت، وتطبق على الفواتير المكتملة الجديدة فقط.</p></div><label className="block text-right"><span className="mb-1 block text-[10px] font-black text-slate-600 dark:text-slate-200">المبلغ الافتراضي للمكافأة لكل طلب مكتمل ({walletCurrencyLabel(currencyCode)}):</span><div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-emerald-600">$</span><input dir="ltr" inputMode="numeric" value={value} onChange={event => setValue(event.target.value.replace(/[^0-9]/g, ''))} className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-8 pr-3 text-right font-mono text-sm font-black text-emerald-700 outline-none transition focus:border-emerald-500 dark:border-white/10 dark:bg-white/5 dark:text-emerald-200"/></div></label><div><p className="mb-2 text-right text-[9px] font-bold text-slate-400">مبالغ سريعة مقترحة ({walletCurrencyLabel(currencyCode)})</p><div className="flex flex-wrap justify-end gap-2">{presets.map(preset => <button key={preset} onClick={() => setValue(String(preset))} className={`rounded-lg border px-3 py-1.5 text-[10px] font-black transition ${selected === preset ? 'border-emerald-500 bg-emerald-500 text-white shadow-sm' : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-emerald-300 hover:bg-emerald-50 dark:border-white/10 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-emerald-400/10'}`}>{Number(preset).toLocaleString('en-US', { maximumFractionDigits: 0 })} {walletCurrencyLabel(currencyCode)}</button>)}</div></div></div><footer className="flex items-center gap-4 border-t border-slate-100 px-5 py-3 dark:border-white/10"><button disabled={saving} onClick={() => onSave(nextBaseAmount)} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-black text-white shadow-lg shadow-emerald-600/20 disabled:opacity-60">{saving ? 'جاري الحفظ...' : 'حفظ وتطبيق'}</button><button onClick={onClose} className="text-xs font-black text-slate-500">إلغاء</button></footer></div></div>;
};

const WalletAdjustmentModal = ({ wallet, order, defaultReward, currencyCode, currencyLabel, formatAmount, saving, onClose, onSave }) => {
    const displayBalance = currencyCode === 'SAR' ? Number(wallet.balance || 0) / WALLET_SAR_EXCHANGE_RATE : Number(wallet.balance || 0);
    const invoiceReward = Number(order?.walletRewardAmount ?? defaultReward ?? 0);
    const displayReward = currencyCode === 'SAR' ? invoiceReward / WALLET_SAR_EXCHANGE_RATE : invoiceReward;
    const [targetBalance, setTargetBalance] = useState(String(displayBalance));
    const [additionalCredit, setAdditionalCredit] = useState('');
    const submit = event => {
        event.preventDefault();
        onSave({
            walletId: wallet.walletId || wallet.id,
            targetBalance,
            additionalCredit,
            customerName: wallet.customerName || customerName(order),
            phone: wallet.phone || customerPhone(order)
        });
    };
    return <div className="fixed inset-0 z-[190] flex items-center justify-center bg-slate-950/70 p-3 backdrop-blur-sm"><form dir="rtl" onSubmit={submit} className="w-full max-w-[405px] overflow-hidden rounded-[22px] border border-white/10 bg-[#171c28] text-white shadow-2xl"><header dir="ltr" className="flex items-center justify-between border-b border-white/10 px-5 py-4"><button type="button" onClick={onClose} className="text-slate-400 transition hover:text-rose-400"><X size={19}/></button><div dir="rtl" className="flex items-center gap-2"><div className="rounded-lg border border-emerald-400/25 bg-emerald-400/10 p-1.5 text-emerald-300"><Wallet size={16}/></div><h2 className="text-sm font-black">تعديل رصيد محفظة العميل ({currencyLabel})</h2></div></header><div className="space-y-3 px-5 py-4"><div className="flex items-center justify-between text-[9px] font-bold text-slate-400"><span>معرّف العميل (هاتف / جهاز):</span><span dir="ltr" className="font-mono text-slate-200">هاتف: {wallet.phone || customerPhone(order)}</span></div><section className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-3"><div className="flex items-center justify-between gap-3"><div className="text-right"><p className="text-[11px] font-black text-emerald-200">إجمالي الرصيد الحالي لهذا العميل:</p><p className="mt-1 text-[8px] font-bold text-emerald-200/70">هذا المبلغ يتغير عند حفظ الرصيد الجديد أو إضافة رصيد مستقل.</p></div><span dir="ltr" className="font-mono text-sm font-black text-emerald-300">$ {formatAmount(Number(wallet.balance || 0))}</span></div></section><section className="rounded-xl border border-white/10 bg-white/[0.035] px-3 py-3"><div className="flex items-center justify-between gap-3"><p className="text-[10px] font-black text-slate-200">مكافأة الفاتورة ({order?.orderId || order?.id || '---'}):</p><span dir="ltr" className="font-mono text-[11px] font-black text-slate-200">$ {Math.round(displayReward).toLocaleString('en-US', { maximumFractionDigits: 0 })}</span></div><p className="mt-1.5 text-[8px] font-bold leading-4 text-amber-300">مكافأة الفاتورة لا ترتفع إلى الرصيد الحالي لهذا العميل إلا عند اكتمال الطلب.</p></section><label className="block text-right"><span className="mb-1 block text-[10px] font-black text-slate-200">الرصيد الجديد ($):</span><div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-emerald-300">$</span><input dir="ltr" required inputMode="decimal" value={targetBalance} onChange={event => setTargetBalance(event.target.value.replace(/[^0-9.]/g, ''))} className="h-10 w-full rounded-xl border border-white/10 bg-[#0d111a] py-2 pl-8 pr-3 text-right font-mono text-sm font-black text-white outline-none transition focus:border-emerald-400"/></div></label><section className="rounded-xl border border-blue-400/35 bg-blue-500/10 p-3"><div className="flex items-center justify-between gap-3"><span className="inline-flex items-center gap-1 text-[10px] font-black text-blue-200"><span className="text-base leading-none">+</span> إضافة رصيد جديد غير المكافأة</span><span className="text-[8px] font-bold text-blue-200/80">إضافة مباشرة</span></div><div className="relative mt-2"><span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-blue-300">$</span><input dir="ltr" inputMode="decimal" value={additionalCredit} onChange={event => setAdditionalCredit(event.target.value.replace(/[^0-9.]/g, ''))} placeholder="أدخل مبلغاً إضافياً (مثلاً: 50)" className="h-10 w-full rounded-xl border border-blue-300/20 bg-[#0d111a] py-2 pl-8 pr-3 text-right font-mono text-[11px] font-black text-white outline-none placeholder:font-['Cairo'] placeholder:text-right placeholder:text-[9px] placeholder:font-bold placeholder:text-slate-500 focus:border-blue-400"/></div><p className="mt-2 text-[8px] font-bold leading-4 text-slate-400">عند الحفظ، يضاف هذا المبلغ إلى الرصيد الإجمالي لهذا العميل دون ربطه بمكافأة الفاتورة.</p></section></div><footer className="flex items-center gap-5 border-t border-white/10 px-5 py-3"><button disabled={saving} className="rounded-xl bg-emerald-500 px-5 py-2.5 text-xs font-black text-white shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 disabled:opacity-60">{saving ? 'جاري الحفظ...' : 'حفظ الرصيد'}</button><button type="button" onClick={onClose} className="text-xs font-black text-slate-400 transition hover:text-white">إلغاء</button></footer></form></div>;
};
const CustomerDataModal = ({ wallets, credentials, search, onSearch, currencyLabel, formatAmount, onClose, onEdit }) => <div className="fixed inset-0 z-[195] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm"><div dir="rtl" className="flex max-h-[calc(100vh-24px)] w-full max-w-[510px] flex-col overflow-hidden rounded-[22px] bg-white shadow-2xl dark:bg-[#1a1d23]"><header dir="ltr" className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-white/10"><button type="button" onClick={onClose} className="text-slate-400 transition hover:text-rose-500"><X size={20}/></button><div dir="rtl" className="flex items-center gap-2"><div className="rounded-lg border border-blue-200 bg-blue-50 p-1.5 text-blue-600 dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-300"><Wallet size={16}/></div><h2 className="text-sm font-black">بيانات العملاء</h2></div></header><div className="shrink-0 border-b border-slate-100 px-5 py-3 dark:border-white/10"><div className="relative"><Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-blue-400"/><input dir="ltr" autoFocus value={search} onChange={event => onSearch(event.target.value)} placeholder="ابحث برقم العميل..." className="w-full rounded-xl border border-blue-200 bg-blue-50/50 py-2.5 pr-10 pl-3 text-right text-[11px] font-bold outline-none transition focus:border-blue-500 dark:border-blue-400/25 dark:bg-blue-400/5"/></div></div><div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">{wallets.map((wallet, index) => { const credential = credentials.get(wallet.walletId || wallet.id); return <article key={wallet.id} className="rounded-[16px] border border-slate-200 bg-slate-50/80 p-3 text-right dark:border-white/10 dark:bg-white/[0.035]"><div className="mb-2 flex justify-start"><span dir="ltr" className="inline-flex min-w-6 items-center justify-center rounded-md border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-black text-blue-700 dark:border-blue-400/30 dark:bg-blue-400/10 dark:text-blue-200">{wallets.length - index}</span></div><div className="flex items-start justify-between gap-3"><button type="button" onClick={() => onEdit(wallet)} title="تعديل بيانات العميل" className="order-last rounded-lg border border-blue-200 bg-blue-50 p-2 text-blue-600 transition hover:bg-blue-100 dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-300"><Pencil size={14}/></button><div className="min-w-0 flex-1 space-y-2"><div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2"><span className="text-[10px] font-black text-slate-500 dark:text-slate-300">رقم الهاتف:</span><span dir="ltr" className="text-right font-mono text-[12px] font-black text-slate-800 dark:text-white">{normalizeWalletCustomerPhone(wallet.phone)}</span><span className="text-[10px] font-black text-slate-500 dark:text-slate-300">كلمة المرور:</span>{credential?.password && <span dir="ltr" className="w-fit justify-self-start rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-left font-mono text-[9px] font-black text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100">{credential.password}</span>}</div><div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 dark:border-emerald-400/25 dark:bg-emerald-400/10"><span className="text-[10px] font-black text-emerald-700 dark:text-emerald-200">رصيد العميل الحالي:</span><span dir="rtl" className="inline-flex items-baseline gap-1 text-left"><span dir="ltr" className="font-mono text-sm font-black text-emerald-700 dark:text-emerald-300">$ {formatAmount(Number(wallet.balance || 0))}</span><span className="text-[9px] font-black text-emerald-700/80 dark:text-emerald-200">{currencyLabel}</span></span></div></div></div></article>; })}{wallets.length === 0 && <div className="rounded-xl border border-dashed border-blue-200 py-8 text-center text-[11px] font-bold text-slate-400 dark:border-blue-400/20">لا توجد بيانات عميل مطابقة للبحث.</div>}</div></div></div>;

const CustomerWalletProfileModal = ({ wallet, credential, currencyCode, currencyLabel, formatAmount, saving, error, onClose, onSave }) => {
    const displayBalance = currencyCode === 'SAR' ? Number(wallet.balance || 0) / WALLET_SAR_EXCHANGE_RATE : Number(wallet.balance || 0);
    const [phone, setPhone] = useState(normalizeWalletCustomerPhone(wallet.phone));
    const [password, setPassword] = useState(credential?.password || '');
    const [balance, setBalance] = useState(String(displayBalance));
    const submit = event => { event.preventDefault(); onSave({ wallet, phone, password, balance }); };
    return <div className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"><form dir="rtl" onSubmit={submit} className="w-full max-w-[420px] overflow-hidden rounded-[22px] bg-white shadow-2xl dark:bg-[#1a1d23]"><header dir="ltr" className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-white/10"><button type="button" onClick={onClose} className="text-slate-400 transition hover:text-rose-500"><X size={19}/></button><div dir="rtl" className="flex items-center gap-2"><div className="rounded-lg border border-blue-200 bg-blue-50 p-1.5 text-blue-600 dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-300"><Pencil size={15}/></div><h2 className="text-sm font-black">تعديل بيانات العميل</h2></div></header><div className="space-y-4 px-5 py-4"><Field label="رقم الهاتف" required><input dir="ltr" required inputMode="tel" value={phone} onChange={event => setPhone(event.target.value)} placeholder="737032191" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-center font-mono text-sm font-black outline-none transition focus:border-blue-500 dark:border-white/10 dark:bg-white/5"/></Field><Field label="كلمة المرور"><div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 dark:border-amber-400/25 dark:bg-amber-400/10"><div className="flex items-center justify-between gap-3"><span className="text-[10px] font-black text-amber-700 dark:text-amber-200">كلمة المرور الحالية:</span><span className="inline-flex items-center gap-1 rounded-md bg-white/80 px-2 py-1 text-[10px] font-black text-amber-700 dark:bg-amber-400/15 dark:text-amber-100"><KeyRound size={12}/> محمية</span></div><div className="relative mt-2"><KeyRound size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-amber-500"/><input dir="ltr" type="text" inputMode="numeric" required value={password} onChange={event => setPassword(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))} placeholder="اكتب كلمة مرور جديدة لتغييرها" className="w-full rounded-lg border border-amber-200 bg-white py-2 pl-3 pr-9 text-center font-mono text-sm font-black outline-none transition placeholder:font-['Cairo'] placeholder:text-[10px] focus:border-amber-500 dark:border-amber-400/25 dark:bg-white/5"/></div></div><p className="mt-1 text-[8px] font-bold leading-4 text-slate-400">لا يمكن عرض الكلمة الأصلية بعد حفظها. أنشئ أو أدخل كلمة جديدة، ثم احفظها وأخبر العميل بها.</p></Field><Field label={`رصيد العميل الحالي (${currencyLabel})`} required><div className="relative rounded-xl border border-emerald-200 bg-emerald-50 p-1 dark:border-emerald-400/25 dark:bg-emerald-400/10"><span className="absolute left-4 top-1/2 -translate-y-1/2 font-mono text-emerald-600 dark:text-emerald-300">$</span><input dir="ltr" required inputMode="decimal" value={balance} onChange={event => setBalance(event.target.value.replace(/[^0-9.]/g, ''))} className="w-full rounded-lg bg-transparent py-2.5 pl-8 pr-3 text-center font-mono text-sm font-black text-emerald-700 outline-none dark:text-emerald-200"/></div><p className="mt-1 text-[8px] font-bold text-emerald-700/75 dark:text-emerald-200/75">الرصيد المعروض حاليًا: <span dir="ltr" className="font-mono">$ {formatAmount(Number(wallet.balance || 0))}</span></p></Field>{error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-center text-[10px] font-black text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-200">{error}</p>}</div><footer className="flex items-center gap-4 border-t border-slate-100 px-5 py-3 dark:border-white/10"><button disabled={saving} className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-black text-white shadow-lg shadow-blue-600/20 disabled:opacity-60"><Save size={15}/>{saving ? 'جاري الحفظ...' : 'حفظ البيانات'}</button><button type="button" onClick={onClose} className="text-xs font-black text-slate-500">إلغاء</button></footer></form></div>;
};

const Metric = ({ tone, icon, label, value, currencyLabel = '', openDigits = false }) => {
    const accent = tone === 'emerald' ? { icon: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-400/10 dark:text-emerald-300', value: 'text-emerald-600 dark:text-emerald-300' } : tone === 'blue' ? { icon: 'bg-blue-50 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300', value: 'text-amber-600 dark:text-amber-300' } : { icon: 'bg-violet-50 text-violet-600 dark:bg-violet-400/10 dark:text-violet-300', value: 'text-slate-800 dark:text-white' };
    return <article className="min-h-[92px] rounded-[16px] border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-white/10 dark:bg-[#101722]"><div dir="ltr" className="grid h-full grid-cols-[auto_1fr] items-center gap-3"><div className={`flex h-10 w-10 items-center justify-center rounded-xl ${accent.icon}`}>{icon}</div><div dir="rtl" className="min-w-0 self-stretch text-right"><p className="text-[10px] font-bold leading-5 text-slate-500 dark:text-slate-200">{label}</p><p className={`mt-1 whitespace-nowrap ${openDigits ? 'font-sans tabular-nums not-italic' : 'font-mono'} text-lg font-black leading-5 ${accent.value}`}>{value}</p>{currencyLabel && <p className="mt-1 text-[10px] font-bold leading-3 text-slate-500 dark:text-slate-200">{currencyLabel}</p>}</div></div></article>;
};
const Filter = ({ active, tone, onClick, children }) => <button onClick={onClick} className={`rounded-xl border px-3 py-2 text-[10px] font-black transition ${tone === 'blue' ? 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-400/40 dark:bg-blue-400/15 dark:text-blue-200' : tone === 'emerald' ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-400/40 dark:bg-emerald-400/15 dark:text-emerald-200' : tone === 'maroon' ? 'border-red-300/60 bg-red-500/10 text-red-700 italic dark:border-red-300/40 dark:bg-red-400/15 dark:text-white' : 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-400/40 dark:bg-rose-400/15 dark:text-rose-200'} ${active ? 'ring-2 ring-red-400/30 dark:ring-red-200/30' : 'opacity-80 hover:opacity-100'}`}>{children}</button>;

const InvoiceMeta = ({ label, value, ltr = false, tone = '', center = false }) => <div className={`min-h-[62px] px-3 py-2 ${center ? 'text-center' : 'text-right'}`}><p className="text-[9px] font-bold text-slate-500 dark:text-slate-400">{label}</p><div dir={ltr ? 'ltr' : undefined} className={`mt-1 truncate text-[11px] font-black ${tone === 'emerald' ? 'text-emerald-600 dark:text-emerald-400' : tone === 'amber' ? 'text-amber-600 dark:text-amber-300' : 'text-slate-800 dark:text-slate-100'}`}>{value ?? '---'}</div></div>;

const InvoiceCard = ({ order, wallet, paymentSettings, position, isLatest, rewarding, deleting, defaultReward, formatAmount, currencyLabel, onReward, onEdit, onDelete, onPrint, onChangeStatus, onManageWallet }) => {
    const [statusMenuOpen, setStatusMenuOpen] = useState(false);
    const key = statusKey(order.status);
    const complete = key === 'completed';
    const items = order.cartItems || [];
    const rewardEligible = isOrderEligibleForWalletReward(order);
    const rewardGranted = rewardEligible && order.walletRewardGranted && !order.walletRewardReversed;
    // An invoice below the minimum never displays or earns a wallet reward.
    const reward = rewardEligible ? Number(order.walletRewardAmount ?? defaultReward ?? 0) : 0;
    const stageIndex = { new: 0, processing: 1, shipping: 2, completed: 3, returned: 0 }[key] ?? 0;
    const stages = [{ label: 'قيد المراجعة', Icon: Clock3, tone: 'orange' }, { label: 'قيد التجهيز', Icon: Package, tone: 'violet' }, { label: 'قيد التوصيل', Icon: Truck, tone: 'blue' }, { label: 'مكتمل', Icon: complete ? Check : MapPin, tone: 'emerald' }];
    const choices = [['new', 'طلب جديد'], ['processing', 'قيد التجهيز'], ['shipping', 'قيد التوصيل'], ['completed', 'مكتمل'], ['returned', 'مسترجع']];
    const statusPillClass = value => ({
        new: 'border-orange-300 bg-orange-100 text-orange-700 dark:border-orange-400/35 dark:bg-orange-400/15 dark:text-orange-200',
        processing: 'border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-400/35 dark:bg-violet-400/15 dark:text-violet-200',
        shipping: 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-400/35 dark:bg-blue-400/15 dark:text-blue-200',
        completed: 'border-emerald-300 bg-emerald-100 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-400/15 dark:text-emerald-200',
        returned: 'border-red-500/60 bg-red-600/55 text-white dark:border-red-400/45 dark:bg-red-500/35 dark:text-white'
    }[value] || 'border-orange-300 bg-orange-100 text-orange-700 dark:border-orange-400/35 dark:bg-orange-400/15 dark:text-orange-200');
    const destination = order.formData?.deliveryType === 'office'
        ? 'استلام من المكتب'
        : [order.formData?.city || order.formData?.region, order.formData?.district].filter(Boolean).join(' - ') || 'توصيل للمنزل';
    const deliveryCost = Number(order.deliveryCost || 0);
    const currentWalletBalance = Number(wallet?.balance || 0);
    const invoiceBalance = Math.max(0, Number(order.remainingAmount ?? order.remaining ?? 0));
    const itemImage = item => item.image || item.imageUrl || item.images?.[0] || '/nav-logo.png';
    const itemSize = item => String(item.selectedSize || item.size || item.variant || '---').replace(/^\s*(?:المقاس|مقاس|size)\s*:?[\s-]*/i, '').trim() || '---';

    return <article className="overflow-visible rounded-[18px] border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-[#10131d]">
        <div className="relative z-20 flex min-h-12 flex-wrap items-center justify-between gap-2 rounded-t-[18px] border-b border-slate-100 px-3 py-1.5 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2"><span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-black text-slate-500 dark:bg-white/10 dark:text-slate-200">{position}</span><span dir="ltr" className="font-mono text-[11px] font-black text-blue-600 dark:text-blue-300">{order.orderId || order.id}</span><span className="text-[9px] font-bold text-slate-400">{orderDate(order.createdAt || order.date)}</span>{isLatest && <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[9px] font-black text-blue-700 dark:border-blue-400/35 dark:bg-blue-400/15 dark:text-blue-200">أحدث فاتورة</span>}</div>
            <div className="flex flex-wrap items-center gap-1.5"><div className="relative z-[80]"><button onClick={() => setStatusMenuOpen(value => !value)} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[10px] font-black ${statusPillClass(key)}`}><ChevronDown size={13}/>{statusText(key)}</button>{statusMenuOpen && <div className="absolute left-0 top-full z-[90] mt-1 w-32 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 text-right shadow-xl dark:border-slate-700 dark:bg-[#252a35]">{choices.map(([value, label]) => <button key={value} onClick={() => { setStatusMenuOpen(false); onChangeStatus(value); }} className={`block w-full rounded-md border px-3 py-2 text-right text-[10px] font-black transition ${statusPillClass(value)} ${value === key ? 'ring-2 ring-slate-400/40 dark:ring-white/30' : 'opacity-90 hover:opacity-100'}`}>{label}</button>)}</div>}</div><button onClick={onPrint} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[10px] font-black text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-400/15 dark:text-emerald-200"><Printer size={12}/> طباعة</button><button onClick={onEdit} className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[10px] font-black text-blue-700 dark:border-blue-400/35 dark:bg-blue-400/15 dark:text-blue-200"><Pencil size={12}/> تعديل</button><button type="button" disabled={deleting} onClick={onDelete} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[10px] font-black text-rose-700 transition hover:bg-rose-100 disabled:cursor-wait disabled:opacity-60 dark:border-rose-400/35 dark:bg-rose-400/15 dark:text-rose-200 dark:hover:bg-rose-400/25"><Trash2 size={12}/>{deleting ? 'جاري الحذف...' : 'حذف'}</button></div>
        </div>

        <div className="mx-3 mt-2">
            <div dir="rtl" className="grid grid-cols-2 md:grid-cols-6">
                <InvoiceMeta label="اسم العميل" value={customerName(order)}/>
                <InvoiceMeta label="الهاتف" value={customerPhone(order)} ltr center/>
                <InvoiceMeta label="كلمة المرور:" tone="amber" value={<span dir="ltr" className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] text-amber-700 dark:border-amber-500/35 dark:bg-amber-950/60 dark:text-amber-300"><span>{wallet?.pinConfigured ? 'محمي' : '---'}</span><KeyRound size={11}/></span>}/>
                <InvoiceMeta label="تكلفة التوصيل" tone="amber" value={<span dir="ltr" className="inline-flex items-center gap-1"><span>{formatAmount(deliveryCost)}</span><span className="rounded bg-amber-500/15 px-1 font-sans text-[9px]">$</span></span>}/>
                <InvoiceMeta label="المدينة / التوصيل" value={destination} center/>
                <InvoiceMeta label="طريقة الدفع" value={paymentText(order.paymentMethod || order.formData?.paymentMethod, paymentSettings)} center/>
                <InvoiceMeta label="إجمالي الفاتورة" tone="emerald" value={<span dir="rtl" className="inline-flex items-baseline gap-1"><span dir="ltr">{formatAmount(order.total)}</span><span className="font-sans text-[9px]">{currencyLabel}</span></span>}/>
            </div>
        </div>

        <div dir="rtl" className="mx-3 mt-1 flex min-h-[44px] flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-right shadow-inner shadow-emerald-900/5 dark:border-emerald-500/40 dark:bg-[#081d25] dark:shadow-black/25">
            <div className="flex min-w-0 items-center gap-2 text-[10px] font-black text-slate-700 dark:text-white"><div className="rounded-lg border border-emerald-200 bg-emerald-100 p-1 text-emerald-700 dark:border-emerald-400/20 dark:bg-emerald-400/10 dark:text-emerald-300"><Wallet size={13} strokeWidth={2.4}/></div><span className="whitespace-nowrap">إجمالي الرصيد الحالي لهذا العميل: <span className="text-[9px] text-emerald-700 dark:text-emerald-200">{currencyLabel}</span></span><span dir="ltr" className="whitespace-nowrap font-mono text-emerald-700 dark:text-emerald-400">$ {formatAmount(currentWalletBalance)}</span><span className="whitespace-nowrap text-[10px] font-bold text-slate-500 dark:text-slate-300">(هاتف: {customerPhone(order)})</span></div>
            <div className="flex flex-wrap items-center gap-2"><span className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[8px] font-black ${!rewardEligible ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-400/40 dark:bg-rose-400/10 dark:text-rose-200' : rewardGranted ? 'border-emerald-200 bg-emerald-100 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-300' : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-300'}`}><CheckCircle2 size={10}/>{!rewardEligible ? <>لا تنطبق مكافأة المحفظة: إجمالي الفاتورة أقل من {walletRewardMinimumText(order)}</> : rewardGranted ? <>تم إيداع مكافأة <span dir="ltr">(${formatAmount(reward)})</span> واختبار رصيد الفاتورة <span dir="ltr">(${formatAmount(invoiceBalance)})</span></> : complete ? <>جاري إيداع مكافأة الفاتورة <span dir="ltr">(${formatAmount(reward)})</span></> : <>مكافأة الفاتورة <span dir="ltr">(${formatAmount(reward)})</span> لا ترتفع إلا عند اكتمال الطلب</>}</span><button onClick={onManageWallet} className="rounded-lg border border-emerald-300 bg-emerald-100 px-2.5 py-1 text-[9px] font-black text-emerald-700 transition hover:bg-emerald-200 dark:border-emerald-400/45 dark:bg-emerald-400/10 dark:text-emerald-300 dark:hover:bg-emerald-400/20">تعديل الرصيد</button></div>
        </div>

        <div className="mx-3 mt-1 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 divide-y divide-slate-200 dark:border-slate-800 dark:bg-[#111522] dark:divide-slate-800">
            {items.length > 0 ? items.map((item, index) => <div key={`${item.id || item.title}-${index}`} className="flex min-h-12 items-center justify-between gap-3 px-3 py-2"><div className="flex min-w-0 flex-1 items-center gap-2 text-right"><img src={itemImage(item)} onError={event => { event.currentTarget.src = '/nav-logo.png'; }} alt="" className="h-8 w-8 shrink-0 rounded-md border border-slate-200 object-cover bg-white dark:border-slate-700 dark:bg-slate-800"/><div className="min-w-0"><p className="truncate text-[11px] font-black text-slate-800 dark:text-slate-100">{item.title || item.name || 'منتج المتجر'}</p><p className="mt-0.5 text-[8px] font-bold text-slate-500 dark:text-slate-400">مقاس {itemSize(item)} <span className="mx-1 text-slate-400 dark:text-slate-600">/</span> الكمية: {Number(item.quantity || 1)}</p></div></div><span dir="rtl" className="inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap text-slate-800 dark:text-slate-100"><span dir="ltr" className="font-['Arial','Helvetica',sans-serif] text-[11px] font-extrabold leading-none">{formatAmount(Number(item.price || 0) * Number(item.quantity || 1))}</span><span className="font-['Cairo',Arial,sans-serif] text-[10px] font-black leading-none text-slate-600 dark:text-slate-200">{currencyLabel}</span></span></div>) : <div className="py-5 text-center text-[10px] font-bold text-slate-500 dark:text-slate-400">لا توجد منتجات مسجلة لهذه الفاتورة.</div>}
        </div>

        <div className="relative mx-5 my-2 flex items-start justify-between">{[0, 1, 2].map(segment => <div key={`track-${segment}`} className={`pointer-events-none absolute top-3 h-[2px] rounded-full ${segment < stageIndex ? (stageIndex === 3 ? 'bg-emerald-500' : 'bg-gradient-to-l from-orange-400 via-violet-400 to-emerald-400') : 'bg-slate-200 dark:bg-white/10'}`} style={{ right: `calc(${12.5 + segment * 25}% + 12px)`, width: 'calc(25% - 24px)' }}/>) }{stages.map((stage, index) => <div key={stage.label} className="relative z-10 flex w-1/4 flex-col items-center gap-1"><div className={`flex h-6 w-6 items-center justify-center rounded-full border ${stage.tone === 'violet' ? 'border-violet-300 bg-white text-violet-600 dark:border-violet-300 dark:bg-white dark:text-violet-600' : stage.tone === 'emerald' && index > stageIndex ? 'border-emerald-200 bg-white text-emerald-500 dark:border-emerald-400/45 dark:bg-white dark:text-emerald-600' : index <= stageIndex ? (stage.tone === 'orange' ? 'border-orange-300 bg-orange-100 text-orange-600' : stage.tone === 'blue' ? 'border-blue-300 bg-blue-100 text-blue-600' : 'border-emerald-300 bg-emerald-100 text-emerald-600') : 'border-slate-200 bg-white text-slate-300 dark:border-white/10 dark:bg-[#10131d]'}`}><stage.Icon size={12} className={stage.tone === 'blue' ? '-scale-x-100' : undefined}/></div><span className="text-[8px] font-black text-slate-500 dark:text-slate-300">{stage.label}</span></div>)}</div>
    </article>;
};

const InvoiceEditModal = ({ order, wallet, defaultReward, currencyCode, currencyLabel, formatAmount, onClose, onSave }) => {
    const [draft, setDraft] = useState({
        ...order,
        formData: { ...order.formData },
        total: String(currencyCode === 'SAR' ? Number(order.total || 0) / WALLET_SAR_EXCHANGE_RATE : Number(order.total || 0)),
        walletRewardOverride: String(currencyCode === 'SAR' ? Number(order.walletRewardOverride ?? defaultReward ?? 0) / WALLET_SAR_EXCHANGE_RATE : Number(order.walletRewardOverride ?? defaultReward ?? 0)),
        walletBalance: String(currencyCode === 'SAR' ? Number(wallet?.balance || 0) / WALLET_SAR_EXCHANGE_RATE : Number(wallet?.balance || 0)),
        walletPassword: '',
        adminNote: order.adminNote || ''
    });
    const changeField = (field, value) => setDraft(previous => ({ ...previous, formData: { ...previous.formData, [field]: value } }));
    return <div className="fixed inset-0 z-[180] flex items-center justify-center bg-black/55 p-3 backdrop-blur-sm"><div dir="rtl" className="flex max-h-[calc(100vh-24px)] w-full max-w-[650px] flex-col overflow-hidden rounded-[22px] bg-white shadow-2xl dark:bg-[#1a1d23]"><header dir="ltr" className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-white/10"><button onClick={onClose} className="text-slate-300 transition hover:text-rose-500"><X size={20}/></button><div dir="rtl" className="flex items-center gap-1 text-right"><Pencil size={15} className="text-blue-600"/><h2 className="text-sm font-black">تعديل الفاتورة رقم <span dir="ltr">({order.orderId || order.id})</span></h2></div></header><div className="overflow-y-auto px-5 py-4"><div className="space-y-3"><Field label="اسم العميل" required><input value={draft.formData?.name || ''} onChange={event => changeField('name', event.target.value)} placeholder="اسم العميل" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-right text-xs font-bold outline-none transition focus:border-blue-500 dark:border-white/10 dark:bg-white/5" required/></Field><div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="رقم الهاتف" required><input dir="ltr" value={draft.formData?.fullPhone || draft.formData?.phone || ''} onChange={event => changeField('fullPhone', event.target.value)} placeholder="رقم الهاتف" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-right text-xs font-bold outline-none transition focus:border-blue-500 dark:border-white/10 dark:bg-white/5 text-right" required/></Field><Field label="المدينة"><input value={draft.formData?.city || ''} onChange={event => changeField('city', event.target.value)} placeholder="المدينة" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-right text-xs font-bold outline-none transition focus:border-blue-500 dark:border-white/10 dark:bg-white/5"/></Field></div><Field label="كلمة المرور"><div className="relative w-full max-w-[300px]"><KeyRound size={13} className="absolute right-3 top-1/2 -translate-y-1/2 text-amber-500"/><input dir="ltr" type="password" inputMode="numeric" value={draft.walletPassword} onChange={event => setDraft(previous => ({ ...previous, walletPassword: event.target.value.replace(/[^0-9]/g, '').slice(0, 6) }))} placeholder={wallet?.pinConfigured ? 'اتركه فارغًا لإبقاء كلمة المرور الحالية' : 'أنشئ كلمة مرور من 4 إلى 6 أرقام'} className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-3 pr-8 text-center font-mono text-[11px] font-bold outline-none transition placeholder:font-['Cairo'] placeholder:text-right placeholder:text-[9px] placeholder:font-bold focus:border-blue-500 dark:border-white/10 dark:bg-white/5"/></div><p className="mt-1 max-w-[300px] text-[8px] font-bold leading-4 text-slate-400">يُحفظ الرقم بأمان ولا يُعرض بعد الحفظ. إدخال قيمة جديدة يستبدل كلمة المرور الحالية للعميل.</p></Field><Field label="العنوان التفصيلي"><input value={draft.formData?.address || ''} onChange={event => changeField('address', event.target.value)} placeholder="العنوان التفصيلي" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-right text-xs font-bold outline-none transition focus:border-blue-500 dark:border-white/10 dark:bg-white/5"/></Field><div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label={`إجمالي المبلغ (${currencyLabel})`}><input dir="ltr" inputMode="decimal" value={draft.total} onChange={event => setDraft(previous => ({ ...previous, total: event.target.value.replace(/[^0-9.]/g, '') }))} className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-right text-xs font-bold outline-none transition focus:border-blue-500 dark:border-white/10 dark:bg-white/5 text-center font-mono"/></Field><Field label="حالة الفاتورة"><select value={draft.status || 'new'} onChange={event => setDraft(previous => ({ ...previous, status: event.target.value }))} className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-right text-xs font-bold outline-none transition focus:border-blue-500 dark:border-white/10 dark:bg-white/5 cursor-pointer"><option value="new">طلب جديد</option><option value="processing">قيد التجهيز</option><option value="shipping">قيد التوصيل</option><option value="completed">مكتمل</option><option value="returned">مسترجع</option></select></Field></div><section className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-3 dark:border-emerald-400/30 dark:bg-emerald-400/10"><div className="grid min-h-[58px] grid-cols-[1fr_auto_1fr] items-center gap-3"><div className="text-right"><p className="text-[10px] font-black text-emerald-700 dark:text-emerald-200">إجمالي الرصيد الحالي لهذا العميل:</p><p className="mt-1 text-[8px] font-bold text-emerald-700/75 dark:text-emerald-200/75">الرصيد المتاح في محفظة العميل قبل اعتماد الفاتورة</p></div><label dir="ltr" title="تعديل الرصيد الحالي" className="relative w-28 rounded-lg border border-emerald-200 bg-white px-3 py-2 text-center font-mono text-sm font-black text-emerald-600 shadow-sm transition focus-within:border-emerald-500 dark:border-emerald-400/25 dark:bg-white/10 dark:text-emerald-200"><span className="absolute left-3 top-1/2 -translate-y-1/2">$</span><input aria-label="إجمالي الرصيد الحالي لهذا العميل" dir="ltr" inputMode="decimal" value={draft.walletBalance} onChange={event => setDraft(previous => ({ ...previous, walletBalance: event.target.value.replace(/[^0-9.]/g, '') }))} className="w-full bg-transparent pl-4 text-center font-mono text-sm font-black text-emerald-600 outline-none dark:text-emerald-200"/></label><div aria-hidden="true"/></div></section><section className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-400/30 dark:bg-blue-400/10"><label className="flex items-center justify-between gap-3"><span className="text-[10px] font-black text-blue-700 dark:text-blue-200">مبلغ رصيد جديد بعد اكتمال الفاتورة ($ - {currencyLabel})</span><div className="relative w-28"><span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-blue-600">$</span><input dir="ltr" inputMode="decimal" value={draft.walletRewardOverride} onChange={event => setDraft(previous => ({ ...previous, walletRewardOverride: event.target.value.replace(/[^0-9.]/g, '') }))} className="w-full rounded-lg border border-blue-200 bg-white py-2 pl-7 pr-2 text-center font-mono text-sm font-black text-blue-600 outline-none focus:border-blue-500 dark:border-blue-400/30 dark:bg-white/10 dark:text-blue-200"/></div></label><p className="mt-2 text-[8px] font-bold leading-4 text-amber-700 dark:text-amber-200">يُضاف هذا الرصيد مرة واحدة فقط عند اختيار حالة «مكتمل» وعدم وجود مكافأة سابقة للفاتورة.</p></section><Field label="ملاحظات الفاتورة"><textarea value={draft.adminNote} onChange={event => setDraft(previous => ({ ...previous, adminNote: event.target.value }))} placeholder="اكتب ملاحظة داخلية إن وجدت" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-right text-xs font-bold outline-none transition focus:border-blue-500 dark:border-white/10 dark:bg-white/5 min-h-20 resize-none py-2"/></Field></div></div><footer className="flex shrink-0 items-center gap-4 border-t border-slate-100 px-5 py-3 dark:border-white/10"><button onClick={() => onSave(draft)} className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-black text-white shadow-lg shadow-blue-600/20"><Save size={15}/> حفظ التعديلات</button><button onClick={onClose} className="text-xs font-black text-slate-500">إلغاء</button></footer></div></div>;
};
const Field = ({ label, required, children }) => <label className="block text-right"><span className="mb-1 block text-[10px] font-black text-slate-600 dark:text-slate-200">{label}{required && <span className="mr-1 text-rose-500">*</span>}</span>{children}</label>;

export default WalletView;
