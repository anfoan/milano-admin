import { safeSessionGet, safeSessionSet, safeSessionRemove } from '../../lib/safeStorage';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
    Calculator, Search, Plus, Minus, Trash2, CreditCard, User, 
    Printer, LogOut, CheckCircle, AlertTriangle, Clock, Calendar,
    Edit, X, ShoppingCart, RefreshCw, Layers, DollarSign, ArrowLeftRight,
    RotateCcw, Monitor, Store, History, BarChart3, Wallet, ArrowLeft, ArrowRight, ChevronDown
} from 'lucide-react';
import { db, auth } from '../../lib/firebase';
import { signInAnonymously, signOut } from 'firebase/auth';
import { getAdminEmails, FALLBACK_ADMIN_EMAILS } from '../../lib/adminEmails';
import { 
    collection, doc, getDoc, getDocs, updateDoc,
    deleteDoc, query, orderBy, serverTimestamp,
    onSnapshot, runTransaction
} from 'firebase/firestore';
// eslint-disable-next-line no-unused-vars -- motion is used as <motion.div> in JSX (flat config lacks react/jsx-uses-vars)
import { motion, AnimatePresence } from 'framer-motion';
import InvoiceTemplate from '../InvoiceTemplate';
import DraggableScrollContainer from '../DraggableScrollContainer';
import { reverseWalletRewardForOrder, syncWalletRewardForOrderStatus } from '../../lib/walletRewards';
import { syncOrderInventoryForStatus } from '../../lib/orderInventorySync';
import { getCanonicalSizeStocks, getSizeStock, getSizeStocksTotal, resolveSizeKey, toStockNumber } from '../../lib/stockUtils';
import { getNextInvoiceNumber } from '../../lib/invoiceNumber';
import { notifyAdminOfNewOrder } from '../../lib/pushOrderEvent';
import { notifyAdminOfInventoryChanges } from '../../lib/pushEvent';
import { disableAdminPush } from '../../lib/pushNotifications';

const displayOrderId = (value) => String(value || '').replace(/^#+/, '');

const normalizePosWalletPhone = value => {
    const digits = String(value || '')
        .replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit))
        .replace(/[^0-9]/g, '');
    return digits.startsWith('967') && digits.length === 12 ? digits.slice(3) : digits;
};

const hashPosWalletPin = async pin => {
    const bytes = new TextEncoder().encode(`milano-wallet-v1:${pin}`);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
};

const POSWalletCreateModal = ({ onClose, onSaved, isRTL }) => {
    const [customerName, setCustomerName] = useState('');
    const [phone, setPhone] = useState('');
    const [pin, setPin] = useState('');
    const [confirmPin, setConfirmPin] = useState('');
    const [initialBalance, setInitialBalance] = useState('0');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const handleSubmit = async event => {
        event.preventDefault();
        const normalizedPhone = normalizePosWalletPhone(phone);
        if (normalizedPhone.length < 7) {
            setError(isRTL ? 'أدخل رقم هاتف صحيح للعميل.' : 'Enter a valid customer phone number.');
            return;
        }
        if (!/^[0-9]{4,6}$/.test(pin)) {
            setError(isRTL ? 'كلمة المرور يجب أن تكون من 4 إلى 6 أرقام.' : 'The password must contain 4 to 6 digits.');
            return;
        }
        if (pin !== confirmPin) {
            setError(isRTL ? 'كلمتا المرور غير متطابقتين.' : 'The passwords do not match.');
            return;
        }
        const balance = Math.max(0, Number(initialBalance || 0));
        if (!Number.isFinite(balance)) {
            setError(isRTL ? 'أدخل رصيدًا صحيحًا.' : 'Enter a valid balance.');
            return;
        }
        const walletId = `phone-${normalizedPhone}`;
        setSaving(true);
        setError('');
        try {
            const pinHash = await hashPosWalletPin(pin);
            await runTransaction(db, async transaction => {
                const walletRef = doc(db, 'customer_wallets', walletId);
                const credentialRef = doc(db, 'wallet_customer_credentials', walletId);
                const walletSnapshot = await transaction.get(walletRef);
                if (walletSnapshot.exists() && walletSnapshot.data()?.pinConfigured === true) {
                    throw new Error('PHONE_ALREADY_REGISTERED');
                }
                transaction.set(walletRef, {
                    ...(walletSnapshot.exists() ? walletSnapshot.data() : {}),
                    walletId,
                    customerName: customerName.trim() || 'عميل المتجر',
                    phone: normalizedPhone,
                    balance,
                    pinHash,
                    pinConfigured: true,
                    deviceBound: false,
                    updatedAt: serverTimestamp(),
                    ...(walletSnapshot.exists() ? {} : { createdAt: serverTimestamp() })
                }, { merge: true });
                transaction.set(credentialRef, {
                    walletId,
                    phone: normalizedPhone,
                    password: pin,
                    updatedAt: serverTimestamp()
                }, { merge: true });
            });
            onSaved?.({ customerName: customerName.trim(), phone: normalizedPhone });
            onClose();
        } catch (saveError) {
            console.error('POS wallet creation failed:', saveError);
            setError(saveError?.message === 'PHONE_ALREADY_REGISTERED'
                ? (isRTL ? 'هذا الرقم لديه محفظة مسجلة مسبقًا.' : 'This phone number already has a wallet.')
                : (isRTL ? 'تعذر إنشاء المحفظة، حاول مرة أخرى.' : 'Unable to create the wallet. Try again.'));
        } finally {
            setSaving(false);
        }
    };

    return <div className="fixed inset-0 z-[260] flex items-center justify-center bg-slate-950/65 p-3 backdrop-blur-sm">
        <form dir="rtl" onSubmit={handleSubmit} className="w-full max-w-[390px] overflow-hidden rounded-[22px] border border-blue-100 bg-white shadow-2xl dark:border-blue-400/20 dark:bg-[#1a1d23]">
            <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-white/10">
                <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 transition hover:bg-rose-50 hover:text-rose-500"><X size={19}/></button>
                <div className="flex items-center gap-2 text-right"><div className="rounded-lg bg-blue-50 p-2 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300"><Wallet size={17}/></div><div><h2 className="text-sm font-black text-slate-900 dark:text-white">إضافة محفظة عميل</h2><p className="mt-0.5 text-[9px] font-bold text-slate-400">ربط رقم العميل بمحفظة المتجر</p></div></div>
            </header>
            <div className="space-y-3 px-5 py-4">
                <input value={customerName} onChange={event => setCustomerName(event.target.value)} placeholder="اسم العميل (اختياري)" className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-right text-xs font-bold outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5" />
                <input required dir="ltr" value={phone} onChange={event => setPhone(event.target.value)} inputMode="tel" placeholder="رقم الهاتف" className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-center font-mono text-sm font-black outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5" />
                <div className="grid grid-cols-2 gap-2"><input required dir="ltr" type="password" inputMode="numeric" value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="كلمة المرور" className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2 text-center font-mono text-sm font-black outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5" /><input required dir="ltr" type="password" inputMode="numeric" value={confirmPin} onChange={event => setConfirmPin(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="تأكيد كلمة المرور" className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2 text-center font-mono text-sm font-black outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5" /></div>
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-400/25 dark:bg-blue-400/10"><label className="flex items-center justify-between gap-2 text-[10px] font-black text-blue-700 dark:text-blue-200"><span>الرصيد الابتدائي</span><input dir="ltr" inputMode="decimal" value={initialBalance} onChange={event => setInitialBalance(event.target.value.replace(/[^0-9.]/g, ''))} className="w-28 rounded-lg border border-blue-200 bg-white px-2 py-1.5 text-center font-mono text-sm font-black text-blue-700 outline-none dark:border-blue-400/25 dark:bg-white/10 dark:text-blue-200" /></label></div>
                {error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-center text-[10px] font-black text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-200">{error}</p>}
            </div>
            <footer className="flex items-center gap-3 border-t border-slate-100 px-5 py-3 dark:border-white/10"><button type="submit" disabled={saving} className="flex-1 rounded-xl bg-blue-600 py-2.5 text-xs font-black text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-700 disabled:opacity-60">{saving ? 'جاري الحفظ...' : 'حفظ وإضافة المحفظة'}</button><button type="button" onClick={onClose} className="px-2 text-xs font-black text-slate-500">إلغاء</button></footer>
        </form>
    </div>;
};

const POSView = ({ lang = 'ar', generalSettings, standalone = false }) => {
    const isRTL = lang === 'ar';
    const [posCurrencyCode, setPosCurrencyCode] = useState(generalSettings?.currency || 'YER');
    const [receiptCurrencyCode, setReceiptCurrencyCode] = useState(generalSettings?.currency || 'YER');
    const baseCurrencyCode = String(generalSettings?.currency || 'YER').toUpperCase();
    const exchangeRate = 140;
    const convertPosPrice = (value) => {
        const amount = Number(String(value ?? 0).replace(/,/g, '')) || 0;
        return posCurrencyCode === 'SAR' ? Math.round((amount / exchangeRate) * 100) / 100 : amount;
    };
    const currency = posCurrencyCode === 'SAR' ? (isRTL ? 'ريال سعودي' : 'SAR') : (isRTL ? 'ريال يمني' : 'YER');
    const currencyFontStyle = { fontFamily: "'Al-Jazeera-Arabic', Arial, sans-serif", fontWeight: 700 };
    const getInvoiceCurrencyLabel = (invoice) => {
        const code = String(invoice?.currency || invoice?.currencyCode || invoice?.formData?.currency || 'YER').toUpperCase();
        const isSar = code.includes('SAR') || code.includes('سعود');
        return isSar ? (isRTL ? 'ريال سعودي' : 'SAR') : (isRTL ? 'ريال يمني' : 'YER');
    };
    const getInvoiceCurrencyCode = (invoice) => {
        const code = String(invoice?.currency || invoice?.currencyCode || invoice?.formData?.currency || 'YER').toUpperCase();
        return code.includes('SAR') || code.includes('سعود') ? 'SAR' : 'YER';
    };
    const convertReceiptAmount = (amount, invoice) => {
        const numericAmount = Number(amount || 0);
        const sourceCurrencyCode = getInvoiceCurrencyCode(invoice);
        if (sourceCurrencyCode === receiptCurrencyCode) return numericAmount;
        return sourceCurrencyCode === 'YER'
            ? numericAmount / exchangeRate
            : numericAmount * exchangeRate;
    };
    const receiptCurrency = receiptCurrencyCode === 'SAR' ? (isRTL ? 'ريال سعودي' : 'SAR') : (isRTL ? 'ريال يمني' : 'YER');
    const formatReceiptAmount = (value) => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const formatPosPrice = (value) => Math.round(convertPosPrice(value)).toLocaleString('en-US');
    const formatDisplayedPrice = (value) => Math.round(Number(value) || 0).toLocaleString('en-US');

    // Auth States
    const [isAuthenticated, setIsAuthenticated] = useState(false);
    const [isAdminManager, setIsAdminManager] = useState(false);
    const [authLoading, setAuthLoading] = useState(true);
    const [loginUsername, setLoginUsername] = useState('');
    const [loginPassword, setLoginPassword] = useState('');
    const [loginError, setLoginError] = useState('');

    // Cashier Permissions State
    const [workerPermissions, setWorkerPermissions] = useState({
        allowDiscount: false,
        allowChangePayment: false,
        allowViewHistory: false,
        allowOnlyPrint: false,
        allowExpenses: false,
        allowManualOrder: false
    });
    const [, setCurrentWorkerId] = useState(null);

    // Store Offers Active/Closed Toggle State
    const [applyStoreOffers, setApplyStoreOffers] = useState(true);

    // POS Tab/SubView States: 'dashboard', 'sell', 'receipts'
    const [posSubView, setPosSubView] = useState('dashboard');

    // POS Cart & Catalog States
    const [products, setProducts] = useState([]);
    const [categoryOrders, setCategoryOrders] = useState({});
    const [selectedCategory, setSelectedCategory] = useState('all');
    const [showCategories, setShowCategories] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const [cartItems, setCartItems] = useState([]);
    const [customDiscount, setCustomDiscount] = useState(0);
    const [paymentMethod, setPaymentMethod] = useState('cash'); // 'cash', 'card', 'transfer'
    const [checkoutName, setCheckoutName] = useState('');
    const [editingOrderId, setEditingOrderId] = useState(null); // When editing a previous receipt

    // Receipt Log States
    const [receipts, setReceipts] = useState([]);
    const [monthlySalesByCurrency, setMonthlySalesByCurrency] = useState({ YER: 0, SAR: 0 });
    const [monthlySalesCount, setMonthlySalesCount] = useState(0);
    const [todaySalesSum, setTodaySalesSum] = useState(0);
    const [todaySalesCount, setTodaySalesCount] = useState(0);
    const [searchReceiptId, setSearchReceiptId] = useState('');
    
    // Print States
    const [selectedOrderToPrint] = useState(null);
    const [printMode] = useState(false);
    
    // Report States
    const getCurrentMonthRange = () => {
        const now = new Date();
        const formatDate = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        return {
            startDate: formatDate(new Date(now.getFullYear(), now.getMonth(), 1)),
            endDate: formatDate(new Date(now.getFullYear(), now.getMonth() + 1, 0))
        };
    };
    const initialMonthRange = getCurrentMonthRange();
    const [reportStartDate, setReportStartDate] = useState(initialMonthRange.startDate);
    const [reportEndDate, setReportEndDate] = useState(initialMonthRange.endDate);
    const [reportPeriod, setReportPeriod] = useState('custom');
    const [showReportModal, setShowReportModal] = useState(false);
    const [generatedReport, setGeneratedReport] = useState(null);
    const [showBulkReceiptPreview, setShowBulkReceiptPreview] = useState(false);
    const [bulkReceiptPreviewItems, setBulkReceiptPreviewItems] = useState([]);
    const [selectedBulkReceiptIds, setSelectedBulkReceiptIds] = useState([]);

    // Success Screen
    const [showSuccessModal, setShowSuccessModal] = useState(false);
    const [lastCreatedOrderId, setLastCreatedOrderId] = useState('');
    const [lastCreatedOrderData, setLastCreatedOrderData] = useState(null);

    // Size Selection Modal
    const [showSizeModal, setShowSizeModal] = useState(false);
    const [sizeModalProduct, setSizeModalProduct] = useState(null);
    const [sizeModalQtys, setSizeModalQtys] = useState({});
    const [showWalletModal, setShowWalletModal] = useState(false);

    const printRef = useRef(null);

    const handleReportPeriodChange = nextPeriod => {
        setReportPeriod(nextPeriod);
        if (nextPeriod === 'custom') {
            const range = getCurrentMonthRange();
            setReportStartDate(range.startDate);
            setReportEndDate(range.endDate);
            return;
        }
        const now = new Date();
        let start = new Date(now);
        let end = new Date(now);
        if (nextPeriod === 'this_week') {
            start.setDate(now.getDate() - now.getDay());
            end.setDate(start.getDate() + 6);
        } else if (nextPeriod === 'this_month') {
            start = new Date(now.getFullYear(), now.getMonth(), 1);
            end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        } else if (nextPeriod === 'this_year') {
            start = new Date(now.getFullYear(), 0, 1);
            end = new Date(now.getFullYear(), 11, 31);
        } else if (nextPeriod.startsWith('month_')) {
            const monthIdx = parseInt(nextPeriod.split('_')[1], 10) - 1;
            start = new Date(now.getFullYear(), monthIdx, 1);
            end = new Date(now.getFullYear(), monthIdx + 1, 0);
        }
        const formatDate = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        setReportStartDate(formatDate(start));
        setReportEndDate(formatDate(end));
    };

    // Check Auth Status (either Admin user or Local Worker)
    useEffect(() => {
        const unsubscribeAuth = auth.onAuthStateChanged(async (user) => {
            const isWorker = safeSessionGet('isPOSWorkerAuthenticated') === 'true';

            // Worker identity is local; never wait for the admin-email document
            // (which is intentionally unreadable to anonymous workers).
            if (isWorker) {
                setIsAdminManager(false);
                if (!user) {
                    try {
                        await signInAnonymously(auth);
                    } catch (e) {
                        console.error("Anonymous sign-in error:", e);
                        setIsAuthenticated(false);
                        setAuthLoading(false);
                        return;
                    }
                }
                setIsAuthenticated(true);
                setAuthLoading(false);
                return;
            }

            if (user) {
                // Admin check: Firestore list + fallback (case-insensitive)
                const adminList = (await getAdminEmails()) || FALLBACK_ADMIN_EMAILS;
                const combined = new Set([...adminList, ...FALLBACK_ADMIN_EMAILS]);
                if ([...combined].some(e => String(e).toLowerCase() === String(user.email || '').toLowerCase())) {
                    setIsAuthenticated(true);
                    setIsAdminManager(true);
                    setAuthLoading(false);
                    return;
                }
            }
            
            setIsAuthenticated(false);
            setAuthLoading(false);
        });

        return () => unsubscribeAuth();
    }, []);

    // Worker Login Handler
    const handleWorkerLogin = async (e) => {
        e.preventDefault();
        setLoginError('');
        
        if (!loginUsername.trim() || !loginPassword.trim()) {
            setLoginError(isRTL ? "يرجى إدخال اسم المستخدم وكلمة المرور" : "Please enter username and password");
            return;
        }

        try {
            const qWorkers = query(collection(db, "settings", "pos", "workers"));
            const snap = await getDocs(qWorkers);
            let foundWorker = null;
            snap.forEach(doc => {
                const data = doc.data();
                if (data.username === loginUsername.trim() && data.password === loginPassword.trim()) {
                    foundWorker = { id: doc.id, ...data };
                }
            });
            if (foundWorker) {
                // Sign in anonymously so Firestore rules see an authenticated user
                // (worker login is local username/password, not Firebase Auth)
                try {
                    await signInAnonymously(auth);
                } catch (authErr) {
                    console.error("Anonymous sign-in error:", authErr);
                }
                safeSessionSet('isPOSWorkerAuthenticated', 'true');
                safeSessionSet('posWorkerId', foundWorker.id);
                setIsAuthenticated(true);
                setIsAdminManager(false);
                setCurrentWorkerId(foundWorker.id);
                setWorkerPermissions({
                    allowDiscount: foundWorker.allowDiscount || false,
                    allowChangePayment: foundWorker.allowChangePayment || false,
                    allowViewHistory: foundWorker.allowViewHistory || false,
                    allowOnlyPrint: foundWorker.allowOnlyPrint || false,
                    allowExpenses: foundWorker.allowExpenses || false,
                    allowManualOrder: foundWorker.allowManualOrder || false
                });
            } else {
                setLoginError(isRTL ? "بيانات الدخول غير صحيحة" : "Incorrect login details");
            }
        } catch (err) {
            console.error("POS Login Error:", err);
            setLoginError(isRTL ? "فشل الاتصال بقاعدة البيانات" : "Database connection failed");
        }
    };

    // Logout Handler
    const handleLogout = async () => {
        try { await disableAdminPush(); } catch (_) {}
        safeSessionRemove('isPOSWorkerAuthenticated');
        if (isAdminManager) {
            // If they are Admin, let them stay logged in to Firebase but exit POS view
            if (standalone) {
                window.location.href = '/milano-dashboard-vault-77';
            } else {
                // If embedded, just switch tab
                window.location.reload();
            }
        } else {
            // Worker log out: also sign out of anonymous Firebase auth
            signOut(auth).catch(e => console.error("Sign out error:", e));
            // Worker log out redirects to store main page
            window.location.href = '/';
        }
    };

    // Real-time catalog & receipts fetch
    useEffect(() => {
        if (!isAuthenticated) return;

        // Fetch POS worker permissions from saved session
        const fetchPermissions = async () => {
            try {
                const workerId = safeSessionGet('posWorkerId');
                if (workerId) {
                    const docSnap = await getDoc(doc(db, "settings", "pos", "workers", workerId));
                    if (docSnap.exists()) {
                        const data = docSnap.data();
                        setWorkerPermissions({
                            allowDiscount: data.allowDiscount || false,
                            allowChangePayment: data.allowChangePayment || false,
                            allowViewHistory: data.allowViewHistory || false,
                            allowOnlyPrint: data.allowOnlyPrint || false,
                            allowExpenses: data.allowExpenses || false,
                            allowManualOrder: data.allowManualOrder || false
                        });
                        setCurrentWorkerId(workerId);
                    }
                }
            } catch (err) {
                console.error("Error fetching POS worker permissions:", err);
            }
        };
        fetchPermissions();

        // Keep the catalog order identical to the storefront: category order first,
        // then the manually saved product order inside each category.
        const unsubCategories = onSnapshot(collection(db, "categories"), (snap) => {
            const orders = {};
            snap.docs.forEach(categoryDoc => {
                const category = categoryDoc.data();
                if (category.name) orders[category.name] = Number(category.order ?? 9999);
            });
            setCategoryOrders(orders);
        });

        // Fetch products
        const unsubProducts = onSnapshot(collection(db, "products"), (snap) => {
            let prods = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            setProducts(prods);
        });

        // Fetch POS Receipts + External Orders (isPOS = true OR isExternal = true)
        const qReceipts = query(
            collection(db, "orders"),
            orderBy("createdAt", "desc")
        );

        const unsubReceipts = onSnapshot(qReceipts, (snap) => {
            const data = snap.docs.map(doc => {
                const rData = doc.data();
                return {
                    id: doc.id,
                    ...rData,
                    formattedDate: rData.createdAt?.toDate ? rData.createdAt.toDate().toLocaleDateString('en-GB') : rData.date || '',
                    formattedTime: rData.createdAt?.toDate ? rData.createdAt.toDate().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true }).replace(/am/i, 'ص').replace(/pm/i, 'م') : ''
                };
            }).filter(r => r.isPOS === true || r.isExternal === true); // Only POS and external invoices; storefront orders stay out
            setReceipts(data);

            // Calculate Today's Sales (for dashboard card)
            const now = new Date();
            const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            const todayOrders = data.filter(r => {
                if (r.createdAt?.toDate) {
                    return r.createdAt.toDate() >= startOfDay && r.status !== 'cancelled';
                }
                return false;
            });

            const todaySum = todayOrders.reduce((sum, r) => sum + (r.total || 0), 0);
            setTodaySalesSum(todaySum);
            setTodaySalesCount(todayOrders.length);

            // Calculate Monthly Sales excluding cancelled/returned (for receipts log)
            const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
            const monthActiveOrders = data.filter(r => {
                if (r.createdAt?.toDate) {
                    return r.createdAt.toDate() >= startOfMonth && r.status !== 'cancelled';
                }
                return false;
            });

            setMonthlySalesByCurrency(sumSalesByCurrency(monthActiveOrders));
            setMonthlySalesCount(monthActiveOrders.length);
        });

        return () => {
            unsubCategories();
            unsubProducts();
            unsubReceipts();
        };
    }, [isAuthenticated]);

    const orderedProducts = useMemo(() => [...products].sort((a, b) => {
        const categoryOrderA = categoryOrders[a.category] ?? 9999;
        const categoryOrderB = categoryOrders[b.category] ?? 9999;
        if (categoryOrderA !== categoryOrderB) return categoryOrderA - categoryOrderB;

        const productOrderA = Number(a.order ?? 999999);
        const productOrderB = Number(b.order ?? 999999);
        return productOrderA - productOrderB;
    }), [products, categoryOrders]);

    const categories = useMemo(() => [
        'all',
        ...new Set(orderedProducts.map(product => product.category).filter(Boolean))
    ], [orderedProducts]);

    // Product search filter (preserving the storefront catalog order)
    const filteredProducts = useMemo(() => orderedProducts.filter(p => {
        const matchesSearch = p.name?.toLowerCase().includes(searchTerm.toLowerCase()) || 
                             p.code?.toLowerCase().includes(searchTerm.toLowerCase());
        const matchesCategory = selectedCategory === 'all' || p.category === selectedCategory;
        return matchesSearch && matchesCategory;
    }), [orderedProducts, searchTerm, selectedCategory]);
    const getReceiptDate = (receipt) => {
        if (receipt.createdAt?.toDate) return receipt.createdAt.toDate();
        if (receipt.date) { const parsed = new Date(`${receipt.date}T00:00:00`); return Number.isNaN(parsed.getTime()) ? null : parsed; }
        return null;
    };
    const visibleReceipts = useMemo(() => receipts.filter((receipt) => {
        const receiptDate = getReceiptDate(receipt);
        let inPeriod = true;
        if (reportStartDate || reportEndDate) {
            const start = reportStartDate ? new Date(`${reportStartDate}T00:00:00`) : new Date(0);
            const end = reportEndDate ? new Date(`${reportEndDate}T23:59:59.999`) : new Date(8640000000000000);
            inPeriod = receiptDate ? receiptDate >= start && receiptDate <= end : false;
        }
        const queryText = searchReceiptId.trim().toLowerCase();
        const matchesSearch = !queryText || String(receipt.orderId || '').toLowerCase().includes(queryText) || String(receipt.formData?.name || '').toLowerCase().includes(queryText);
        return inPeriod && matchesSearch;
    }), [receipts, reportStartDate, reportEndDate, searchReceiptId]);
    const activeVisibleReceipts = useMemo(() => visibleReceipts.filter(receipt => receipt.status !== 'cancelled'), [visibleReceipts]);
    const sumSalesByCurrency = (orders) => orders.reduce((totals, order) => {
        const code = getInvoiceCurrencyCode(order);
        totals[code] += Number(order.total || 0);
        return totals;
    }, { YER: 0, SAR: 0 });
    const paymentTotals = useMemo(() => activeVisibleReceipts.reduce((totals, receipt) => {
        const method = receipt.paymentMethod === 'card' ? 'card' : receipt.paymentMethod === 'transfer' ? 'transfer' : 'cash';
        totals[method] += convertReceiptAmount(receipt.total, receipt);
        return totals;
    }, { cash: 0, card: 0, transfer: 0 }), [activeVisibleReceipts, receiptCurrencyCode]);

    const getCartItemStockLimit = (item) => {
        const product = products.find(productItem => productItem.id === item?.id);
        if (!product) return 0;
        const hasSizeInventory = product.sizeStocks && typeof product.sizeStocks === 'object' && Object.keys(product.sizeStocks).length > 0;
        return hasSizeInventory && item?.selectedSize
            ? getSizeStock(product, item.selectedSize)
            : toStockNumber(product.stock);
    };

    const handleAddToCart = (product) => {
        const sizeValues = product.variants?.find(v => v.type === 'size')?.values || [];
        const colorValues = product.variants?.find(v => v.type === 'color')?.values || [];
        const hasSizeInventory = product.sizeStocks && typeof product.sizeStocks === 'object' && Object.keys(product.sizeStocks).length > 0;
        const availableSizes = hasSizeInventory
            ? sizeValues.filter(size => getSizeStock(product, size) > 0)
            : sizeValues;
        const totalStock = hasSizeInventory
            ? availableSizes.reduce((sum, size) => sum + getSizeStock(product, size), 0)
            : toStockNumber(product.stock);
        if (totalStock <= 0) {
            alert(isRTL ? 'هذا المنتج نفذ من المخزون' : 'This product is out of stock');
            return;
        }
        // Always select the first size that still has stock.
        const defaultSize = availableSizes[0] || (!hasSizeInventory ? sizeValues[0] || '' : '');
        const defaultColor = colorValues[0] || '';

        const existingIdx = cartItems.findIndex(item => 
            item.id === product.id && 
            item.selectedSize === defaultSize && 
            item.selectedColor === defaultColor
        );

        // Sync with active store discount
        const hasDiscount = applyStoreOffers && product.priceAfterDiscount && Number(product.priceAfterDiscount) < Number(product.price);
        const finalPrice = hasDiscount ? Number(product.priceAfterDiscount) : Number(product.price);

        if (existingIdx > -1) {
            const availableStock = getCartItemStockLimit(cartItems[existingIdx]);
            if (cartItems[existingIdx].quantity >= availableStock) {
                alert(isRTL ? 'لا يمكن بيع كمية أكبر من المخزون المتوفر لهذا المنتج' : 'You cannot sell more than the available stock for this product');
                return;
            }
            const updated = [...cartItems];
            updated[existingIdx].quantity += 1;
            setCartItems(updated);
        } else {
            setCartItems([...cartItems, {
                id: product.id,
                title: product.name,
                price: convertPosPrice(finalPrice),
                originalPrice: convertPosPrice(product.price),
                costPrice: product.costPrice || 0,
                image: product.mainImage || '/nav-logo.png',
                quantity: 1,
                selectedSize: defaultSize,
                selectedColor: defaultColor,
                sizeOptions: sizeValues,
                colorOptions: colorValues
            }]);
        }
    };

    // Recalculate cart item prices reactively when applyStoreOffers changes
    useEffect(() => {
        setCartItems(prev => prev.map(item => {
            const p = products.find(prod => prod.id === item.id);
            if (!p) return item;
            const hasDiscount = applyStoreOffers && p.priceAfterDiscount && Number(p.priceAfterDiscount) < Number(p.price);
            const finalPrice = hasDiscount ? Number(p.priceAfterDiscount) : Number(p.price);
            return {
                ...item,
                price: convertPosPrice(finalPrice),
                originalPrice: convertPosPrice(p.price)
            };
        }));
    }, [applyStoreOffers, products, posCurrencyCode]);

    const handleUpdateCartItem = (index, key, val) => {
        if (key === 'quantity') {
            const currentItem = cartItems[index];
            const requestedQuantity = Math.max(1, Number(val) || 1);
            const availableStock = getCartItemStockLimit(currentItem);
            if (requestedQuantity > availableStock) {
                alert(isRTL ? 'لا يمكن بيع كمية أكبر من المخزون المتوفر لهذا المنتج' : 'You cannot sell more than the available stock for this product');
                return;
            }
            val = requestedQuantity;
        }
        const updated = [...cartItems];
        updated[index] = { ...updated[index], [key]: val };
        setCartItems(updated);
    };

    const handleRemoveFromCart = (index) => {
        setCartItems(cartItems.filter((_, idx) => idx !== index));
    };

    const calculateSubtotal = () => {
        return cartItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);
    };

    const calculateTotal = () => {
        return Math.max(0, calculateSubtotal() - Number(customDiscount));
    };

    // Complete POS Checkout
    const handlePOSCheckout = async () => {
        if (cartItems.length === 0) {
            alert(isRTL ? "السلة فارغة!" : "Cart is empty!");
            return;
        }
        setAuthLoading(true);
        let checkoutStage = 'بدء البيع';
        try {
            const subtotal = calculateSubtotal();
            const total = calculateTotal();
            const orderId = editingOrderId ? '' : await getNextInvoiceNumber(db, 'pos');

            const orderData = {
                orderId,
                status: 'completed',
                inventoryCommitted: true,
                adminViewed: false,
                currency: posCurrencyCode,
                paymentMethod: paymentMethod, // 'cash', 'card', 'transfer'
                ...(!editingOrderId ? { workerId: safeSessionGet('isPOSWorkerAuthenticated') === 'true' ? (currentWorkerId || safeSessionGet('posWorkerId') || 'unassigned') : `manager:${auth.currentUser?.uid || 'admin'}` } : {}),
                createdAt: serverTimestamp(),
                date: new Date().toLocaleDateString(isRTL ? 'ar-EG' : 'en-GB'),
                formData: {
                    name: checkoutName.trim() || (isRTL ? 'زبون محلي' : 'Local Customer'),
                    phone: '---',
                    city: isRTL ? 'البيع المباشر في المحل' : 'Direct In-store Sale',
                    address: isRTL ? 'استلام فوري من المحل' : 'Immediate Store Pickup',
                    country: 'Yemen'
                },
                cartItems: cartItems.map(item => ({
                    id: item.id,
                    title: item.title,
                    price: item.price,
                    costPrice: item.costPrice || 0,
                    quantity: item.quantity,
                    selectedSize: item.selectedSize,
                    selectedColor: item.selectedColor,
                    image: item.image
                })),
                subTotal: subtotal,
                deliveryCost: 0,
                discount: Number(customDiscount),
                total: total,
                isPOS: true,
                isExternal: false
            };

            let savedOrderDocumentId = editingOrderId || '';
            let savedOrderData = orderData;
            const orderRef = editingOrderId
                ? doc(db, "orders", editingOrderId)
                : doc(collection(db, "orders"));
            const requestedDeltas = new Map();
            const inventoryChanges = [];
            const addRequestedDelta = (item, delta) => {
                if (!item?.id) return;
                const entry = requestedDeltas.get(item.id) || { stock: 0, sizes: {} };
                entry.stock += delta * Number(item.quantity || 0);
                if (item.selectedSize) entry.sizes[item.selectedSize] = (entry.sizes[item.selectedSize] || 0) + delta * Number(item.quantity || 0);
                requestedDeltas.set(item.id, entry);
            };
            cartItems.forEach((item) => addRequestedDelta(item, -1));

            checkoutStage = editingOrderId ? 'التحقق من الفاتورة والمخزون' : 'التحقق من المخزون';
            await runTransaction(db, async (transaction) => {
                inventoryChanges.length = 0; // Keep notification data limited to the final successful transaction attempt.
                const originalSnap = editingOrderId ? await transaction.get(orderRef) : null;
                const originalData = originalSnap?.exists() ? originalSnap.data() : null;
                savedOrderData = editingOrderId && originalData ? {
                    ...orderData,
                    orderId: originalData.orderId ?? orderData.orderId,
                    createdAt: originalData.createdAt ?? orderData.createdAt,
                    date: originalData.date ?? orderData.date
                } : orderData;
                const deltas = new Map([...requestedDeltas].map(([id, value]) => [id, { stock: value.stock, sizes: { ...value.sizes } }]));
                if (editingOrderId && originalSnap?.exists()) {
                    (originalSnap.data().cartItems || []).forEach((item) => {
                        const entry = deltas.get(item.id) || { stock: 0, sizes: {} };
                        const quantity = Number(item.quantity || 0);
                        entry.stock += quantity;
                        if (item.selectedSize) entry.sizes[item.selectedSize] = (entry.sizes[item.selectedSize] || 0) + quantity;
                        deltas.set(item.id, entry);
                    });
                }
                const productRefs = [...deltas.keys()].map((id) => doc(db, "products", id));
                // Firestore transactions require all reads to complete before writes.
                // Read the product documents in order so the sale transaction is not
                // rejected by concurrent transaction reads on some devices/browsers.
                const productSnaps = [];
                for (const productRef of productRefs) {
                    productSnaps.push(await transaction.get(productRef));
                }
                productSnaps.forEach((snap, index) => {
                    if (!snap.exists()) throw new Error('PRODUCT_NOT_FOUND');
                    const data = snap.data();
                    const delta = deltas.get(productRefs[index].id);
                    const hasSizes = data.sizeStocks && Object.keys(data.sizeStocks).length > 0;
                    let nextStock;
                    if (hasSizes) {
                        const nextSizes = getCanonicalSizeStocks(data) || { ...data.sizeStocks };
                        Object.entries(delta.sizes).forEach(([size, amount]) => {
                            const resolvedKey = resolveSizeKey(nextSizes, size);
                            if (!resolvedKey) throw new Error('SIZE_NOT_FOUND');
                            const nextQuantity = toStockNumber(nextSizes[resolvedKey]) + amount;
                            if (nextQuantity < 0) throw new Error('INSUFFICIENT_SIZE_STOCK');
                            nextSizes[resolvedKey] = nextQuantity;
                        });
                        nextStock = getSizeStocksTotal(data, nextSizes) ?? Object.values(nextSizes).reduce((sum, quantity) => sum + Math.max(0, toStockNumber(quantity)), 0);
                        transaction.update(productRefs[index], { stock: nextStock, sizeStocks: nextSizes });
                    } else {
                        nextStock = toStockNumber(data.stock) + delta.stock;
                        if (nextStock < 0) throw new Error('INSUFFICIENT_STOCK');
                        transaction.update(productRefs[index], { stock: nextStock });
                    }
                    inventoryChanges.push({ id: productRefs[index].id, name: data.title || data.name || 'منتج', image: data.mainImage || data.image || '', quantity: nextStock });
                });
                if (editingOrderId) transaction.update(orderRef, { ...savedOrderData, updatedAt: serverTimestamp() });
                else {
                    transaction.set(orderRef, orderData);
                    savedOrderDocumentId = orderRef.id;
                }
            });

            if (!editingOrderId) void notifyAdminOfNewOrder({ ...orderData, id: orderRef.id }, 'pos');
            if (inventoryChanges.length) void notifyAdminOfInventoryChanges(inventoryChanges, 'pos');

            setLastCreatedOrderId(savedOrderData.orderId);
            setLastCreatedOrderData({ id: orderRef.id, ...savedOrderData });

            // A POS receipt is completed at creation; credit its phone-linked wallet once.
            // A temporary wallet issue must never prevent the sale or inventory update.
            if (savedOrderDocumentId) {
                void syncWalletRewardForOrderStatus(savedOrderDocumentId, 'completed')
                    .catch(rewardError => console.error('POS wallet reward sync failed:', rewardError));
            }

            // Auto-fix: cap negative stock at 0 without blocking the completed sale UI.
            void (async () => {
                try {
                for (const item of cartItems) {
                    const productRef = doc(db, "products", item.id);
                    const snap = await getDoc(productRef);
                    if (snap.exists()) {
                        const data = snap.data();
                        const fixes = {};
                        if (Number(data.stock || 0) < 0) fixes.stock = 0;
                        if (item.selectedSize && data.sizeStocks) {
                            const sizeQty = Number(data.sizeStocks?.[item.selectedSize] || 0);
                            if (sizeQty < 0) fixes[`sizeStocks.${item.selectedSize}`] = 0;
                        }
                        // Sync total stock with sum of sizes if product has sizes
                        if (data.sizeStocks && Object.keys(data.sizeStocks).length > 0) {
                            const sumOfSizes = getSizeStocksTotal(data) ?? Object.values(data.sizeStocks).reduce((sum, qty) => sum + Number(qty || 0), 0);
                            const currentStock = Number(data.stock || 0);
                            const adjustedStock = fixes.stock !== undefined ? 0 : currentStock;
                            if (adjustedStock !== sumOfSizes) {
                                fixes.stock = sumOfSizes;
                            }
                        }
                        if (Object.keys(fixes).length > 0) {
                            await updateDoc(productRef, fixes);
                        }
                    }
                }
                } catch (autoFixErr) {
                    console.warn("Auto-fix stock error:", autoFixErr);
                }
            })();

            setShowSuccessModal(true);
            
            // Reset state
            setCartItems([]);
            setCustomDiscount(0);
            setCheckoutName('');
            setEditingOrderId(null);
            setPaymentMethod('cash');
        } catch (err) {
            console.error("Error completing POS checkout:", { stage: checkoutStage, code: err?.code, message: err?.message, error: err });
            alert(isRTL ? "حدث خطأ أثناء إتمام عملية البيع" : "An error occurred during transaction completion");
        } finally {
            setAuthLoading(false);
        }
    };

    // Load receipt into cart for editing
    const handleEditReceipt = (receipt) => {
        // External orders are edited from Orders List (قائمة الطلبات) — POS form would convert them to POS receipts
        if (receipt.isExternal === true) {
            alert(isRTL ? "هذه فاتورة طلب خارجي — عدّلها من قائمة الطلبات" : "This is an external order — edit it from the Orders List");
            return;
        }
        setEditingOrderId(receipt.id);
        setCheckoutName(receipt.formData?.name || '');
        setCustomDiscount(receipt.discount || 0);
        setPaymentMethod(receipt.paymentMethod || 'cash');

        const loadedCart = (receipt.cartItems || []).map(item => {
            const productMatch = products.find(p => p.id === item.id) || {};
            const sizeValues = productMatch.variants?.find(v => v.type === 'size')?.values || [];
            const colorValues = productMatch.variants?.find(v => v.type === 'color')?.values || [];

            return {
                id: item.id,
                title: item.title,
                price: item.price,
                originalPrice: productMatch.price || item.price,
                costPrice: item.costPrice || 0,
                image: item.image || '/nav-logo.png',
                quantity: item.quantity,
                selectedSize: item.selectedSize || '',
                selectedColor: item.selectedColor || '',
                sizeOptions: sizeValues,
                colorOptions: colorValues
            };
        });

        setCartItems(loadedCart);
        setPosSubView('sell');
    };

    // Delete receipt and restore stock levels
    const handleDeleteReceipt = async (receipt) => {
        if (!confirm(isRTL ? "هل أنت متأكد من حذف هذا الإيصال نهائياً؟ سيتم إعادة الكميات للمخزون." : "Are you sure you want to delete this receipt permanently? Stock will be restored.")) return;

        try {
            // Restore completed product and size quantities before deletion.
            // The inventory transaction safely no-ops when nothing was committed.
            await syncOrderInventoryForStatus(receipt.id, 'cancelled');
            await reverseWalletRewardForOrder(receipt.id);
            await deleteDoc(doc(db, "orders", receipt.id));
            alert(isRTL ? "تم حذف الإيصال بنجاح" : "Receipt deleted successfully");
        } catch (err) {
            console.error("Error deleting receipt:", err);
            alert(isRTL ? "فشل حذف الإيصال" : "Failed to delete receipt");
        }
    };

    // Refund/Return receipt and restore stock levels
    const handleRefundReceipt = async (receipt) => {
        if (receipt.status === 'cancelled') {
            alert(isRTL ? "هذا الإيصال مسترجع بالفعل" : "This receipt is already refunded");
            return;
        }

        const confirmMsg = isRTL 
            ? "هل أنت متأكد من وضع هذا الإيصال كـ (مسترجع)؟ سيتم إعادة الكميات للمخزون."
            : "Are you sure you want to mark this receipt as (Refunded)? Stock will be restored.";
        if (!confirm(confirmMsg)) return;

        try {
            setAuthLoading(true);
            await syncOrderInventoryForStatus(receipt.id, 'cancelled');
            try { await syncWalletRewardForOrderStatus(receipt.id, 'cancelled'); }
            catch (rewardError) { console.error('POS wallet reward reversal failed:', rewardError); }

            alert(isRTL ? "تم تحديث حالة الإيصال كـ مسترجع بنجاح" : "Receipt status updated to refunded successfully");
        } catch (err) {
            console.error("Error refunding receipt:", err);
            alert(isRTL ? "فشل استرجاع الإيصال" : "Failed to refund receipt");
        } finally {
            setAuthLoading(false);
        }
    };

    // Print POS invoice — uses the shared invoice logo maintained in Image Settings.
    const triggerPrint = (order) => {
        const printWindow = window.open('', '_blank', 'width=330,height=500');
        if (!printWindow) {
            alert(isRTL ? 'يرجى السماح بالنوافذ المنبثقة للطبع' : 'Please allow popups for printing');
            return;
        }

        const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char]));
        const toEnglishNumber = (value) => Number(value || 0).toLocaleString('en-US');
        const paymentLabel = order.paymentMethod === 'card' ? (isRTL ? 'محفظة جيب' : 'Jib Wallet')
            : order.paymentMethod === 'transfer' ? (isRTL ? 'تحويل بنكي' : 'Bank Transfer')
            : order.paymentMethod === 'cash' || !order.paymentMethod || order.paymentMethod === 'manual' ? (isRTL ? 'نقدي / كاش' : 'Cash')
            : order.paymentMethod;
        const completed = order.status !== 'cancelled';
        const statusLabel = completed ? (isRTL ? 'مكتمل' : 'Completed') : (isRTL ? 'مسترجع' : 'Refunded');
        const receiptCurrency = getInvoiceCurrencyLabel(order);
        const date = order.createdAt?.toDate?.() || (order.date && !Number.isNaN(new Date(order.date).getTime()) ? new Date(order.date) : new Date());
        const datePart = date.toLocaleDateString('en-GB');
        const timeParts = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true }).match(/^(.+?)\s+(am|pm)$/i);
        const timeClock = timeParts?.[1] || date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true });
        const timePeriod = (timeParts?.[2] || '').toLowerCase() === 'am' ? (isRTL ? 'ص' : 'AM') : (isRTL ? 'م' : 'PM');
            const invoiceLogo = generalSettings?.invoiceLogo || '/admin-logo.png';
            const storePhone = generalSettings?.phoneNumber || '783700707';
        const logoUrl = /^https?:\/\//i.test(invoiceLogo) ? invoiceLogo : `${window.location.origin}${invoiceLogo.startsWith('/') ? '' : '/'}${invoiceLogo}`;
        const fallbackLogo = `${window.location.origin}/admin-logo.png`;
        const items = order.cartItems || [];
        const subtotal = Number(order.subTotal ?? items.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 1), 0));
        const discount = Number(order.discount || 0);
        const total = Number(order.total ?? Math.max(0, subtotal - discount));
        const itemRows = items.map(item => {
            const details = [item.selectedSize || item.size, item.selectedColor]
                .filter(Boolean)
                .join(' · ')
                .replace(/#[a-fA-F0-9]{6}/g, '')
                .replace(/#[a-fA-F0-9]{3}/g, '')
                .replace(/\s*·\s*$/, '')
                .trim();
            return `<tr><td class="item-cell"><strong>${escapeHtml(item.title || '---')}</strong>${details ? `<small>${escapeHtml(details)}</small>` : ''}</td><td class="qty-cell"><span class="plain-number">${toEnglishNumber(item.quantity || 1)}</span></td><td class="amount-cell"><span class="plain-number">${toEnglishNumber(Number(item.price || 0) * Number(item.quantity || 1))}</span></td></tr>`;
        }).join('') || `<tr><td colspan="3" class="empty">${isRTL ? 'لا توجد أصناف في الفاتورة' : 'No items in this invoice'}</td></tr>`;
            const htmlContent = `<!doctype html><html dir="${isRTL ? 'rtl' : 'ltr'}"><head><meta charset="UTF-8"><base href="${window.location.origin}/"><title>${isRTL ? 'فاتورة نقطة البيع' : 'POS Invoice'}</title><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&display=swap" rel="stylesheet"><style>
            @page{size:80mm auto;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;color:#111;font-family:'Cairo',Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}body{width:80mm;margin:0 auto}.no-print{display:block}.print-actions{display:flex;justify-content:center;align-items:center;gap:3mm;margin:4mm auto 0;width:max-content}.action-btn{min-width:28mm;border:0;border-radius:7px;padding:2mm 4mm;font:800 11px 'Cairo',sans-serif;cursor:pointer}.print-btn{background:#2563eb;color:#fff}.cancel-btn{background:#e5e7eb;color:#374151}.receipt{width:100%;padding:3mm 4mm 4mm;background:#fff}.top{display:flex;justify-content:space-between;align-items:flex-start;gap:4mm;padding-bottom:4mm;border-bottom:1px dashed #dedede}.store{min-width:0;flex:1;padding-top:3mm;text-align:right}.store-name{font-size:15px;line-height:1.2;font-weight:900;letter-spacing:-.25px}.store-address,.store-phone{margin-top:.6mm;color:#414141;font-size:10px;font-weight:700;line-height:1.45;transform:translateY(2mm)}.brand-logo{width:15mm;height:15mm;flex:0 0 15mm;object-fit:cover;border:1px solid #e5e7eb;border-radius:4mm;background:#fff;padding:0;box-shadow:0 2px 7px rgba(15,23,42,.12)}.brand-logo-wrap{display:flex;flex:0 0 15mm;flex-direction:column;align-items:center;gap:1mm}.receipt-time{display:flex;align-items:center;justify-content:center;gap:1.5mm;direction:ltr;font-family:Arial,sans-serif;font-size:10px;font-weight:900;line-height:1;transform:translateY(3px)}.receipt-period{font-size:13px;font-weight:900}.meta{padding:2.5mm 0;border-bottom:1px dashed #dedede}.meta-row{display:grid;grid-template-columns:1fr 1fr;gap:3mm;min-height:4.5mm;align-items:baseline;font-size:9px}.meta-key{color:#444;font-weight:800;text-align:right}.meta-value{font-weight:900;text-align:left;overflow-wrap:anywhere}.meta-value.ltr{direction:ltr;font-family:Arial,sans-serif}.meta-value.invoice-number{font-size:11px;letter-spacing:.25px;font-weight:900}.meta-value.status{color:${completed ? '#149a63' : '#dc2626'}}.items{width:100%;border-collapse:collapse;margin-top:3mm;table-layout:fixed}.items th{padding:0 0 2mm;border-bottom:1px dashed #999;color:#222;font-size:8px;font-weight:900}.items thead{border-bottom:1px dashed #999}.items th.item-head{text-align:right;width:57%}.items th.qty-head{text-align:center;width:15%}.items th.amount-head{text-align:left;width:28%;padding-right:0}.items td{padding:2.4mm 0;vertical-align:top;border-bottom:1px dashed #e2e2e2;font-size:10px}.item-cell{text-align:right;padding-left:2mm!important}.item-cell strong{display:block;font-size:10px;line-height:1.45}.item-cell small{display:block;margin-top:1px;color:#686868;font-size:8px;font-weight:700}.qty-cell{text-align:center!important;font-family:Arial,sans-serif;font-weight:900!important;font-variant-numeric:lining-nums;text-decoration:none!important;border-bottom:0!important}.amount-cell{display:flex;align-items:center;justify-content:flex-end;gap:1.5mm;flex-wrap:nowrap;white-space:nowrap;text-align:left!important;direction:rtl;font-family:Arial,sans-serif;font-size:12px;font-weight:900!important;font-variant-numeric:lining-nums;text-decoration:none!important;border-bottom:0!important}.plain-number{font-family:Arial,sans-serif;font-size:12px;font-weight:900;line-height:1.2;text-decoration:none!important;-webkit-text-decoration-line:none!important}.plain-currency{display:inline-block;margin-left:0;vertical-align:middle;transform:translateY(-0.5px);font-family:'Cairo',Arial,sans-serif;font-size:10px;font-weight:900;line-height:1.2;text-decoration:none!important}.amount-cell .plain-number{font-size:9px}.amount-cell .plain-currency{font-size:10px}.empty{text-align:center;color:#777;padding:6mm 0!important}.totals{margin-top:3mm;border-bottom:1px dashed #dedede;padding-bottom:3mm}.total-row{display:flex;justify-content:space-between;align-items:center;padding:1.1mm 0;font-size:10px;font-weight:700}.total-row .money{display:inline-flex;flex-direction:row-reverse;align-items:center;gap:1.3mm;direction:ltr;font-family:Arial,sans-serif;font-weight:900}.money-number{white-space:nowrap;font-family:Arial,sans-serif;font-size:12px;font-weight:900;font-variant-numeric:lining-nums;text-decoration:none!important}.money-currency{white-space:nowrap;font-family:'Cairo',Arial,sans-serif;font-size:11px;font-weight:900;text-decoration:none!important}.total-row.discount{color:#d33}.total-row.final{margin-top:1.2mm;padding-top:2mm;border-top:1px solid #d9d9d9;color:#111;font-size:14px;font-weight:900}.total-row.final{direction:rtl}.total-row.final > span:first-child{transform:none;text-align:right}.total-row.final .money{font-size:12px;transform:none}.total-row.final .money-number{font-size:11px}.footer{padding-top:4mm;padding-bottom:0;text-align:center}.footer b{display:block;font-size:11px;font-weight:900}.footer span{display:block;margin-top:1mm;color:#666;font-family:Arial,sans-serif;font-size:10px;font-weight:700}.barcode{width:42mm;height:11mm;margin:3mm auto 1mm;background:repeating-linear-gradient(90deg,#111 0 0.35mm,transparent 0.35mm 0.8mm,#111 0.8mm 1.15mm,transparent 1.15mm 1.7mm);}.barcode-number{position:relative;top:1mm;font-family:Arial,sans-serif;font-size:8px;font-weight:900;color:#444;text-align:center}.barcode-divider{border-top:1px dashed #dedede;margin:3mm 0}.barcode-thanks{text-align:center;font-size:10px;font-weight:900;color:#111}@media print{.no-print{display:none!important}.print-actions{display:none!important}.receipt{padding:4.5mm 4mm 4mm}body{width:80mm}.brand-logo{object-fit:contain!important;margin-top:1.3mm!important;padding:.7mm!important;background:#fff!important}}
            </style></head><body><main class="receipt"><header class="top"><section class="store"><div class="store-name">${escapeHtml(generalSettings?.storeName || (isRTL ? 'متجر ميلانو' : 'Milano Store'))}</div>${generalSettings?.storeAddress ? `<div class="store-address">${escapeHtml(generalSettings.storeAddress)}</div>` : ''}<div class="store-phone" dir="rtl">ت / ${escapeHtml(storePhone)}</div></section><div class="brand-logo-wrap"><img class="brand-logo" src="${escapeHtml(logoUrl)}" alt="${isRTL ? 'شعار المتجر' : 'Store logo'}" onerror="this.onerror=null;this.src='${escapeHtml(fallbackLogo)}'"/><div class="receipt-time" dir="ltr"><span class="receipt-period">${escapeHtml(timePeriod)}</span><span>${escapeHtml(timeClock)}</span></div></div></header><section class="meta"><div class="meta-row"><span class="meta-key">${isRTL ? 'رقم الإيصال:' : 'Receipt no.:'}</span><span class="meta-value ltr invoice-number">${escapeHtml(displayOrderId(order.orderId || order.id || '---'))}</span></div><div class="meta-row"><span class="meta-key">${isRTL ? 'التاريخ:' : 'Date:'}</span><span class="meta-value ltr">${escapeHtml(datePart)}</span></div><div class="meta-row"><span class="meta-key">${isRTL ? 'العميل:' : 'Customer:'}</span><span class="meta-value">${escapeHtml(order.formData?.name || (isRTL ? 'زبون محلي' : 'Walk-in Customer'))}</span></div><div class="meta-row"><span class="meta-key">${isRTL ? 'طريقة الدفع:' : 'Payment:'}</span><span class="meta-value">${escapeHtml(paymentLabel)}</span></div><div class="meta-row"><span class="meta-key">${isRTL ? 'الحالة:' : 'Status:'}</span><span class="meta-value status">${escapeHtml(statusLabel)}</span></div></section><table class="items"><thead><tr><th class="item-head">${isRTL ? 'اسم المنتج + المقاس' : 'Product name + size'}</th><th class="qty-head">${isRTL ? 'الكمية' : 'Qty'}</th><th class="amount-head">${isRTL ? 'الإجمالي' : 'Total'}</th></tr></thead><tbody>${itemRows}</tbody></table><section class="totals">${discount > 0 ? `<div class="total-row discount"><span>${isRTL ? 'الخصم:' : 'Discount:'}</span><span class="money"><span class="money-number">- ${toEnglishNumber(discount)}</span><span class="money-currency">${escapeHtml(receiptCurrency)}</span></span></div>` : ''}<div class="total-row final"><span>${isRTL ? 'الإجمالي النهائي:' : 'Final total:'}</span><span class="money"><span class="money-number">${toEnglishNumber(total)}</span><span class="money-currency">${escapeHtml(receiptCurrency)}</span></span></div></section><div class="barcode" aria-label="${escapeHtml(displayOrderId(order.orderId || order.id || ''))}"></div><div class="barcode-number">${escapeHtml(displayOrderId(order.orderId || order.id || '---'))}</div><div class="barcode-divider"></div><div class="barcode-thanks">${isRTL ? 'شكراً لتعاملكم مع متجر ميلانو.' : 'Thank you for doing business with Milano Store.'}</div><footer class="footer"></footer></main><div class="print-actions no-print"><button class="action-btn cancel-btn" onclick="window.close()">${isRTL ? 'إلغاء' : 'Cancel'}</button><button class="action-btn print-btn" onclick="window.print()">${isRTL ? 'طباعة' : 'Print'}</button></div><script>window.onload=()=>{const receipt=document.querySelector('.receipt');const actions=document.querySelector('.print-actions');const chromeHeight=Math.max(0,window.outerHeight-window.innerHeight);const contentHeight=(receipt?.getBoundingClientRect().height||0)+(actions?.getBoundingClientRect().height||0)+22;const popupHeight=Math.min(850,Math.max(390,Math.ceil(contentHeight+chromeHeight)));window.resizeTo(330,popupHeight);window.focus()}</script></body></html>`;
        printWindow.document.write(htmlContent);
        printWindow.document.close();
    };

    // Generate Custom Date Sales Report
    const handleGenerateReport = () => {
        if (!reportStartDate || !reportEndDate) {
            alert(isRTL ? "يرجى تحديد تاريخ البداية والنهاية" : "Please select start and end dates");
            return;
        }

        const start = new Date(reportStartDate);
        start.setHours(0, 0, 0, 0);
        
        const end = new Date(reportEndDate);
        end.setHours(23, 59, 59, 999);

        const rangeReceipts = receipts.filter(r => {
            if (r.createdAt?.toDate) {
                const date = r.createdAt.toDate();
                return date >= start && date <= end;
            }
            return false;
        });

        let totalSales = 0;
        let totalCost = 0;
        let totalDelivery = 0;
        let activeCount = 0;
        let paymentBreakdown = { cash: 0, card: 0, transfer: 0 };
        const salesByCurrency = { YER: 0, SAR: 0 };
        
        rangeReceipts.forEach(r => {
            if (r.status !== 'cancelled') {
                activeCount += 1;
                totalSales += (r.total || 0);
                salesByCurrency[getInvoiceCurrencyCode(r)] += Number(r.total || 0);
                totalDelivery += (r.deliveryCost || 0);
                const pMethod = r.paymentMethod || 'cash';
                paymentBreakdown[pMethod] = (paymentBreakdown[pMethod] || 0) + (r.total || 0);

                // Cost calculation
                (r.cartItems || []).forEach(item => {
                    totalCost += (item.costPrice || 0) * (item.quantity || 1);
                });
            }
        });

        const netProfit = totalSales - totalDelivery - totalCost;

        setGeneratedReport({
            startDate: reportStartDate,
            endDate: reportEndDate,
            receiptsCount: activeCount,
            totalSales,
            salesByCurrency,
            netProfit,
            paymentBreakdown,
            receipts: rangeReceipts
        });
        
        setShowReportModal(true);
    };

    const handlePrintReport = (reportData = generatedReport) => {
        if (!reportData) return;
        const htmlContent = `
          <!DOCTYPE html>
          <html dir="rtl">
          <head>
              <title></title>
              <meta charset="UTF-8">
              <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;900&display=swap" rel="stylesheet">
              <style>
                  @page {
                      size: A4 portrait;
                      margin: 6mm 10mm;
                  }
                  * { box-sizing: border-box; }
                  body { font-family: 'Cairo', sans-serif; padding: 0; background: #fff; margin: 0; direction: rtl; color: #111827; }
                  
                  .print-btn { background: #111827; color: #fff; border: none; padding: 8px 20px; border-radius: 8px; cursor: pointer; font-weight: bold; font-family: 'Cairo', sans-serif; font-size: 13px; margin-bottom: 12px; }
                  .print-btn:hover { background: #1f2937; }

                  .report-container { width: 100%; max-width: 800px; margin: 0 auto; padding: 10px; }

                  .store-header { display: flex; flex-direction: row; justify-content: space-between; align-items: flex-start; margin-bottom: 10px; border-bottom: 2px solid #9ca3af; padding-bottom: 10px; page-break-inside: avoid; break-inside: avoid; }
                  .store-logo { width: 56px; height: 56px; border-radius: 12px; object-fit: cover; }
                  .store-text { text-align: right; font-family: 'Cairo', system-ui, sans-serif; }
                  .store-name { font-family: 'Cairo', system-ui, sans-serif; font-size: 20px; font-weight: 900; color: #111827; line-height: 1.35; }
                  .store-info { font-family: 'Cairo', system-ui, sans-serif; font-size: 14px; font-weight: 700; color: #374151; line-height: 1.5; margin-top: 3px; }
                  
                  .report-title { text-align: center; margin: 0; font-weight: 900; font-size: 15px; color: #111827; }
                  .report-date { text-align: center; margin: 2px 0 0 0; font-weight: 600; font-size: 11px; color: #6b7280; }
                  
                  .payment-grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; margin-top: 4px; page-break-inside: avoid; break-inside: avoid; }
                  .payment-card { border: 1px solid #e5e7eb; border-radius: 10px; padding: 6px 10px; text-align: center; background: #f9fafb; }
                  .payment-label { display: block; font-size: 9px; font-weight: 700; color: #6b7280; }
                  .payment-val { display: block; font-size: 13px; font-weight: 900; margin-top: 2px; font-family: monospace; color: #111827; }
                  
                  .table-title { font-size: 11px; font-weight: 900; color: #374151; margin: 8px 0 4px 0; }
                  table { width: 100%; border-collapse: collapse; font-size: 10px; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; }
                  th { background: #f3f4f6; padding: 5px 6px; text-align: right; border-bottom: 2px solid #d1d5db; font-weight: 700; font-size: 9px; color: #374151; }
                  td { padding: 4px 6px; border-bottom: 1px solid #e5e7eb; color: #374151; font-size: 9.5px; }
                  tr { page-break-inside: avoid; break-inside: avoid; }
                  .completed-val { color: #10b981; font-weight: bold; }
                  .cancelled-val { color: #ef4444; font-weight: bold; }
                  
                  .bottom-totals { margin-top: 2px; border-top: 2px solid #e5e7eb; padding-top: 2px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; page-break-inside: avoid; break-inside: avoid; }
                  .bottom-card-sales { border: 2px solid #10b981; border-radius: 10px; padding: 1px 5px; text-align: center; background: #f1f3f5; min-height: 0; }
                  .bottom-card-profit { border: 2px solid #2563eb; border-radius: 10px; padding: 1px 5px; text-align: center; background: #f1f3f5; min-height: 0; }
                  .bottom-card-count { border: 2px solid #8b5cf6; border-radius: 10px; padding: 1px 5px; text-align: center; background: #f1f3f5; min-height: 0; }
                  .bottom-card-sales, .bottom-card-profit { min-width: 0; padding: 5px 8px; display: flex; flex-direction: column; align-items: center; justify-content: center; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                  .bottom-total-amount { display: flex; direction: rtl; align-items: baseline; justify-content: center; gap: 5px; width: 100%; margin-top: 3px; font-size: 13px; line-height: 1.5; font-weight: 900; white-space: nowrap; }
                  .bottom-total-amount bdi { font-family: Arial, sans-serif; }
                  .bottom-total-amount .total-currency { font-family: 'Cairo', sans-serif; font-size: 11px; }
                  .bottom-card-sales .bottom-total-amount { color: #10b981; }
                  .bottom-card-profit .bottom-total-amount { color: #2563eb; }
                  
                  @media print {
                      .print-btn { display: none !important; }
                      .report-container { padding: 0 !important; max-width: 100% !important; }
                      body { padding: 0 !important; }
                  }
              </style>
          </head>
          <body>
              <div class="report-container">
                  <button class="print-btn" onclick="window.print()">${isRTL ? 'طباعة التقرير' : 'Print Report'}</button>

                  <div class="store-header">
                      <div class="store-text">
                          <div class="store-name">${generalSettings?.storeName || (isRTL ? 'متجر ميلانو الرياضي' : 'Milano Sports')}</div>
                          ${generalSettings?.storeAddress ? `<div class="store-info">${isRTL ? 'العنوان : ' : 'Address: '}${generalSettings.storeAddress}</div>` : ''}
                          ${generalSettings?.phoneNumber ? `<div class="store-info">${isRTL ? 'الهاتف : ' : 'Phone: '}${generalSettings.phoneNumber}</div>` : ''}
                      </div>
                      <img class="store-logo" src="${generalSettings?.profileImage || generalSettings?.storeLogo || '/logo-icon.jpg'}" alt="شعار المحل" onerror="this.style.display='none'" />
                  </div>

                  <h1 class="report-title">${isRTL ? 'ملخص مبيعات نقطة البيع' : 'POS Sales Report'}</h1>
                  <p class="report-date">${isRTL ? `من تاريخ ${reportData.startDate} إلى تاريخ ${reportData.endDate}` : `From ${reportData.startDate} to ${reportData.endDate}`}</p>

                  <h3 class="table-title">${isRTL ? 'تفصيل طرق الدفع' : 'Payment Method Details'}</h3>
                  <div class="payment-grid">
                      <div class="payment-card">
                          <span class="payment-label">${isRTL ? 'نقدي (كاش)' : 'Cash'}</span>
                          <span class="payment-val">${(reportData.paymentBreakdown.cash || 0).toLocaleString()} ${currency}</span>
                      </div>
                      <div class="payment-card">
                          <span class="payment-label">${isRTL ? 'محفظة جيب' : 'Jib Wallet'}</span>
                          <span class="payment-val">${(reportData.paymentBreakdown.card || 0).toLocaleString()} ${currency}</span>
                      </div>
                      <div class="payment-card">
                          <span class="payment-label">${isRTL ? 'تحويل بنكي' : 'Transfer'}</span>
                          <span class="payment-val">${(reportData.paymentBreakdown.transfer || 0).toLocaleString()} ${currency}</span>
                      </div>
                  </div>

                  <h3 class="table-title">${isRTL ? 'سجل الإيصالات خلال الفترة' : 'Invoices List'}</h3>
                  <table>
                      <thead>
                          <tr>
                              <th style="width:32px; text-align:center;">#</th>
                              <th style="text-align:right;">${isRTL ? 'رقم الفاتورة' : 'Invoice'}</th>
                              <th style="text-align:right;">${isRTL ? 'اسم العميل' : 'Customer'}</th>
                              <th style="text-align:right;">${isRTL ? 'طريقة الدفع' : 'Payment'}</th>
                              <th style="text-align:right;">${isRTL ? 'التاريخ والوقت' : 'Date & Time'}</th>
                              <th style="text-align:left;">${isRTL ? 'إجمالي الطلب' : 'Total'}</th>
                              <th style="text-align:center;">${isRTL ? 'الحاله' : 'Status'}</th>
                          </tr>
                      </thead>
                      <tbody>
                          ${reportData.receipts.map((r, idx) => {
                              const paymentLabel = r.paymentMethod === 'card' ? (isRTL ? 'محفظة جيب' : 'Jib Wallet') :
                                  r.paymentMethod === 'transfer' ? (isRTL ? 'تحويل بنكي' : 'Bank Transfer') :
                                  (isRTL ? 'نقدي / كاش' : 'Cash');
                              return `
                              <tr>
                                  <td style="text-align:center; color:#9ca3af;">${idx + 1}</td>
                                  <td style="font-family:monospace; font-weight:bold;">${displayOrderId(r.orderId)}</td>
                                  <td style="font-weight: bold;">${r.formData?.name || (isRTL ? 'زبون محلي' : 'Walk-in')}</td>
                                  <td>${paymentLabel}</td>
                                  <td>${r.formattedDate}</td>
                                  <td style="text-align:left; font-weight: 900; font-family: monospace;">${r.total?.toLocaleString()} ${getInvoiceCurrencyLabel(r)}</td>
                                  <td style="text-align:center;">
                                      <span class="${r.status === 'cancelled' ? 'cancelled-val' : 'completed-val'}">
                                          ${r.status === 'cancelled' ? (isRTL ? 'مسترجع' : 'Refunded') : (isRTL ? 'مكتمل' : 'Completed')}
                                      </span>
                                  </td>
                              </tr>
                              `;
                          }).join('')}
                          ${reportData.receipts.length === 0 ? '<tr><td colspan="7" style="text-align:center; color:#9ca3af; padding:15px;">' + (isRTL ? 'لا توجد فواتير في هذه الفترة' : 'No invoices found') + '</td></tr>' : ''}
                      </tbody>
                  </table>
                  
                  <div class="bottom-totals">
                      <div class="bottom-card-sales">
                          <span style="display: block; font-size: 9px; font-weight: 700; color: #4b5563;">${isRTL ? 'الإجمالي النهائي' : 'Final Total'}</span>
                          <div class="bottom-total-amount"><bdi dir="ltr">${reportData.totalSales.toLocaleString()}</bdi><span dir="rtl" class="total-currency">${currency}</span></div>
                      </div>
                      <div class="bottom-card-profit">
                          <span style="display: block; font-size: 9px; font-weight: 700; color: #4b5563;">${isRTL ? 'صافي الأرباح' : 'Net Profit'}</span>
                          <div class="bottom-total-amount"><bdi dir="ltr">${reportData.netProfit.toLocaleString()}</bdi><span dir="rtl" class="total-currency">${currency}</span></div>
                      </div>
                      <div class="bottom-card-count">
                          <span style="display: block; font-size: 9px; font-weight: 700; color: #4b5563;">${isRTL ? 'عدد الفواتير' : 'Transactions'}</span>
                          <span style="display: block; font-size: 14px; font-weight: 900; color: #8b5cf6; margin-top: 2px; font-family: monospace;">${reportData.receiptsCount}</span>
                      </div>
                  </div>
              </div>
          </body>
          </html>
        `;
        const printWindow = window.open('', '_blank', 'width=900,height=800');
        if (!printWindow) {
            alert("يرجى السماح بالنوافذ المنبثقة");
            return;
        }
        printWindow.document.write(htmlContent);
        printWindow.document.close();
    };

    const handlePrintVisibleReceipts = () => {
        setBulkReceiptPreviewItems(visibleReceipts);
        setSelectedBulkReceiptIds(visibleReceipts.map(receipt => receipt.id));
        setShowBulkReceiptPreview(true);
    };
    const toggleBulkReceipt = (receiptId) => {
        setSelectedBulkReceiptIds(current => current.includes(receiptId)
            ? current.filter(id => id !== receiptId)
            : [...current, receiptId]);
    };
    const toggleAllBulkReceipts = () => {
        setSelectedBulkReceiptIds(current => current.length === bulkReceiptPreviewItems.length
            ? []
            : bulkReceiptPreviewItems.map(receipt => receipt.id));
    };
    const printSelectedSmallReceipts = () => {
        const selected = bulkReceiptPreviewItems.filter(receipt => selectedBulkReceiptIds.includes(receipt.id));
        if (selected.length === 0) return;
        const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char]));
        const toEnglishNumber = (value) => Number(value || 0).toLocaleString('en-US');
        const receiptCurrency = (receipt) => escapeHtml(getInvoiceCurrencyLabel(receipt));
        const receiptHtml = selected.map((receipt) => {
            const items = receipt.cartItems || [];
            const subtotal = Number(receipt.subTotal ?? items.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 1), 0));
            const total = Number(receipt.total ?? subtotal);
            const discount = Number(receipt.discount || 0);
            const date = receipt.createdAt?.toDate?.() || new Date();
            const dateText = date.toLocaleDateString('en-GB');
            const timeText = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true }).replace(/am/i, 'ص').replace(/pm/i, 'م');
            const rows = items.map(item => `<div class="item-row"><span>${escapeHtml(item.title || '---')}${(item.selectedSize || item.size) ? `<small>${escapeHtml(item.selectedSize || item.size)}</small>` : ''}</span><b>${toEnglishNumber(item.quantity || 1)}</b><strong>${toEnglishNumber(Number(item.price || 0) * Number(item.quantity || 1))}</strong></div>`).join('');
            const discountMarkup = discount > 0 ? `<div class="discount-row"><b>الخصم:</b><strong>- ${toEnglishNumber(discount)} ${receiptCurrency(receipt)}</strong></div>` : '';
            const timePeriod = timeText.endsWith('م') ? 'م' : 'ص';
            const timeDigits = timeText.replace(/\s*[صم]$/, '');
            const phoneText = escapeHtml(generalSettings?.phoneNumber || '783700707');
            return `<article class="receipt"><header><div class="store-info"><h1>${escapeHtml(generalSettings?.storeName || 'متجر ميلانو')}</h1><p class="store-address">${escapeHtml(generalSettings?.storeAddress || '')}</p><p class="store-phone">ت / ${phoneText}</p></div><div class="logo-block"><img src="${escapeHtml(generalSettings?.invoiceLogo || '/admin-logo.png')}"/><div class="receipt-time"><span>${timePeriod}</span><b>${timeDigits}</b></div></div></header><section class="meta"><div><span>رقم الإيصال:</span><b class="receipt-number">${escapeHtml(displayOrderId(receipt.orderId || receipt.id))}</b></div><div><span>التاريخ:</span><b>${dateText}</b></div><div><span>العميل:</span><b>${escapeHtml(receipt.formData?.name || 'زبون محلي')}</b></div><div><span>طريقة الدفع:</span><b>${receipt.paymentMethod === 'card' ? 'محفظة جيب' : receipt.paymentMethod === 'transfer' ? 'تحويل بنكي' : 'نقدي / كاش'}</b></div><div><span>الحالة:</span><b class="status">${receipt.status === 'cancelled' ? 'مسترجع' : 'مكتمل'}</b></div></section><div class="items-head"><span>اسم المنتج + المقاس</span><b>الكمية</b><strong>الإجمالي</strong></div>${rows}${discountMarkup}<div class="final"><b>الإجمالي النهائي:</b><strong>${toEnglishNumber(total)} ${receiptCurrency(receipt)}</strong></div><div class="barcode"></div><small class="barcode-id">${escapeHtml(displayOrderId(receipt.orderId || receipt.id))}</small><div class="dash"></div><h2>شكراً لتعاملكم مع متجر ميلانو.</h2></article>`;
        }).join('');
        const printWindow = window.open('', '_blank', 'width=330,height=700');
        if (!printWindow) { alert(isRTL ? 'يرجى السماح بالنوافذ المنبثقة للطبع' : 'Please allow popups for printing'); return; }
        printWindow.document.write(`<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>طباعة الفواتير</title><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&display=swap" rel="stylesheet"><style>@page{size:80mm auto;margin:4mm 0 0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;color:#111;font-family:'Cairo',Arial,sans-serif;overflow-x:hidden}body{width:80mm;margin:0 auto;padding-top:1mm}.receipt{width:80mm;min-height:95mm;padding:4mm 3.5mm;border-bottom:1px dashed #999;page-break-after:always}.receipt:last-child{page-break-after:auto}header{display:flex;justify-content:space-between;gap:4mm;border-bottom:1px dashed #aaa;padding-bottom:4mm}header h1{font-size:15px;line-height:1.2;margin:0;font-weight:900;letter-spacing:-.25px}header p{font-size:10px;margin:.6mm 0;font-weight:700;line-height:1.45;color:#414141}.store-info{text-align:right;flex:1;min-width:0;padding-top:3mm}.store-address,.store-phone{transform:translateY(2mm)}.store-phone{direction:rtl;text-align:right;white-space:nowrap}.logo-block{display:flex;flex-direction:column;align-items:center;gap:1mm;flex:0 0 15mm}.logo-block img{width:15mm;height:15mm;object-fit:cover;border:1px solid #e5e7eb;border-radius:4mm;background:#fff;padding:0;box-shadow:0 2px 7px rgba(15,23,42,.12)}.receipt-time{display:flex;direction:ltr;align-items:center;justify-content:center;gap:1.5mm;transform:translateY(3px);font-family:Arial,sans-serif;font-size:10px;line-height:1;font-weight:900;white-space:nowrap}.receipt-time span{font-size:13px;font-weight:900}.receipt-time b{font-weight:900}.meta{border-bottom:1px dashed #aaa;padding:1.5mm 0;font-size:12px;font-weight:900}.meta div{display:flex;justify-content:space-between;gap:2mm;padding:.6mm 0;font-weight:900}.meta div span,.meta div b{font-weight:900}.receipt-number{font-size:14px;letter-spacing:.2px;color:#111}.items-head,.item-row{display:grid;grid-template-columns:1fr 15% 28%;gap:2mm;align-items:center;font-size:12px;padding:1.5mm 0;border-bottom:1px dashed #ccc}.items-head{font-weight:900;border-bottom:1px solid #777}.items-head b,.item-row b{text-align:center}.items-head strong,.item-row strong{text-align:left;direction:ltr;white-space:nowrap}.item-row span{min-width:0;text-align:right;font-weight:700}.item-row small{display:block;margin-top:1mm;font-size:11px;line-height:1.25;font-weight:900;color:#444}.discount-row{display:flex;justify-content:space-between;align-items:center;padding:2mm 0;border-bottom:1px dashed #ccc;color:#b42318;font-size:13px;font-weight:900}.status{color:#149a63}.final{display:flex;justify-content:space-between;align-items:center;padding-top:3mm;margin-top:2mm;border-top:1px solid #111;font-size:15px;font-weight:900}.final strong{font-size:14px;direction:ltr;white-space:nowrap}.barcode{height:10mm;width:42mm;margin:4mm auto 1mm;background:repeating-linear-gradient(90deg,#111 0 .35mm,transparent .35mm .8mm,#111 .8mm 1.15mm,transparent 1.15mm 1.7mm)}.barcode-id{display:block;position:relative;top:1mm;text-align:center;font-size:8px;font-weight:900;color:#444;direction:ltr}.dash{border-top:1px dashed #aaa;margin:3mm 0}.receipt h2{text-align:center;font-size:13px;margin:0;font-weight:900}@media print{html,body{width:80mm;margin:0 auto}.receipt{width:80mm;page-break-after:always}.receipt:last-child{page-break-after:auto}}</style></head><body>${receiptHtml}</body></html>`);
        printWindow.document.close();
        printWindow.focus();
        printWindow.onload = async () => {
            try { await printWindow.document.fonts?.ready; } catch (_) { /* continue if font loading is unavailable */ }
            printWindow.print();
        };
    };

    if (authLoading) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[#0a0a0b] font-['Cairo']">
                <div className="flex flex-col items-center gap-3">
                    <div className="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
                    <p className="text-gray-500 font-bold">{isRTL ? "جاري التحقق..." : "Checking permissions..."}</p>
                </div>
            </div>
        );
    }

    // 1. Render Login Screen if not authenticated
    if (!isAuthenticated) {
        if (!standalone) {
            return (
                <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[#0a0a0b] font-['Cairo']">
                    <div className="flex flex-col items-center gap-3">
                        <div className="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
                        <p className="text-gray-500 font-bold">{isRTL ? "جاري تهيئة نقطة البيع..." : "Preparing point of sale..."}</p>
                    </div>
                </div>
            );
        }
        return (
            <div className="min-h-screen bg-gray-50 dark:bg-[#0a0a0b] flex items-center justify-center p-4 font-['Cairo']" dir={isRTL ? 'rtl' : 'ltr'}>
                <div className="max-w-md w-full bg-white dark:bg-[#1c1c1e] rounded-[32px] p-8 shadow-2xl border border-gray-100 dark:border-white/5">
                    <div className="flex flex-col items-center mb-8">
                        <div className="w-20 h-20 bg-blue-50 dark:bg-blue-500/10 rounded-[24px] flex items-center justify-center mb-4 text-blue-600 dark:text-blue-500">
                            <Calculator size={40} />
                        </div>
                        <h1 className="text-2xl font-black text-gray-800 dark:text-white">
                            {isRTL ? "نقطة بيع ميلانو" : "Milano POS"}
                        </h1>
                        <p className="text-gray-400 font-bold mt-2">
                            {isRTL ? "تسجيل دخول كاشير المحل" : "Staff Cashier Login"}
                        </p>
                    </div>

                    {loginError && (
                        <div className="mb-6 p-4 bg-red-50 dark:bg-red-500/10 border border-red-100 dark:border-red-500/20 rounded-xl text-red-600 dark:text-red-400 text-sm font-bold text-center">
                            {loginError}
                        </div>
                    )}

                    <form onSubmit={handleWorkerLogin} className="space-y-6">
                        <div className="space-y-2">
                            <label className="text-sm font-black text-gray-700 dark:text-gray-300 block">
                                {isRTL ? "اسم المستخدم" : "Username"}
                            </label>
                            <input
                                type="text"
                                value={loginUsername}
                                onChange={(e) => setLoginUsername(e.target.value)}
                                className="w-full bg-gray-50 dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-2xl py-4 px-4 outline-none focus:border-blue-500 text-gray-900 dark:text-white font-bold text-right"
                                placeholder={isRTL ? "اسم المستخدم" : "Username"}
                                required
                            />
                        </div>

                        <div className="space-y-2">
                            <label className="text-sm font-black text-gray-700 dark:text-gray-300 block">
                                {isRTL ? "كلمة المرور" : "Password"}
                            </label>
                            <input
                                type="password"
                                value={loginPassword}
                                onChange={(e) => setLoginPassword(e.target.value)}
                                className="w-full bg-gray-50 dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-2xl py-4 px-4 outline-none focus:border-blue-500 text-gray-900 dark:text-white font-bold text-right"
                                placeholder="••••••••"
                                required
                            />
                        </div>

                        <button
                            type="submit"
                            className="w-full py-4 bg-blue-600 text-white rounded-2xl font-black text-base hover:bg-blue-700 transition-colors shadow-lg shadow-blue-600/20"
                        >
                            {isRTL ? "تسجيل الدخول" : "Log In"}
                        </button>
                    </form>
                </div>
            </div>
        );
    }

    // 2. Render Printable Invoice Mode
    if (printMode && selectedOrderToPrint) {
        return (
            <div className="bg-white p-0 m-0 print:block">
                <InvoiceTemplate 
                    ref={printRef} 
                    orders={[selectedOrderToPrint]} 
                    lang={lang} 
                    hideHeader={true} 
                    generalSettings={generalSettings} 
                />
            </div>
        );
    }

    // 3. Main POS Workstation Layout
    return (
        <div className={`min-h-screen bg-[#f8f9fa] dark:bg-[#0a0a0b] flex flex-col font-['Cairo'] ${standalone ? 'p-3 sm:p-4 lg:p-6' : 'p-0'} transition-colors duration-300`} dir={isRTL ? 'rtl' : 'ltr'}>
            
            {posSubView === 'dashboard' ? (
                // --- POS DASHBOARD LANDING PAGE ---
                <div className="flex-1 max-w-6xl mx-auto w-full p-3 sm:p-4 lg:p-6 flex flex-col gap-4 lg:gap-6 overflow-y-auto">
                    {/* Header */}
                    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4 pb-4 border-b border-gray-100 dark:border-white/5">
                        <div className="relative -top-5">
                            <h2 className="text-2xl font-black text-gray-800 dark:text-white">
                                {isRTL ? "نقطة البيع" : "Point of Sale"}
                            </h2>
                            <p className="text-xs text-gray-400 font-bold mt-1">
                                {isRTL ? "اختر إجراء للمتابعة" : "Select an action to proceed"}
                            </p>
                        </div>
                        <div className="relative -top-5 flex items-center gap-3">
                            <span className="text-xs font-bold text-gray-500 bg-gray-100 dark:bg-white/5 px-3 py-1.5 rounded-xl border border-gray-200 dark:border-white/5">
                                {isRTL ? `المشغل: ${isAdminManager ? 'المدير العام' : 'كاشير المحل'}` : `Operator: ${isAdminManager ? 'General Manager' : 'Cashier'}`}
                            </span>
                            <button
                                onClick={handleLogout}
                                className="p-2.5 bg-red-50 dark:bg-red-500/10 text-red-600 rounded-xl hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors"
                                title={isRTL ? "تسجيل الخروج" : "Logout"}
                            >
                                <LogOut size={18} />
                            </button>
                        </div>
                    </div>

                    {/* 3 Cards Grid */}
                    <div className="relative -top-8 grid grid-cols-1 md:grid-cols-3 gap-6">
                        {/* Card 1: Enter Terminal */}
                        <div
                            onClick={() => setPosSubView('sell')}
                            className="group cursor-pointer bg-white dark:bg-[#1c1c1e] p-6 md:p-8 rounded-[28px] border border-gray-100 dark:border-white/5 shadow-sm hover:shadow-xl hover:border-blue-500 transition-all flex flex-col items-center text-center"
                        >
                            <div className="w-16 h-16 bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-500 rounded-2xl flex items-center justify-center mb-4 group-hover:scale-105 transition-transform duration-300">
                                <Monitor size={28} />
                            </div>
                            <h3 className="text-sm font-black text-gray-800 dark:text-white mb-1.5">
                                {isRTL ? "تسجيل الدخول لنقطة البيع" : "Open POS Terminal"}
                            </h3>
                            <p className="text-[10px] text-gray-400 font-bold">
                                {isRTL ? "الدخول لشاشة الكاشير وبدء البيع" : "Enter cashier mode and start selling"}
                            </p>
                        </div>

                        {/* Card 2: Receipts Log */}
                        {(isAdminManager || workerPermissions.allowViewHistory) ? (
                            <div
                                onClick={() => setPosSubView('receipts')}
                                className="group cursor-pointer bg-white dark:bg-[#1c1c1e] p-6 md:p-8 rounded-[28px] border border-gray-100 dark:border-white/5 shadow-sm hover:shadow-xl hover:border-purple-500 transition-all flex flex-col items-center text-center"
                            >
                                <div className="w-16 h-16 bg-purple-50 dark:bg-purple-500/10 text-purple-600 dark:text-purple-400 rounded-2xl flex items-center justify-center mb-4 group-hover:scale-105 transition-transform duration-300">
                                    <History size={28} />
                                </div>
                                <h3 className="text-sm font-black text-gray-800 dark:text-white mb-1.5">
                                    {isRTL ? "سجل الإيصالات (تعديل/طباعة)" : "View Receipts (Edit/Print)"}
                                </h3>
                                <p className="text-[10px] text-gray-400 font-bold">
                                    {isRTL ? "سجل المبيعات، المرتجعات، وطباعة التقارير" : "Sales history, returns, and reports"}
                                </p>
                            </div>
                        ) : (
                            <div className="bg-gray-50/50 dark:bg-white/5 opacity-40 p-6 md:p-8 rounded-[28px] border border-gray-100 dark:border-white/5 flex flex-col items-center text-center select-none pointer-events-none">
                                <div className="w-16 h-16 bg-gray-100 dark:bg-white/5 text-gray-400 rounded-2xl flex items-center justify-center mb-4">
                                    <History size={28} />
                                </div>
                                <h3 className="text-sm font-black text-gray-400 dark:text-gray-500 mb-1.5">
                                    {isRTL ? "سجل الإيصالات (مغلق)" : "View Receipts (Locked)"}
                                </h3>
                                <p className="text-[10px] text-gray-400 font-bold">
                                    {isRTL ? "ليس لديك صلاحية لعرض سجل المبيعات" : "You do not have permission to view history"}
                                </p>
                            </div>
                        )}

                        {/* Card 3: This Month's Sales */}
                        <div className="bg-white dark:bg-[#1c1c1e] p-6 md:p-8 rounded-[28px] border border-gray-100 dark:border-white/5 shadow-sm flex flex-col items-center text-center relative overflow-hidden select-none">
                            <div className="w-16 h-16 bg-green-50 dark:bg-green-500/10 text-green-500 rounded-2xl flex items-center justify-center mb-4">
                                <BarChart3 size={28} />
                            </div>
                            <h3 className="text-sm font-black text-gray-800 dark:text-white mb-1">
                                {isRTL ? "مبيعات اليوم" : "Today's Sales"}
                            </h3>
                            <div className="text-lg font-black text-green-600 dark:text-green-400 mt-1">
                                {todaySalesSum.toLocaleString()} <span className="text-[10px] font-bold text-gray-400">{currency}</span>
                            </div>
                            <span className="text-[10px] text-gray-400 font-bold mt-1">
                                {todaySalesCount} {isRTL ? "فاتورة" : "invoices"}
                            </span>
                        </div>
                    </div>

                    {/* Recent Transactions Table */}
                    <div className="relative -top-8 bg-white dark:bg-[#1c1c1e] rounded-[28px] border border-gray-100 dark:border-white/5 shadow-sm overflow-hidden flex flex-col flex-1 min-h-[300px]">
                        <div className="p-4 border-b border-gray-100 dark:border-white/5 bg-gray-50/50 dark:bg-white/5">
                            <h3 className="font-black text-xs text-gray-800 dark:text-white">
                                {isRTL ? "آخر العمليات" : "Recent Activity"}
                            </h3>
                        </div>
                        <div className="flex-1 overflow-y-auto">
                            <table className="w-full text-start text-xs font-bold text-gray-800 dark:text-gray-200">
                                <thead className="bg-gray-50 dark:bg-white/5 text-gray-400 font-black uppercase text-[10px] border-b border-gray-100 dark:border-white/5 sticky top-0">
                                    <tr>
                                        <th className="p-3 text-start">{isRTL ? "رقم الإيصال" : "Receipt ID"}</th>
                                        <th className="p-3 text-start">{isRTL ? "الوقت" : "Time"}</th>
                                        <th className="p-3 text-start">{isRTL ? "إجمالي الطلب" : "Total Order"}</th>
                                        <th className="p-3 text-start">{isRTL ? "الحالة" : "Status"}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {receipts.slice(0, 5).map(receipt => (
                                        <tr key={receipt.id} className="border-b border-gray-50 dark:border-white/5 hover:bg-gray-50/30 dark:hover:bg-white/5 transition-colors">
                                            <td className="p-3 font-sans font-black">{displayOrderId(receipt.orderId)}</td>
                                            <td className="p-3 text-gray-500">
                                                {receipt.formattedTime || receipt.formattedDate}
                                            </td>
                                            <td className="p-3 font-black text-gray-900 dark:text-white">
                                                {formatReceiptAmount(receipt.total)} {getInvoiceCurrencyLabel(receipt)}
                                            </td>
                                            <td className="p-3">
                                                {receipt.status === 'cancelled' ? (
                                                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-red-100 dark:bg-red-500/15 text-red-600 dark:text-red-400">
                                                        <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>
                                                        <span>{isRTL ? "مسترجع" : "Refunded"}</span>
                                                    </span>
                                                ) : (
                                                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-green-100 dark:bg-green-500/15 text-green-600 dark:text-green-400">
                                                        <span className="w-1.5 h-1.5 rounded-full bg-green-500"></span>
                                                        <span>{isRTL ? "مكتمل" : "Completed"}</span>
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                    {visibleReceipts.length === 0 && (
                                        <tr>
                                            <td colSpan="4" className="p-10 text-center text-gray-400 font-bold italic">
                                                {isRTL ? "لا توجد عمليات مبيعات اليوم بعد" : "No POS activity found"}
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            ) : posSubView === 'sell' ? (
                // --- TAB 1: SELL SCREEN ---
                <div className="flex-1 flex flex-col gap-1 overflow-visible lg:overflow-hidden">
                    {/* Header with Back Button */}
                    <div className="bg-white dark:bg-[#1c1c1e] p-2.5 rounded-2xl border border-gray-100 dark:border-white/5 shadow-sm flex items-center justify-between gap-4">
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => setPosSubView('dashboard')}
                                className="p-1.5 bg-gray-50 dark:bg-white/5 hover:bg-gray-100 dark:hover:bg-white/10 rounded-xl transition-all text-gray-500 dark:text-white flex items-center justify-center"
                                title={isRTL ? "العودة للوحة تحكم نقطة البيع" : "Back to POS Dashboard"}
                            >
                                {isRTL ? <ArrowRight size={16} /> : <ArrowLeft size={16} />}
                            </button>
                            <div>
                                <h2 className="text-sm font-black text-gray-800 dark:text-white leading-tight">
                                    {isRTL ? "نقطة البيع المباشر" : "POS Sell Screen"}
                                </h2>
                                <span className="text-[9px] text-gray-400 font-bold leading-none">
                                    {isRTL ? `المشغل: ${isAdminManager ? 'المدير العام' : 'كاشير المحل'}` : `Operator: ${isAdminManager ? 'Admin' : 'Cashier'}`}
                                </span>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            <div className="flex flex-col overflow-hidden rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-white/5 text-[8px] font-black leading-none" title={isRTL ? "العملة وسعر الصرف" : "Currency and exchange rate"}>
                                <button type="button" onClick={() => setPosCurrencyCode('YER')} className={`px-2 py-1 transition-colors ${posCurrencyCode === 'YER' ? 'bg-emerald-500 text-white' : 'text-gray-500 dark:text-gray-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10'}`}>{isRTL ? 'ريال يمني' : 'YER'}</button>
                                <button type="button" onClick={() => setPosCurrencyCode('SAR')} className={`px-2 py-1 transition-colors border-t border-gray-200 dark:border-white/10 ${posCurrencyCode === 'SAR' ? 'bg-emerald-500 text-white' : 'text-gray-500 dark:text-gray-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10'}`}>{isRTL ? 'ريال سعودي' : 'SAR'}</button>
                            </div>
                            {(isAdminManager || workerPermissions.allowViewHistory) && (
                                <button
                                    onClick={() => setPosSubView('receipts')}
                                    className="px-3 py-1.5 bg-purple-50 dark:bg-purple-500/10 hover:bg-purple-100 dark:hover:bg-purple-500/20 text-purple-600 dark:text-purple-400 font-black text-[10px] rounded-lg transition-all flex items-center gap-1.5"
                                >
                                    <History size={12} />
                                    <span>{isRTL ? "سجل الإيصالات" : "Receipts Log"}</span>
                                </button>
                            )}
                            <button
                                onClick={handleLogout}
                                className="p-2 bg-red-50 dark:bg-red-500/10 text-red-600 rounded-xl hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors flex items-center justify-center"
                                title={isRTL ? "تسجيل الخروج" : "Logout"}
                            >
                                <LogOut size={16} />
                            </button>
                        </div>
                    </div>

                    <div className="flex-1 flex flex-col lg:flex-row gap-3 overflow-visible lg:overflow-hidden">
                    
                    {/* Left Panel: Catalog Grid */}
                    <div className="flex-1 bg-white dark:bg-[#1c1c1e] rounded-2xl border border-gray-100 dark:border-white/5 shadow-sm flex flex-col overflow-hidden h-auto min-h-[46vh] lg:h-[calc(100vh-10rem)]">
                        {/* Search and Filters */}
                        <div className="p-2.5 border-b border-gray-100 dark:border-white/5 flex flex-col sm:flex-row gap-2">
                            <div className="relative flex-1">
                                <Search className="absolute top-3.5 right-3 text-gray-400" size={18} />
                                <input
                                    type="text"
                                    value={searchTerm}
                                    onChange={(e) => setSearchTerm(e.target.value)}
                                    placeholder={isRTL ? "بحث عن منتج بالاسم أو الكود..." : "Search by name or code..."}
                                    className="w-full bg-gray-50 dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-xl py-2 pr-10 pl-4 outline-none focus:border-blue-500 font-bold text-sm text-gray-900 dark:text-white text-right"
                                />
                            </div>
                            
                            {/* Store Offers Toggle Switch */}
                            <div className="flex items-center gap-3 bg-gray-50 dark:bg-white/5 px-3 py-1.5 rounded-xl border border-gray-200 dark:border-white/5 self-center shrink-0">
                                <span className="text-[10px] font-black text-gray-500 dark:text-gray-300">
                                    {isRTL ? "عروض المتجر:" : "Store Offers:"}
                                </span>
                                <label className="relative inline-flex items-center cursor-pointer">
                                    <input 
                                        type="checkbox" 
                                        checked={applyStoreOffers} 
                                        onChange={(e) => setApplyStoreOffers(e.target.checked)} 
                                        className="sr-only peer" 
                                    />
                                    <div className="w-11 h-6 bg-red-500 rounded-full peer peer-focus:ring-2 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-green-500"></div>
                                </label>
                                <span className={`text-[10px] font-bold flex items-center gap-1 ${applyStoreOffers ? 'text-green-600' : 'text-red-500'}`}>
                                    <span className={`w-1.5 h-1.5 rounded-full ${applyStoreOffers ? 'bg-green-500' : 'bg-red-500'}`}></span>
                                    <span>{applyStoreOffers ? (isRTL ? "تفعيل" : "Active") : (isRTL ? "مغلق" : "Closed")}</span>
                                </span>
                            </div>

                            {/* Categories Dropdown - أيقونة + كلمة واضحة */}
                            <div className="relative shrink-0">
                                <button
                                    onClick={() => setShowCategories(!showCategories)}
                                    className={`flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-xs font-black transition-all ${showCategories 
                                        ? 'bg-blue-50 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400 border border-blue-200 dark:border-blue-800' 
                                        : 'bg-gray-50 dark:bg-white/5 text-gray-500 dark:text-gray-400 border border-gray-200 dark:border-white/10 hover:bg-gray-100 dark:hover:bg-white/10'}`}
                                >
                                    <Layers size={14} />
                                    <span>{isRTL ? 'الأقسام' : 'Categories'}</span>
                                </button>
                                {showCategories && (
                                    <>
                                        <div className="absolute top-full left-0 mt-1.5 bg-white dark:bg-[#1c1c1e] rounded-xl border border-gray-200 dark:border-white/10 shadow-xl z-50 p-2 min-w-[140px] max-h-[250px] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                                            <div className="flex flex-col gap-0.5">
                                                {categories.map(cat => (
                                                    <button
                                                        key={cat}
                                                        onClick={() => {
                                                            setSelectedCategory(cat);
                                                            setShowCategories(false);
                                                        }}
                                                        className={`w-full text-right px-3 py-1.5 rounded-lg text-xs font-black transition-colors ${selectedCategory === cat 
                                                            ? 'bg-blue-50 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400' 
                                                            : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/5'}`}
                                                    >
                                                        {cat === 'all' ? (isRTL ? 'الكل' : 'All') : cat}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                        <div className="fixed inset-0 z-40" onClick={() => setShowCategories(false)} />
                                    </>
                                )}
                            </div>
                        </div>

                        {/* Catalog Items Grid */}
                        <div className="flex-1 overflow-y-auto p-2.5 scrollbar-hide">
                            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2">
                                {filteredProducts.map(product => {
                                    const hasDiscount = applyStoreOffers && product.priceAfterDiscount && Number(product.priceAfterDiscount) < Number(product.price);
                                    const finalPrice = hasDiscount ? Number(product.priceAfterDiscount) : Number(product.price);

                                    return (
                                        <div
                                            key={product.id}
                                            onClick={() => {
                                                const sizeVals = product.variants?.find(v => v.type === 'size')?.values || [];
                                                if (sizeVals.length > 0) {
                                                    // Open size selector modal
                                                    const initialQtys = {};
                                                    sizeVals.forEach(s => { initialQtys[s] = 0; });
                                                    setSizeModalProduct(product);
                                                    setSizeModalQtys(initialQtys);
                                                    setShowSizeModal(true);
                                                } else {
                                                    handleAddToCart(product);
                                                }
                                            }}
                                            className={`group cursor-pointer border border-gray-100 dark:border-white/5 rounded-2xl p-2 hover:border-blue-500 hover:shadow-md transition-all flex flex-col justify-between ${Number(product.stock || 0) <= 0 ? 'opacity-50 bg-gray-100 dark:bg-gray-800' : 'bg-gray-50/50 dark:bg-white/5'}`}
                                        >
                                            <div className="aspect-square rounded-xl overflow-hidden mb-2 bg-white dark:bg-[#0d0d0e] flex items-center justify-center relative">
                                                {product.mainImage ? (
                                                    <img 
                                                        src={product.mainImage} 
                                                        alt={product.name} 
                                                        className="w-full h-full object-cover scale-100 group-hover:scale-100 transition-transform duration-300"
                                                    />
                                                ) : (
                                                    <ShoppingCart size={32} className="text-gray-300" />
                                                )}
                                                {hasDiscount && (
                                                    <span className="absolute top-2 right-1 bg-red-500 text-white text-[9px] font-black px-2 py-0.5 rounded-md shadow-sm">
                                                        {isRTL ? `خصم ${product.discount}%` : `Discount ${product.discount}%`}
                                                    </span>
                                                )}
                                                {Number(product.stock || 0) <= 0 && (
                                                    <div className="absolute inset-0 bg-red-500/20 rounded-xl flex items-center justify-center z-10">
                                                        <span className="text-white font-black text-sm bg-red-500/70 px-4 py-1.5 rounded-full shadow-lg border-2 border-red-300/60">
                                                            {isRTL ? 'نفذ المخزون' : 'Out of Stock'}
                                                        </span>
                                                    </div>
                                                )}
                                            </div>
                                            <h3 className="font-bold text-xs leading-relaxed text-gray-800 dark:text-white truncate" title={product.name}>
                                                {product.name}
                                            </h3>
                                            <div className="flex justify-between items-center mt-2.5 pt-1 border-t border-gray-100 dark:border-white/5">
                                                <span className="text-[10px] text-gray-400 font-sans italic" style={currencyFontStyle}>
                                                    {product.code || '---'}
                                                </span>
                                                <div className="flex flex-col items-end">
                                                    <span className="text-[13px] font-black text-blue-600 dark:text-blue-400">
                                                        {formatPosPrice(finalPrice)} <span style={currencyFontStyle}>{currency}</span>
                                                    </span>
                                                    {hasDiscount && (
                                                        <span dir="rtl" className="translate-x-3 inline-flex items-center gap-1 whitespace-nowrap text-[10px] font-black text-gray-400 line-through decoration-2" style={{ direction: 'rtl' }}>
                                                            <span dir="ltr">{formatPosPrice(product.price)}</span>
                                                            <span dir="rtl" style={currencyFontStyle}>{currency}</span>
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}

                                {filteredProducts.length === 0 && (
                                    <div className="col-span-full flex flex-col items-center justify-center text-gray-400 py-20">
                                        <ShoppingCart size={48} className="opacity-20 mb-3" />
                                        <p className="font-bold text-sm">{isRTL ? "لا توجد منتجات تطابق البحث" : "No products match"}</p>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Right Panel: Cart Workspace */}
                    <div className="w-full lg:w-[420px] bg-white dark:bg-[#1c1c1e] rounded-2xl border border-gray-100 dark:border-white/5 shadow-sm flex flex-col h-auto min-h-[34vh] lg:h-[calc(100vh-10rem)] overflow-hidden">
                        {/* Cart Header */}
                        <div className="p-4 border-b border-gray-100 dark:border-white/5 bg-gray-50/50 dark:bg-white/5 flex justify-between items-center">
                            <div className="flex items-center gap-2">
                                <User size={16} className="text-gray-400" />
                                <span className="text-xs font-black text-gray-700 dark:text-white">
                                    {editingOrderId ? (isRTL ? `تعديل طلب ${lastCreatedOrderId || ''}` : `Editing Order ${lastCreatedOrderId || ''}`) : (isRTL ? "فاتورة بيع مباشر" : "Walk-in Invoice")}
                                </span>
                            </div>
                            <span className="bg-blue-100 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400 text-[10px] font-black px-3 py-1 rounded-full">
                                {cartItems.length} {isRTL ? "منتجات" : "Items"}
                            </span>
                        </div>

                        {/* Cart Items List */}
                        <div className="flex-1 overflow-y-auto p-4 space-y-3 scrollbar-hide">
                            {cartItems.length === 0 ? (
                                <div className="h-full flex flex-col items-center justify-center text-gray-400">
                                    <ShoppingCart size={40} className="opacity-10 mb-2" />
                                    <p className="font-bold text-xs">{isRTL ? "السلة فارغة" : "Cart is empty"}</p>
                                </div>
                            ) : (
                                cartItems.map((item, index) => (
                                    <div key={`${item.id}-${item.selectedSize}-${item.selectedColor}-${index}`} className="p-3 bg-gray-50/50 dark:bg-white/5 rounded-2xl border border-gray-100 dark:border-white/5 flex flex-col gap-2 relative overflow-hidden group">
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="flex items-center gap-2 flex-1 min-w-0">
                                                <div className="w-14 h-14 rounded-xl overflow-hidden shrink-0 bg-white">
                                                    <img src={item.image} alt={item.title} className="w-full h-full object-contain p-0.5" />
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <h4 className="text-xs font-black text-gray-800 dark:text-white truncate" title={item.title}>
                                                        {item.title}
                                                    </h4>
                                                    <div className="text-[11px] text-gray-700 dark:text-gray-200 mt-0.5 font-black">
                                                        {formatDisplayedPrice(item.price)} <span style={currencyFontStyle}>{currency}</span>
                                                    </div>
                                                </div>
                                            </div>
                                            
                                            <button 
                                                onClick={() => handleRemoveFromCart(index)}
                                                className="p-1.5 rounded-lg bg-red-500/10 text-red-600 hover:bg-red-500/20 dark:bg-red-500/15 dark:text-red-400 dark:hover:bg-red-500/25 transition-colors"
                                            >
                                                <Trash2 size={15} />
                                            </button>
                                        </div>

                                        {/* Variant Selectors inside Cart */}
                                        <div className="flex flex-wrap gap-2 items-center justify-between pt-2 border-t border-gray-100 dark:border-white/5">
                                            <div className="flex gap-1.5">
                                                {/* Size Selector */}
                                                {item.sizeOptions?.length > 0 && (
                                                    <select
                                                        value={item.selectedSize}
                                                        onChange={(e) => handleUpdateCartItem(index, 'selectedSize', e.target.value)}
                                                        className="bg-white dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-lg px-2 py-0.5 text-[10px] font-bold outline-none text-gray-700 dark:text-gray-200"
                                                    >
                                                        {item.sizeOptions.map(sz => (
                                                            <option key={sz} value={sz}>{sz}</option>
                                                        ))}
                                                    </select>
                                                )}
                                                
                                                {/* Color Selector */}
                                                {item.colorOptions?.length > 0 && (
                                                    <select
                                                        value={item.selectedColor}
                                                        onChange={(e) => handleUpdateCartItem(index, 'selectedColor', e.target.value)}
                                                        className="bg-white dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-lg px-2 py-0.5 text-[10px] font-bold outline-none text-gray-700 dark:text-gray-200"
                                                    >
                                                        {item.colorOptions.map(cl => (
                                                            <option key={cl} value={cl}>{cl}</option>
                                                        ))}
                                                    </select>
                                                )}
                                            </div>

                                            {/* Quantity controls */}
                                            <div className="flex items-center gap-2">
                                                <button 
                                                    onClick={() => handleUpdateCartItem(index, 'quantity', item.quantity + 1)}
                                                    className="p-1 bg-blue-500/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400 border border-blue-200/70 dark:border-blue-400/20 rounded-md hover:bg-blue-500/20 transition-colors"
                                                >
                                                    <Plus size={12} />
                                                </button>
                                                <span className="text-xs font-black w-5 text-center text-gray-800 dark:text-white font-sans">
                                                    {item.quantity}
                                                </span>
                                                <button 
                                                    onClick={() => handleUpdateCartItem(index, 'quantity', Math.max(1, item.quantity - 1))}
                                                    className="p-1 bg-red-500/10 text-red-600 dark:bg-red-500/15 dark:text-red-400 border border-red-200/70 dark:border-red-400/20 rounded-md hover:bg-red-500/20 transition-colors"
                                                >
                                                    <Minus size={12} />
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>

                        {/* Customer Form and Totals Panel */}
                        <div className="p-4 border-t border-gray-100 dark:border-white/5 bg-gray-50/50 dark:bg-white/5 space-y-4">
                            {/* Optional in-store customer name only; POS does not collect phone numbers */}
                            <div className="grid grid-cols-1 gap-2">
                                <input
                                    type="text"
                                    value={checkoutName}
                                    onChange={(e) => setCheckoutName(e.target.value)}
                                    placeholder={isRTL ? "اسم العميل (اختياري)" : "Customer name (optional)"}
                                    className="bg-white dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-xl px-3 py-2 text-xs outline-none focus:border-blue-500 font-bold text-right"
                                />
                            </div>

                            {/* Totals and Discounts */}
                            <div className="space-y-2 text-xs font-bold text-gray-600 dark:text-gray-400">
                                <div className="flex justify-between">
                                    <span>{isRTL ? "المجموع الفرعي" : "Subtotal"}</span>
                                    <span className="text-gray-800 dark:text-white font-sans">{formatDisplayedPrice(calculateSubtotal())} <span className="inline-block leading-normal align-middle" style={currencyFontStyle}>{currency}</span></span>
                                </div>
                                <div className="flex justify-between items-center text-red-600 dark:text-red-300">
                                    <span className="font-black">{isRTL ? "خصم إضافي للفاتورة" : "Additional Invoice Discount"}</span>
                                    <div className="flex items-center gap-1 text-red-600 dark:text-red-300">
                                        <input
                                            type="text"
                                            lang="en"
                                            dir="ltr"
                                            inputMode="numeric"
                                            value={String(customDiscount)}
                                            disabled={!(isAdminManager || workerPermissions.allowDiscount)}
                                            onChange={(e) => { const latin = e.target.value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[^0-9]/g, ''); setCustomDiscount(latin === '' ? 0 : Number(latin)); }}
                                            className="w-24 bg-transparent border border-red-300 dark:border-red-400/30 rounded-lg px-2 py-1 text-center text-sm outline-none text-red-600 dark:text-red-300 font-['Arial'] font-black disabled:opacity-50 disabled:cursor-not-allowed" style={{ fontFamily: 'Arial, sans-serif', fontVariantNumeric: 'lining-nums' }}
                                        />
                                        <span className="font-black">{currency}</span>
                                    </div>
                                </div>
                                <div className="flex justify-between text-base font-black text-gray-900 dark:text-white pt-2.5 border-t border-gray-200 dark:border-white/5">
                                    <span>{isRTL ? "الإجمالي النهائي" : "Final Total"}</span>
                                    <span className="text-blue-600 dark:text-blue-400 font-sans">{formatDisplayedPrice(calculateTotal())} {currency}</span>
                                </div>
                            </div>

                            {/* Payment Methods */}
                            <div className="grid grid-cols-3 gap-2">
                                <button
                                    onClick={() => (isAdminManager || workerPermissions.allowChangePayment) && setPaymentMethod('cash')}
                                    disabled={!(isAdminManager || workerPermissions.allowChangePayment)}
                                    className={`py-2 rounded-xl border flex flex-col items-center justify-center gap-1 transition-all ${
                                        paymentMethod === 'cash' 
                                            ? 'payment-method-selected border-green-500/60 bg-green-500/15 dark:bg-green-400/10 text-green-700 dark:text-green-300 font-black'
                                            : 'border-gray-200 dark:border-white/5 text-gray-400'
                                    } ${!(isAdminManager || workerPermissions.allowChangePayment) ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-100 dark:hover:bg-white/5'}`}
                                >
                                    <DollarSign size={16} />
                                    <span className="text-[10px]">{isRTL ? "نقدي / كاش" : "Cash"}</span>
                                </button>
                                <button
                                    onClick={() => (isAdminManager || workerPermissions.allowChangePayment) && setPaymentMethod('card')}
                                    disabled={!(isAdminManager || workerPermissions.allowChangePayment)}
                                    className={`py-2 rounded-xl border flex flex-col items-center justify-center gap-1 transition-all ${
                                        paymentMethod === 'card' 
                                            ? 'payment-method-selected border-purple-500/60 bg-purple-500/15 dark:bg-purple-400/10 text-purple-700 dark:text-purple-300 font-black'
                                            : 'border-gray-200 dark:border-white/5 text-gray-400'
                                    } ${!(isAdminManager || workerPermissions.allowChangePayment) ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-100 dark:hover:bg-white/5'}`}
                                >
                                    <CreditCard size={16} />
                                    <span className="text-[10px]">{isRTL ? "محفظة جيب" : "Jib Wallet"}</span>
                                </button>
                                <button
                                    onClick={() => (isAdminManager || workerPermissions.allowChangePayment) && setPaymentMethod('transfer')}
                                    disabled={!(isAdminManager || workerPermissions.allowChangePayment)}
                                    className={`py-2 rounded-xl border flex flex-col items-center justify-center gap-1 transition-all ${
                                        paymentMethod === 'transfer' 
                                            ? 'payment-method-selected border-cyan-500/60 bg-cyan-500/15 dark:bg-cyan-400/10 text-cyan-700 dark:text-cyan-300 font-black'
                                            : 'border-gray-200 dark:border-white/5 text-gray-400'
                                    } ${!(isAdminManager || workerPermissions.allowChangePayment) ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-100 dark:hover:bg-white/5'}`}
                                >
                                    <ArrowLeftRight size={16} />
                                    <span className="text-[10px]">{isRTL ? "تحويل بنكي" : "Bank Transfer"}</span>
                                </button>
                            </div>

                            {/* Action Buttons */}
                            <div className="flex gap-2">
                                {editingOrderId && (
                                    <button
                                        onClick={() => {
                                            setCartItems([]);
                                            setCustomDiscount(0);
                                            setCheckoutName('');
                                            setEditingOrderId(null);
                                            setPaymentMethod('cash');
                                        }}
                                        className="py-3 px-4 bg-gray-200 dark:bg-white/5 text-gray-500 dark:text-gray-400 rounded-xl font-black text-xs hover:bg-gray-300 dark:hover:bg-white/10 transition-colors"
                                    >
                                        {isRTL ? "إلغاء التعديل" : "Cancel Edit"}
                                    </button>
                                )}
                                <button
                                    onClick={handlePOSCheckout}
                                    className="flex-1 py-3 bg-blue-600 text-white rounded-xl font-black text-xs hover:bg-blue-700 transition-colors flex items-center justify-center gap-2 shadow-lg shadow-blue-600/20"
                                >
                                    <Calculator size={16} />
                                    {editingOrderId ? (isRTL ? "تحديث وحفظ الفاتورة" : "Update and Save") : (isRTL ? "تأكيد البيع والدفع" : "Complete & Pay")}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            ) : (
                // --- TAB 2: RECEIPTS LOG ---
                <div className="flex-1 flex flex-col gap-2 overflow-visible lg:overflow-hidden">
                    {/* Header with Back Button */}
                    <div className="bg-white dark:bg-[#1c1c1e] py-2 px-4 rounded-2xl border border-gray-100 dark:border-white/5 shadow-sm flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                            <button
                                onClick={() => setPosSubView('dashboard')}
                                className="p-2 bg-gray-50 dark:bg-white/5 hover:bg-gray-100 dark:hover:bg-white/10 rounded-xl transition-all text-gray-500 dark:text-white flex items-center justify-center"
                                title={isRTL ? "العودة للوحة تحكم نقطة البيع" : "Back to POS Dashboard"}
                            >
                                {isRTL ? <ArrowRight size={18} /> : <ArrowLeft size={18} />}
                            </button>
                            <div>
                                <h2 className="text-sm font-black text-gray-800 dark:text-white leading-none">
                                    {isRTL ? "سجل الإيصالات والتقارير" : "POS Receipts Log"}
                                </h2>
                                <span className="text-[9px] text-gray-400 font-bold mt-1 block">
                                    {isRTL ? "إدارة المبيعات والمرتجعات وطباعة التقارير" : "Manage sales, returns and print reports"}
                                </span>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            <div className="flex h-[34px] w-[88px] flex-col overflow-hidden rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-white/5 text-[9px] font-black leading-none" title={isRTL ? 'العملة وسعر الصرف' : 'Currency and exchange rate'}>
                                <button type="button" onClick={() => setReceiptCurrencyCode('YER')} className={`flex-1 px-2 transition-colors ${receiptCurrencyCode === 'YER' ? 'bg-emerald-500 text-white' : 'text-gray-500 dark:text-gray-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10'}`}>{isRTL ? 'ريال يمني' : 'YER'}</button>
                                <button type="button" onClick={() => setReceiptCurrencyCode('SAR')} className={`flex-1 border-t border-gray-200 dark:border-white/10 px-2 transition-colors ${receiptCurrencyCode === 'SAR' ? 'bg-emerald-500 text-white' : 'text-gray-500 dark:text-gray-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10'}`}>{isRTL ? 'ريال سعودي' : 'SAR'}</button>
                            </div>
                            <button
                                onClick={() => setPosSubView('sell')}
                                className="px-3 py-1.5 bg-blue-50 dark:bg-blue-500/10 hover:bg-blue-100 dark:hover:bg-blue-500/20 text-blue-600 dark:text-blue-400 font-black text-[10px] rounded-lg transition-all flex items-center gap-1.5"
                            >
                                <Store size={12} />
                                <span>{isRTL ? "نقطة البيع" : "POS Terminal"}</span>
                            </button>
                            <button
                                onClick={handleLogout}
                                className="p-2 bg-red-50 dark:bg-red-500/10 text-red-600 rounded-xl hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors flex items-center justify-center"
                                title={isRTL ? "تسجيل الخروج" : "Logout"}
                            >
                                <LogOut size={16} />
                            </button>
                        </div>
                    </div>

                    <div className="flex-1 -mx-5 bg-white dark:bg-[#1c1c1e] rounded-3xl border border-gray-100 dark:border-white/5 shadow-sm pt-4 pb-5 px-3 sm:px-5 flex flex-col gap-2 overflow-visible lg:overflow-hidden h-auto lg:h-[calc(100vh-10rem)]">
                    {/* Payment totals use the same visible period/search filter as the invoice table. */}
                    <div className="grid grid-cols-3 gap-2 sm:gap-3 mb-1">
                        {[
                            { id: 'cash', label: isRTL ? 'نقدي / كاش' : 'Cash', cls: 'bg-green-500/15 text-green-700 dark:text-green-300' },
                            { id: 'card', label: isRTL ? 'محفظة جيب' : 'Jib Wallet', cls: 'bg-purple-500/15 text-purple-700 dark:text-purple-300' },
                            { id: 'transfer', label: isRTL ? 'تحويل بنكي' : 'Bank Transfer', cls: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300' }
                        ].map(method => (
                            <div key={method.id} className={`rounded-xl sm:rounded-2xl px-2 py-2 sm:px-4 sm:py-3 text-center font-black ${method.cls}`}>
                                <div className="text-[9px] sm:text-xs">{method.label}</div>
                                <div className="font-sans text-[11px] sm:text-lg mt-1 whitespace-nowrap">{formatReceiptAmount(paymentTotals[method.id])} {receiptCurrency}</div>
                            </div>
                        ))}
                    </div>
                    {/* Receipts Summary Header */}
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 sm:gap-4">
                        <div className="p-3 sm:p-4 bg-gray-50 dark:bg-white/5 rounded-xl sm:rounded-2xl border border-gray-100 dark:border-white/5 flex items-center justify-between">
                            <div className="min-w-0">
                                <span className="relative -top-3 text-[10px] text-gray-400 font-bold block uppercase">{isRTL ? "إجمالي مبيعات الشهر هذا" : "This Month's Total Sales"}</span>
                                <div className="relative top-0.5 mt-1 space-y-0.5 text-[11px] sm:text-sm font-black leading-tight whitespace-nowrap">
                                    <div className="text-gray-800 dark:text-white">{formatReceiptAmount(monthlySalesByCurrency.YER)} {isRTL ? 'ريال يمني' : 'YER'}</div>
                                    <div className="text-gray-800 dark:text-white">{formatReceiptAmount(monthlySalesByCurrency.SAR)} {isRTL ? 'ريال سعودي' : 'SAR'}</div>
                                </div>
                            </div>
                            <div className="relative top-1 w-10 h-10 rounded-full bg-green-50 dark:bg-green-500/10 text-green-500 flex items-center justify-center">
                                <DollarSign size={20} />
                            </div>
                        </div>
                        
                        <div className="p-3 sm:p-4 bg-gray-50 dark:bg-white/5 rounded-xl sm:rounded-2xl border border-gray-100 dark:border-white/5 flex items-center justify-between">
                            <div>
                                <span className="text-[10px] text-gray-400 font-bold block uppercase">{isRTL ? "عدد إيصالات الشهر" : "Month's Receipts Count"}</span>
                                <h3 className="text-lg sm:text-xl font-black text-gray-800 dark:text-white mt-1 font-sans">{monthlySalesCount}</h3>
                            </div>
                            <div className="w-10 h-10 rounded-full bg-blue-50 dark:bg-blue-500/10 text-blue-500 flex items-center justify-center">
                                <Printer size={20} />
                            </div>
                        </div>

                        {/* Date Range Report Tools — Admin Only */}
                        {isAdminManager && (
                        <div className="col-span-2 md:col-span-2 p-3 sm:p-4 bg-blue-50/30 dark:bg-blue-500/5 rounded-xl sm:rounded-2xl border border-blue-500/10 flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-3">
                                <div className="flex flex-col">
                                    <label className="text-center text-[9px] text-gray-400 font-black mb-1">{isRTL ? "تحديد الفترة" : "Period"}</label>
                                    <div className="relative">
                                        <Calendar className={`absolute top-2.5 ${isRTL ? 'right-2' : 'left-2'} text-gray-400`} size={12} />
                                        <select
                                            value={reportPeriod}
                                            onChange={(e) => handleReportPeriodChange(e.target.value)}
                                            className={`w-[140px] text-center bg-white dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-lg ${isRTL ? 'pr-6 pl-2' : 'pl-6 pr-2'} py-1 text-xs outline-none font-bold text-gray-800 dark:text-white`}
                                        >
                                            <option value="custom">{isRTL ? "فترة مخصصة" : "Custom Period"}</option>
                                            <option value="this_week">{isRTL ? "هذا الأسبوع" : "This Week"}</option>
                                            <option value="this_month">{isRTL ? "هذا الشهر" : "This Month"}</option>
                                            <option value="this_year">{isRTL ? "هذه السنة" : "This Year"}</option>
                                            <option value="month_1">{isRTL ? "شهر 1 (يناير)" : "Month 1 (Jan)"}</option>
                                            <option value="month_2">{isRTL ? "شهر 2 (فبراير)" : "Month 2 (Feb)"}</option>
                                            <option value="month_3">{isRTL ? "شهر 3 (مارس)" : "Month 3 (Mar)"}</option>
                                            <option value="month_4">{isRTL ? "شهر 4 (أبريل)" : "Month 4 (Apr)"}</option>
                                            <option value="month_5">{isRTL ? "شهر 5 (مايو)" : "Month 5 (May)"}</option>
                                            <option value="month_6">{isRTL ? "شهر 6 (يونيو)" : "Month 6 (Jun)"}</option>
                                            <option value="month_7">{isRTL ? "شهر 7 (يوليو)" : "Month 7 (Jul)"}</option>
                                            <option value="month_8">{isRTL ? "شهر 8 (أغسطس)" : "Month 8 (Aug)"}</option>
                                            <option value="month_9">{isRTL ? "شهر 9 (سبتمبر)" : "Month 9 (Sep)"}</option>
                                            <option value="month_10">{isRTL ? "شهر 10 (أكتوبر)" : "Month 10 (Oct)"}</option>
                                            <option value="month_11">{isRTL ? "شهر 11 (نوفمبر)" : "Month 11 (Nov)"}</option>
                                            <option value="month_12">{isRTL ? "شهر 12 (ديسمبر)" : "Month 12 (Dec)"}</option>
                                        </select>
                                    </div>
                                </div>
                                <div className="relative left-7 mr-7 flex gap-2">
                                    <div className="flex flex-col">
                                        <label className="text-center text-[9px] text-gray-400 font-black mb-1">{isRTL ? "من تاريخ" : "From"}</label>
                                        <input
                                            type="text"
                                            lang="en-US"
                                            dir="ltr"
                                            inputMode="numeric"
                                            placeholder="YYYY-MM-DD"
                                            value={reportStartDate}
                                            onChange={(e) => {
                                                setReportPeriod('custom');
                                                setReportStartDate(e.target.value);
                                            }}
                                            className="w-[130px] text-center bg-white dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-lg px-2 py-1 text-xs outline-none font-bold text-gray-800 dark:text-white"
                                        />
                                    </div>
                                    <div className="flex flex-col">
                                        <label className="text-center text-[9px] text-gray-400 font-black mb-1">{isRTL ? "إلى تاريخ" : "To"}</label>
                                        <input
                                            type="text"
                                            lang="en-US"
                                            dir="ltr"
                                            inputMode="numeric"
                                            placeholder="YYYY-MM-DD"
                                            value={reportEndDate}
                                            onChange={(e) => {
                                                setReportPeriod('custom');
                                                setReportEndDate(e.target.value);
                                            }}
                                            className="w-[130px] text-center bg-white dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-lg px-2 py-1 text-xs outline-none font-bold text-gray-800 dark:text-white"
                                        />
                                    </div>
                                </div>
                            </div>
                            
                            <button
                                onClick={handleGenerateReport}
                                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-black text-xs rounded-xl shadow-md shadow-blue-500/10 self-end flex items-center gap-1.5"
                            >
                                <BarChart3 size={14} />
                                <span>{isRTL ? "عرض تقرير المبيعات" : "View Sales Report"}</span>
                            </button>
                        </div>
                        )}
                    </div>

                    {/* Search and Table */}
                    <div className="flex flex-1 flex-col min-h-0 overflow-visible lg:overflow-hidden">
                        <div dir="ltr" className="mb-4 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    onClick={handlePrintVisibleReceipts}
                                    className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3 py-2 text-[10px] font-black text-white shadow-md shadow-red-500/20 hover:bg-red-700 transition-colors"
                                >
                                    <Printer size={14} />
                                    <span>{isRTL ? 'طباعة جميع الفواتير' : 'Print All Invoices'}</span>
                                </button>
                                <span className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-100 dark:bg-white/10 px-3 py-2 text-[10px] font-black text-gray-600 dark:text-gray-200 whitespace-nowrap">
                                    {isRTL ? 'عدد الفواتير المعروضة:' : 'Displayed invoices:'} {visibleReceipts.length}
                                </span>
                            </div>
                            <div className="relative flex-1 max-w-md" dir="rtl">
                                <Search className="absolute top-2.5 right-3 text-gray-400" size={16} />
                                <input
                                    type="text"
                                    value={searchReceiptId}
                                    onChange={(e) => setSearchReceiptId(e.target.value)}
                                    placeholder={isRTL ? "ابحث برقم الإيصال أو العميل..." : "Search by receipt ID or customer name..."}
                                    className="w-full bg-gray-50 dark:bg-[#0d0d0e] border border-gray-200 dark:border-white/5 rounded-xl py-2 pr-9 pl-4 outline-none focus:border-blue-500 font-bold text-xs text-gray-900 dark:text-white text-right"
                                />
                            </div>
                        </div>

                        {/* Receipts Table */}
                        <div className="min-h-[280px] flex-1 overflow-auto border border-gray-100 dark:border-white/5 rounded-2xl">
                            <table className="w-full min-w-[1180px] max-xl:table-auto xl:min-w-[960px] xl:table-fixed text-start text-xs font-bold text-gray-800 dark:text-gray-200">
                                <thead className="bg-gray-50 dark:bg-white/5 text-gray-500 font-black uppercase text-[10px] sticky top-0 z-10">
                                    <tr>
                                        <th className="p-3 w-8 text-center">#</th>
                                        <th className="p-3 text-center translate-x-2">{isRTL ? "رقم الفاتورة" : "Invoice ID"}</th>
                                        <th className="p-3 text-start whitespace-nowrap translate-x-2">{isRTL ? "اسم المنتج + المقاس" : "Product + Size"}</th>
                                        <th className="p-3 text-center -translate-x-14">{isRTL ? "الكمية" : "Qty"}</th>
                                        <th className="p-3 text-start -translate-x-9">{isRTL ? "اسم العميل" : "Customer"}</th>
                                        <th className="p-3 text-center">{isRTL ? "طريقة الدفع" : "Payment"}</th>
                                        <th className="p-3 text-start">{isRTL ? "التاريخ والوقت" : "Date & Time"}</th>
                                        <th className="p-3 text-center">{isRTL ? "إجمالي الطلب" : "Total"}</th>
                                        <th className="p-3 text-center">{isRTL ? "الحالة" : "Status"}</th>
                                        <th className="p-3 text-center">{isRTL ? "إجراءات" : "Actions"}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {visibleReceipts.map((receipt, idx) => (
                                            <tr key={receipt.id} className="border-b border-gray-100 dark:border-white/5 hover:bg-gray-50/50 dark:hover:bg-white/5 transition-colors">
                                                <td className="p-3 text-center text-gray-400 w-8">{idx + 1}</td>
                                                <td className="p-3 text-center font-sans font-black translate-x-2">{displayOrderId(receipt.orderId)}</td>
                                                <td className="p-3 align-top whitespace-nowrap translate-x-8">
                                                    <div className="space-y-0.5 whitespace-nowrap">{(receipt.cartItems || []).map((item, itemIdx) => <div key={itemIdx} className="whitespace-nowrap">{item.title}{(item.selectedSize || item.size) ? ` / ${item.selectedSize || item.size}` : ''}</div>)}</div>
                                                </td>
                                                <td className="p-3 text-center font-sans font-black text-red-500 dark:text-red-400 -translate-x-14">{(receipt.cartItems || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0)}</td>
                                                <td className="p-3 -translate-x-9">{receipt.formData?.name || '---'}</td>
                                                <td className="p-3 text-center">
                                                    <span className={`px-2.5 py-1 rounded-md text-[10px] font-black ${
                                                        receipt.paymentMethod === 'card' ? 'bg-purple-100 dark:bg-purple-500/10 text-purple-600' :
                                                        receipt.paymentMethod === 'transfer' ? 'bg-cyan-100 dark:bg-cyan-500/10 text-cyan-600' :
                                                        'bg-green-100 dark:bg-green-500/10 text-green-600'
                                                    }`}>
                                                        {receipt.paymentMethod === 'card' ? (isRTL ? 'محفظة جيب' : 'Jib Wallet') :
                                                         receipt.paymentMethod === 'transfer' ? (isRTL ? 'تحويل بنكي' : 'Bank Transfer') :
                                                         receipt.paymentMethod === 'cash' || !receipt.paymentMethod || receipt.paymentMethod === 'manual' ? (isRTL ? 'نقدي / كاش' : 'Cash') :
                                                         receipt.paymentMethod}
                                                    </span>
                                                </td>
                                                <td className="p-3">
                                                    <div className="flex flex-col">
                                                        <span>{receipt.formattedDate}</span>
                                                        <span className="text-[10px] text-gray-400 font-normal mt-0.5">{receipt.formattedTime}</span>
                                                    </div>
                                                </td>
                                                <td className="p-3 font-sans font-black text-blue-600 dark:text-blue-400">
                                                    {formatReceiptAmount(receipt.total)} {getInvoiceCurrencyLabel(receipt)}
                                                </td>
                                                <td className="p-3 text-center">
                                                    {receipt.status === 'cancelled' ? (
                                                        <span className="mx-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-red-100 dark:bg-red-500/15 text-red-600 dark:text-red-400">
                                                            <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>
                                                            <span>{isRTL ? "مسترجع" : "Refunded"}</span>
                                                        </span>
                                                    ) : (
                                                        <span className="mx-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-green-100 dark:bg-green-500/15 text-green-600 dark:text-green-400">
                                                            <span className="w-1.5 h-1.5 rounded-full bg-green-500"></span>
                                                            <span>{isRTL ? "مكتمل" : "Completed"}</span>
                                                        </span>
                                                    )}
                                                </td>
                                                <td className="p-3">
                                                    <div className="flex items-center justify-center gap-1.5">
                                                        <button
                                                            onClick={() => triggerPrint(receipt)}
                                                            className="p-1.5 text-blue-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-500/10 rounded-lg transition-colors"
                                                            title={isRTL ? "طباعة الفاتورة" : "Print Invoice"}
                                                        >
                                                            <Printer size={15} />
                                                        </button>
                                                        {(isAdminManager || !workerPermissions.allowOnlyPrint) && (
                                                            <>
                                                                {receipt.status !== 'cancelled' && (
                                                                    <button
                                                                        onClick={() => handleRefundReceipt(receipt)}
                                                                        className="p-1.5 text-orange-500 hover:text-orange-600 hover:bg-orange-50 dark:hover:bg-orange-500/10 rounded-lg transition-colors"
                                                                        title={isRTL ? "مرتجع / إرجاع السلع" : "Refund / Return Items"}
                                                                    >
                                                                        <RotateCcw size={15} />
                                                                    </button>
                                                                )}
                                                                <button
                                                                    onClick={() => handleEditReceipt(receipt)}
                                                                    className="p-1.5 text-emerald-500 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 rounded-lg transition-colors"
                                                                    title={isRTL ? "تعديل الفاتورة" : "Edit Invoice"}
                                                                >
                                                                    <Edit size={15} />
                                                                </button>
                                                                <button
                                                                    onClick={() => handleDeleteReceipt(receipt)}
                                                                    className="p-1.5 text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 rounded-lg transition-colors"
                                                                    title={isRTL ? "حذف الفاتورة" : "Delete Invoice"}
                                                                >
                                                                    <Trash2 size={15} />
                                                                </button>
                                                            </>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    
                                    {visibleReceipts.length === 0 && (
                                        <tr>
                                            <td colSpan="10" className="p-10 text-center text-gray-400 font-bold italic">
                                                {isRTL ? "لا توجد فواتير مسجلة بنقطة البيع بعد" : "No POS receipts found"}
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
            )}

            {/* Modal: Success Notification with print */}
            <AnimatePresence>
                {showSuccessModal && lastCreatedOrderData && (
                    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
                            onClick={() => setShowSuccessModal(false)}
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.9, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.9, y: 20 }}
                            className="relative w-full max-w-sm bg-white dark:bg-[#1c1c1e] rounded-[32px] overflow-hidden shadow-2xl border border-white/10 p-6 text-center"
                        >
                            <div className="w-16 h-16 rounded-full bg-green-50 dark:bg-green-500/10 text-green-500 flex items-center justify-center mx-auto mb-4 border border-green-500/20">
                                <CheckCircle size={32} className="animate-bounce" />
                            </div>
                            <h3 className="text-lg font-black text-gray-900 dark:text-white">
                                {isRTL ? "تمت عملية البيع بنجاح!" : "Transaction Complete!"}
                            </h3>
                            <p className="text-xs text-gray-500 font-sans mt-1 mb-6">
                                #{lastCreatedOrderId}
                            </p>

                            <div className="flex gap-2.5">
                                <button
                                    onClick={() => setShowSuccessModal(false)}
                                    className="flex-1 py-3 border border-gray-200 dark:border-white/5 text-gray-600 dark:text-gray-300 rounded-xl font-bold text-xs hover:bg-gray-50 dark:hover:bg-white/5 transition-colors"
                                >
                                    {isRTL ? "فاتورة جديدة" : "New Receipt"}
                                </button>
                                <button
                                    onClick={() => {
                                        setShowSuccessModal(false);
                                        triggerPrint(lastCreatedOrderData);
                                    }}
                                    className="flex-[2] py-3 bg-blue-600 text-white rounded-xl font-black text-xs hover:bg-blue-700 transition-colors flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/20"
                                >
                                    <Printer size={15} />
                                    {isRTL ? "طباعة الفاتورة" : "Print Receipt"}
                                </button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Modal: Custom Sales Report */}
            <AnimatePresence>
                {showReportModal && generatedReport && (
                    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
                            onClick={() => setShowReportModal(false)}
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.9, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.9, y: 20 }}
                            className="relative w-full max-w-2xl bg-white dark:bg-[#1c1c1e] rounded-[32px] overflow-hidden shadow-2xl border border-white/10 p-6 flex flex-col max-h-[85vh]"
                        >
                            <div className="flex justify-between items-center pb-4 border-b border-gray-100 dark:border-white/5">
                                <h3 className="text-base font-black text-gray-900 dark:text-white">
                                    {isRTL ? "تقرير المبيعات التفصيلي" : "Sales Report Overview"}
                                </h3>
                                <button onClick={() => setShowReportModal(false)} className="p-1.5 hover:bg-red-50 dark:hover:bg-red-500/10 rounded-full transition-colors text-red-600">
                                    <X size={18} />
                                </button>
                            </div>

                            {/* Report Content Container (for print target) */}
                            <div id="sales-report-printable" className="flex-1 overflow-y-auto py-6 space-y-6 scrollbar-hide">
                                <div className="header text-center">
                                    <h2 className="title text-gray-900" style={{ margin: 0, fontWeight: '900' }}>
                                        {isRTL ? "ملخص مبيعات نقطة البيع" : "POS Sales Report"}
                                    </h2>
                                    <p className="date text-gray-500 mt-2" style={{ margin: '5px 0' }}>
                                        {isRTL ? `من تاريخ ${generatedReport.startDate} إلى تاريخ ${generatedReport.endDate}` : `From ${generatedReport.startDate} to ${generatedReport.endDate}`}
                                    </p>
                                </div>

                                <div className="stats-grid grid grid-cols-3 gap-4">
                                    <div className="stat-card p-4 border border-gray-100 dark:border-white/5 rounded-xl bg-gray-50 dark:bg-white/5 text-center">
                                        <span className="text-[10px] text-gray-400 font-bold block">{isRTL ? "إجمالي المبيعات" : "Total Sales"}</span>
                                        <div className="mt-1 space-y-1 text-xs font-black text-green-600 dark:text-green-400">
                                            <div dir="rtl"><span dir="ltr">{generatedReport.salesByCurrency.YER.toLocaleString()}</span>&nbsp;{isRTL ? 'ريال يمني' : 'YER'}</div>
                                            <div dir="rtl"><span dir="ltr">{generatedReport.salesByCurrency.SAR.toLocaleString()}</span>&nbsp;{isRTL ? 'ريال سعودي' : 'SAR'}</div>
                                        </div>
                                    </div>
                                    <div className="stat-card p-4 border border-gray-100 dark:border-white/5 rounded-xl bg-gray-50 dark:bg-white/5 text-center">
                                        <span className="text-[10px] text-gray-400 font-bold block">{isRTL ? "صافي الأرباح" : "Net Profit"}</span>
                                        <span dir="rtl" className="stat-val mt-1 inline-flex items-baseline whitespace-nowrap text-[15px] font-black text-blue-600 dark:text-blue-400" style={{ direction: 'rtl', whiteSpace: 'nowrap' }}><span dir="ltr">{generatedReport.netProfit.toLocaleString()}</span><span dir="rtl">&nbsp;{currency}</span></span>
                                    </div>
                                    <div className="stat-card p-4 border border-gray-100 dark:border-white/5 rounded-xl bg-gray-50 dark:bg-white/5 text-center">
                                        <span className="text-[10px] text-gray-400 font-bold block">{isRTL ? "عدد الفواتير" : "Transaction Count"}</span>
                                        <span className="stat-val text-lg font-black text-purple-600 mt-1 block">{generatedReport.receiptsCount}</span>
                                    </div>
                                </div>

                                <div className="-mt-6 p-4 border border-gray-100 dark:border-white/5 rounded-xl bg-gray-50 dark:bg-white/5">
                                    <h4 className="text-xs font-black text-gray-700 dark:text-white mb-3">{isRTL ? "تفصيل طرق الدفع" : "Payment Method Details"}</h4>
                                    <div className="grid grid-cols-3 gap-2 text-xs font-bold text-center text-gray-500">
                                        <div>
                                            <span>{isRTL ? "نقدي (كاش):" : "Cash:"}</span>
                                            <span className="block font-black text-gray-800 dark:text-white font-sans mt-1">{(generatedReport.paymentBreakdown.cash || 0).toLocaleString()} {currency}</span>
                                        </div>
                                        <div>
                                            <span>{isRTL ? "محفظة جيب:" : "Card:"}</span>
                                            <span className="block font-black text-gray-800 dark:text-white font-sans mt-1">{(generatedReport.paymentBreakdown.card || 0).toLocaleString()} {currency}</span>
                                        </div>
                                        <div>
                                            <span>{isRTL ? "تحويل بنكي:" : "Transfer:"}</span>
                                            <span className="block font-black text-gray-800 dark:text-white font-sans mt-1">{(generatedReport.paymentBreakdown.transfer || 0).toLocaleString()} {currency}</span>
                                        </div>
                                    </div>
                                </div>

                                <div className="-mt-5 space-y-2">
                                    <h4 className="text-xs font-black text-gray-700 dark:text-white">{isRTL ? "سجل الإيصالات خلال الفترة" : "Invoices List"}</h4>
                                    <table className="table w-full text-start text-xs border border-gray-100 dark:border-white/5 rounded-xl overflow-hidden">
                                        <thead className="bg-gray-50 dark:bg-white/5 text-gray-500 font-bold text-[10px]">
                                            <tr>
                                                <th className="p-2 text-start w-8">#</th>
                                                <th className="p-2 text-start">{isRTL ? "رقم الفاتورة" : "Invoice ID"}</th>
                                                <th className="p-2 text-start">{isRTL ? "اسم العميل" : "Customer"}</th>
                                                <th className="p-2 text-start">{isRTL ? "طريقة الدفع" : "Payment"}</th>
                                                <th className="p-2 text-start">{isRTL ? "التاريخ والوقت" : "Date & Time"}</th>
                                                <th className="p-2 text-start">{isRTL ? "إجمالي الطلب" : "Total"}</th>
                                                <th className="p-2 text-start">{isRTL ? "الحاله" : "Status"}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {generatedReport.receipts.map((r, idx) => (
                                                <tr key={r.id} className="border-b border-gray-100 dark:border-white/5">
                                                    <td className="p-2 text-gray-400 text-center">{idx + 1}</td>
                                                    <td className="p-2 font-sans">{displayOrderId(r.orderId)}</td>
                                                    <td className="p-2">{r.formData?.name || '---'}</td>
                                                    <td className="p-2">
                                                        {r.paymentMethod === 'card' ? (isRTL ? 'محفظة جيب' : 'Jib Wallet') :
                                                         r.paymentMethod === 'transfer' ? (isRTL ? 'تحويل بنكي' : 'Bank Transfer') :
                                                         r.paymentMethod === 'cash' || !r.paymentMethod || r.paymentMethod === 'manual' ? (isRTL ? 'نقدي / كاش' : 'Cash') :
                                                         r.paymentMethod}
                                                    </td>
                                                    <td className="p-2">{r.formattedDate}</td>
                                                    <td className="p-2 font-sans font-black">{r.total?.toLocaleString()} {currency}</td>
                                                    <td className="p-2">
                                                        {r.status === 'cancelled' ? (
                                                            <span className="inline-flex items-center gap-1 text-[10px] text-red-500 font-black">
                                                                <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>
                                                                <span>{isRTL ? "مسترجع" : "Refunded"}</span>
                                                            </span>
                                                        ) : (
                                                            <span className="inline-flex items-center gap-1 text-[10px] text-green-500 font-black">
                                                                <span className="w-1.5 h-1.5 rounded-full bg-green-500"></span>
                                                                <span>{isRTL ? "مكتمل" : "Completed"}</span>
                                                            </span>
                                                        )}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>

                            <div className="flex gap-2 pt-4 border-t border-gray-100 dark:border-white/5 no-print">
                                <button
                                    onClick={() => setShowReportModal(false)}
                                    className="flex-1 py-3 border border-gray-200 dark:border-white/5 text-gray-600 dark:text-gray-300 rounded-xl font-bold text-xs hover:bg-gray-50 dark:hover:bg-white/5 transition-colors"
                                >
                                    {isRTL ? "إغلاق" : "Close"}
                                </button>
                                <button
                                    onClick={() => handlePrintReport()}
                                    className="flex-[2] py-3 bg-blue-600 text-white rounded-xl font-black text-xs hover:bg-blue-700 transition-colors flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/20"
                                >
                                    <Printer size={15} />
                                    {isRTL ? "طباعة التقرير" : "Print Report"}
                                </button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Modal: Bulk POS receipt preview — separate from the blue sales report */}
            <AnimatePresence>
                {showBulkReceiptPreview && (
                    <div className="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-5">
                        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 bg-slate-900/45 backdrop-blur-sm" onClick={() => setShowBulkReceiptPreview(false)} />
                        <motion.div initial={{ opacity: 0, scale: 0.96, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 12 }} className="relative w-full max-w-4xl max-h-[94vh] overflow-hidden rounded-[26px] border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#15171b] shadow-2xl flex flex-col">
                            <div dir="rtl" className="shrink-0 flex items-center justify-between gap-3 border-b border-gray-200 dark:border-white/10 bg-white dark:bg-[#1c1f24] px-4 py-3">
                                <div className="min-w-0">
                                    <h3 className="text-sm sm:text-base font-black text-gray-900 dark:text-white">{isRTL ? 'طباعة جميع الفواتير والإيصالات' : 'Print All POS Receipts'}</h3>
                                    <p className="mt-0.5 text-[10px] font-bold text-gray-400">{isRTL ? `${bulkReceiptPreviewItems.length} فاتورة ظاهرة في الصفحة الحالية` : `${bulkReceiptPreviewItems.length} invoices visible on this page`}</p>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    <label className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 dark:border-white/10 px-2 py-1 text-[10px] font-black text-gray-700 dark:text-gray-200 cursor-pointer">
                                        <input type="checkbox" checked={bulkReceiptPreviewItems.length > 0 && selectedBulkReceiptIds.length === bulkReceiptPreviewItems.length} onChange={toggleAllBulkReceipts} className="accent-red-600" />
                                        {isRTL ? 'تحديد الكل' : 'Select all'}
                                    </label>
                                    <button onClick={() => setShowBulkReceiptPreview(false)} className="p-2 rounded-xl text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10"><X size={18} /></button>
                                </div>
                            </div>
                            <div className="flex-1 overflow-y-auto p-1 sm:p-2">
                                {bulkReceiptPreviewItems.length === 0 ? (
                                    <div className="py-20 text-center text-sm font-black text-gray-400">{isRTL ? 'لا توجد فواتير مطابقة للطباعة' : 'No matching receipts to print'}</div>
                                ) : (
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-1 sm:gap-2">
                                        {bulkReceiptPreviewItems.map((receipt, index) => {
                                            const items = receipt.cartItems || [];
                                            const subtotal = Number(receipt.subTotal ?? items.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 1), 0));
                                            const paymentLabel = receipt.paymentMethod === 'card' ? (isRTL ? 'محفظة جيب' : 'Jib Wallet') : receipt.paymentMethod === 'transfer' ? (isRTL ? 'تحويل بنكي' : 'Bank Transfer') : (isRTL ? 'نقدي / كاش' : 'Cash');
                                            const receiptDate = receipt.createdAt?.toDate?.() || new Date();
                                            const receiptDateText = receiptDate.toLocaleDateString('en-GB');
                                            const previewPhone = generalSettings?.phoneNumber || '783700707';
                                            return (
                                                <article key={receipt.id} className="mx-auto w-full max-w-[365px] rounded-2xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#202328] p-3 shadow-sm">
                                                    <div className="flex items-center justify-between border-b border-dashed border-gray-300 dark:border-white/10 pb-3">
                                                        <label className="inline-flex items-center gap-1 rounded-md bg-blue-50 dark:bg-blue-500/10 px-2 py-1 text-[9px] font-black text-blue-600 dark:text-blue-300 cursor-pointer"><input type="checkbox" checked={selectedBulkReceiptIds.includes(receipt.id)} onChange={() => toggleBulkReceipt(receipt.id)} className="accent-red-600" />{isRTL ? `فاتورة كاشير رقم ${index + 1}` : `Cashier receipt ${index + 1}`}</label>
                                                        <button onClick={() => triggerPrint(receipt)} className="inline-flex items-center gap-1 rounded-md border border-blue-200 dark:border-blue-500/30 px-2 py-1 text-[9px] font-black text-blue-600 dark:text-blue-300"><Printer size={11} />{isRTL ? 'طباعة هذه الفاتورة' : 'Print invoice'}</button>
                                                    </div>
                                                    <div className="flex items-start justify-between gap-3 border-b border-dashed border-gray-300 dark:border-white/10 py-3">
                                                        <div className="text-right"><h4 className="text-sm font-black text-gray-900 dark:text-white">{generalSettings?.storeName || (isRTL ? 'متجر ميلانو للرياضة' : 'Milano Sports Store')}</h4><p className="mt-1 text-[11px] font-bold text-gray-700 dark:text-gray-200">{generalSettings?.storeAddress || ''}</p><p dir="rtl" className="mt-1 text-[10px] font-black text-gray-700 dark:text-gray-200">ت / {previewPhone}</p></div>
                                                        <img src={generalSettings?.invoiceLogo || '/admin-logo.png'} alt="" className="h-10 w-10 rounded-xl object-cover" onError={(e) => { e.currentTarget.src = '/admin-logo.png'; }} />
                                                    </div>
                                                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 border-b border-dashed border-gray-400 dark:border-white/20 py-3 text-[10px] font-black">
                                                        <span className="text-gray-600 dark:text-gray-300">{isRTL ? 'رقم الإيصال:' : 'Receipt:'}</span><span className="font-sans text-left text-gray-900 dark:text-white">{displayOrderId(receipt.orderId || receipt.id)}</span>
                                                        <span className="text-gray-600 dark:text-gray-300">{isRTL ? 'التاريخ:' : 'Date:'}</span><span className="font-sans text-left text-gray-900 dark:text-white">{receiptDateText}</span>
                                                        <span className="text-gray-600 dark:text-gray-300">{isRTL ? 'العميل:' : 'Customer:'}</span><span className="text-left text-gray-900 dark:text-white">{receipt.formData?.name || (isRTL ? 'زبون محلي' : 'Walk-in')}</span>
                                                        <span className="text-gray-600 dark:text-gray-300">{isRTL ? 'طريقة الدفع:' : 'Payment:'}</span><span className="text-left text-gray-900 dark:text-white">{paymentLabel}</span>
                                                        <span className="text-gray-600 dark:text-gray-300">{isRTL ? 'الحالة:' : 'Status:'}</span><span className={receipt.status === 'cancelled' ? 'text-left text-red-600' : 'text-left text-emerald-600'}>{receipt.status === 'cancelled' ? (isRTL ? 'مسترجع' : 'Refunded') : (isRTL ? 'مكتمل' : 'Completed')}</span>
                                                    </div>
                                                    <div className="py-3 text-[10px] font-black">
                                                        <div className="grid grid-cols-[1fr_15%_28%] items-center gap-2 border-b border-dashed border-gray-500 dark:border-white/30 pb-2 text-[8px] text-gray-700 dark:text-gray-200"><span className="text-right">{isRTL ? 'اسم المنتج + المقاس' : 'Product name + size'}</span><span className="text-center">{isRTL ? 'الكمية' : 'Qty'}</span><span className="text-left">{isRTL ? 'الإجمالي' : 'Total'}</span></div>
                                                        {items.map((item, itemIndex) => <div key={`${receipt.id}-${itemIndex}`} className="grid grid-cols-[1fr_15%_28%] items-start gap-2 border-b border-dashed border-gray-300 dark:border-white/15 py-2 last:border-0"><span className="min-w-0 text-right text-gray-900 dark:text-white">{item.title || '---'}{(item.selectedSize || item.size) ? <small className="block text-[9px] font-bold text-gray-500">{item.selectedSize || item.size}</small> : null}</span><span className="text-center font-sans text-gray-900 dark:text-white">{item.quantity || 1}</span><span dir="rtl" className="whitespace-nowrap text-left font-sans font-black text-[9px] text-gray-900 dark:text-white">{Number(item.price || 0).toLocaleString()}</span></div>)}
                                                    </div>
                                                    <div className="flex items-center justify-between border-t border-gray-300 dark:border-white/10 pt-3 text-xs font-black text-gray-900 dark:text-white" dir="rtl"><span>{isRTL ? 'الإجمالي النهائي:' : 'Final total:'}</span><span className="font-sans font-black text-[11px]">{formatReceiptAmount(receipt.total ?? subtotal)} <span className="text-[11px] font-black">{getInvoiceCurrencyLabel(receipt)}</span></span></div>
                                                    <div className="mt-3 border-t border-dashed border-gray-300 dark:border-white/10 pt-3 text-center"><div className="mx-auto h-9 w-40 barcode-stripes" aria-label={displayOrderId(receipt.orderId || receipt.id)}></div><div className="relative top-1 mt-1 font-sans text-[9px] font-black text-gray-600 dark:text-gray-300">{displayOrderId(receipt.orderId || receipt.id)}</div><div className="my-3 border-t border-dashed border-gray-300 dark:border-white/10"></div><div className="text-[10px] font-black text-gray-800 dark:text-gray-100">{isRTL ? 'شكراً لتعاملكم مع متجر ميلانو.' : 'Thank you for doing business with Milano Store.'}</div></div>
                                                </article>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                            <div className="shrink-0 flex flex-wrap items-center justify-end gap-2 border-t border-gray-200 dark:border-white/10 bg-white dark:bg-[#1c1f24] px-4 py-3">
                                <button onClick={() => setShowBulkReceiptPreview(false)} className="rounded-xl bg-gray-100 dark:bg-white/10 px-4 py-2 text-xs font-black text-gray-600 dark:text-gray-200">{isRTL ? 'إلغاء وإغلاق' : 'Close'}</button>
                                <button onClick={printSelectedSmallReceipts} disabled={selectedBulkReceiptIds.length === 0} className="rounded-xl bg-red-600 px-4 py-2 text-xs font-black text-white disabled:opacity-40">{isRTL ? `طباعة الفواتير المحددة (${selectedBulkReceiptIds.length})` : `Print selected invoices (${selectedBulkReceiptIds.length})`}</button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Size Selection Modal */}
            {showSizeModal && sizeModalProduct && (
                    <div
                        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
                        onClick={() => setShowSizeModal(false)}
                    >
                        <div
                            className="bg-white rounded-3xl w-[400px] max-w-[95vw] shadow-2xl overflow-hidden"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* Header */}
                            <div className="p-6 pb-0">
                                <div className="flex items-start gap-4 mb-4">
                                    <div className="w-16 h-16 rounded-2xl overflow-hidden bg-gray-50 border border-gray-100 flex-shrink-0">
                                        <img
                                            src={sizeModalProduct.mainImage || '/nav-logo.png'}
                                            className="w-full h-full object-cover"
                                            alt={sizeModalProduct.name}
                                            onError={(e) => e.target.src = '/nav-logo.png'}
                                        />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <h3 className="font-black text-base text-gray-800 truncate">{sizeModalProduct.name}</h3>
                                        <p className="text-xs text-gray-400 font-bold font-sans mt-0.5">{sizeModalProduct.code || '---'}</p>
                                    </div>
                                    <button onClick={() => setShowSizeModal(false)} className="p-1 hover:bg-gray-100 rounded-lg transition-colors">
                                        <X size={20} className="text-red-500" />
                                    </button>
                                </div>
                            </div>

                            {/* Size List */}
                            <div className="px-6 pb-4 space-y-3 max-h-[50vh] overflow-y-auto">
                                {(sizeModalProduct.variants?.find(v => v.type === 'size')?.values || []).map(size => {
                                    const sizeStock = getSizeStock(sizeModalProduct, size);
                                    const qty = sizeModalQtys[size] || 0;
                                    return (
                                        <div key={size} className={`flex items-center justify-between p-3 rounded-2xl border-2 transition-all ${
                                            qty > 0 
                                                ? 'border-blue-500 bg-blue-50/50 shadow-sm' 
                                                : sizeStock <= 0 
                                                    ? 'border-transparent bg-red-50/30 opacity-60'
                                                    : 'border-gray-100 hover:border-gray-200'
                                        }`}>
                                            <div className="flex items-center gap-3">
                                                <span className="font-black text-sm text-gray-700 min-w-[40px]">{size}:</span>
                                                <span className={`text-[11px] px-2 py-0.5 rounded-full ${
                                                    sizeStock <= 0 
                                                        ? 'font-bold bg-red-100 text-red-500'
                                                        : sizeStock <= 3 
                                                            ? (qty > 0 ? 'font-black bg-orange-200 text-orange-700 opacity-100' : 'font-bold bg-orange-100 text-orange-600')
                                                            : (qty > 0 ? 'font-black bg-green-200 text-green-800 opacity-100' : 'font-bold bg-green-100 text-green-700')
                                                }`}>
                                                    {Math.max(0, sizeStock - qty)} قطعة
                                                </span>
                                            </div>
                                            <div dir="ltr" className="flex items-center gap-2">
                                                <button
                                                    onClick={() => setSizeModalQtys(prev => ({ ...prev, [size]: Math.max(0, (prev[size] || 0) - 1) }))}
                                                    className={`w-8 h-8 rounded-xl flex items-center justify-center font-black transition-all ${
                                                        qty > 0 
                                                            ? 'bg-red-500 text-white hover:bg-red-600'
                                                            : 'bg-red-50 text-red-300 cursor-not-allowed'
                                                    }`}
                                                    disabled={qty <= 0}
                                                >
                                                    <Minus size={14} />
                                                </button>
                                                <span className="w-8 text-center font-black text-sm text-gray-800">{qty}</span>
                                                <button
                                                    onClick={() => setSizeModalQtys(prev => ({ ...prev, [size]: (prev[size] || 0) + 1 }))}
                                                    className={`w-8 h-8 rounded-xl flex items-center justify-center font-black transition-all ${
                                                        sizeStock > qty
                                                            ? 'bg-blue-500 text-white hover:bg-blue-600 shadow-sm' 
                                                            : 'bg-gray-50 text-gray-300 cursor-not-allowed'
                                                    }`}
                                                    disabled={sizeStock <= qty}
                                                >
                                                    <Plus size={14} />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            {/* Actions */}
                            <div className="p-6 pt-0 flex gap-3">
                                <button
                                    onClick={() => setShowSizeModal(false)}
                                    className="flex-1 py-3 bg-gray-100 text-gray-600 rounded-2xl font-black text-sm hover:bg-gray-200 transition-colors"
                                >
                                    {isRTL ? 'إلغاء' : 'Cancel'}
                                </button>
                                <button
                                    onClick={() => {
                                        // Add selected sizes to cart
                                        const itemsToAdd = [];
                                        for (const [size, qty] of Object.entries(sizeModalQtys)) {
                                            if (qty > 0) {
                                                const hasDiscount = applyStoreOffers && sizeModalProduct.priceAfterDiscount && Number(sizeModalProduct.priceAfterDiscount) < Number(sizeModalProduct.price);
                                                const finalPrice = hasDiscount ? Number(sizeModalProduct.priceAfterDiscount) : Number(sizeModalProduct.price);
                                                itemsToAdd.push({
                                                    id: sizeModalProduct.id,
                                                    title: sizeModalProduct.name,
                                                    price: convertPosPrice(finalPrice),
                                                    originalPrice: convertPosPrice(sizeModalProduct.price),
                                                    costPrice: sizeModalProduct.costPrice || 0,
                                                    image: sizeModalProduct.mainImage || '/nav-logo.png',
                                                    quantity: qty,
                                                    selectedSize: size,
                                                    selectedColor: sizeModalProduct.variants?.find(v => v.type === 'color')?.values?.[0] || '',
                                                    sizeOptions: [size],
                                                    colorOptions: sizeModalProduct.variants?.find(v => v.type === 'color')?.values || []
                                                });
                                            }
                                        }
                                        if (itemsToAdd.length > 0) {
                                            setCartItems(prev => [...prev, ...itemsToAdd]);
                                        }
                                        setShowSizeModal(false);
                                    }}
                                    disabled={Object.values(sizeModalQtys).every(q => q === 0)}
                                    className="flex-[2] py-3 bg-blue-600 text-white rounded-2xl font-black text-sm hover:bg-blue-700 transition-colors shadow-lg shadow-blue-600/20 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {isRTL 
                                        ? `إضافة ${Object.values(sizeModalQtys).reduce((a, b) => a + b, 0) > 0 ? '(' + Object.values(sizeModalQtys).reduce((a, b) => a + b, 0) + ')' : ''} إلى السلة`
                                        : `Add ${Object.values(sizeModalQtys).reduce((a, b) => a + b, 0) > 0 ? '(' + Object.values(sizeModalQtys).reduce((a, b) => a + b, 0) + ')' : ''} to Cart`}
                                </button>
                            </div>
                        </div>
                    </div>
                )}
                {showWalletModal && <POSWalletCreateModal isRTL={isRTL} onClose={() => setShowWalletModal(false)} onSaved={({ customerName }) => { if (customerName) setCheckoutName(customerName); }} />}
        </div>
    );
};

export default POSView;
