import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { addDoc, collection, deleteDoc, doc, onSnapshot, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db } from '../../lib/firebase';
import { getNextPurchaseInvoiceNumber } from '../../lib/invoiceNumber';
import { getLocalizedCurrency } from '../../lib/currencyUtils';
import { useCurrency } from '../../context/CurrencyContext';
import { CalendarDays, Check, ClipboardList, Edit3, FileText, Package, Plus, Printer, Search, Trash2, Truck, X, XCircle } from 'lucide-react';

// Only position the heading; leave the product cells and table layout unchanged.
// Right-aligned names occupy less than their full cell, so use their rendered
// text bounds rather than the cell center. The same helper runs in the print popup.
const alignPurchaseProductHeader = (table) => {
    const label = table?.querySelector('[data-purchase-product-heading]');
    if (!label) return;
    label.style.left = '0px';
    const textRects = Array.from(table.tBodies).flatMap(body => Array.from(body.rows)).flatMap(row => {
        const cell = row.cells[1];
        if (!cell?.textContent?.trim()) return [];
        const range = cell.ownerDocument.createRange();
        range.selectNodeContents(cell);
        return Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
    });
    if (!textRects.length) return;
    const textLeft = Math.min(...textRects.map(rect => rect.left));
    const textRight = Math.max(...textRects.map(rect => rect.right));
    const labelRect = label.getBoundingClientRect();
    const cell = label.closest('th');
    const cellRect = cell.getBoundingClientRect();
    const style = cell.ownerDocument.defaultView.getComputedStyle(cell);
    const minLeft = cellRect.left + parseFloat(style.paddingLeft || 0);
    const maxLeft = cellRect.right - parseFloat(style.paddingRight || 0) - labelRect.width;
    const targetLeft = (textLeft + textRight - labelRect.width) / 2;
    const left = maxLeft >= minLeft ? Math.min(maxLeft, Math.max(minLeft, targetLeft)) : labelRect.left;
    label.style.left = `${left - labelRect.left}px`;
};

const PurchasesView = ({ lang = 'ar', generalSettings, initialView = 'purchases' }) => {
    const isRTL = lang === 'ar';
    const { activeCurrency, formatPrice } = useCurrency();
    const currency = activeCurrency || generalSettings?.currency || 'YER';
    const [purchases, setPurchases] = useState([]);
    const [products, setProducts] = useState([]);
    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState('all');
    const [period, setPeriod] = useState('all');
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [activeView, setActiveView] = useState(initialView);
    const [shippingExpenses, setShippingExpenses] = useState([]);
    const [modalOpen, setModalOpen] = useState(false);
    const [shippingModalOpen, setShippingModalOpen] = useState(false);
    const [shippingSaving, setShippingSaving] = useState(false);
    const [shippingForm, setShippingForm] = useState({ originCountry: '', destinationCountry: '', shippingCost: '', customsCost: '', company: '', trackingNumber: '', date: new Date().toISOString().slice(0, 10), currency: currency, notes: '' });
    const [editingShippingId, setEditingShippingId] = useState(null);
    const [reportOpen, setReportOpen] = useState(false);
    const [invoicePreview, setInvoicePreview] = useState(null);
    const invoiceTableRef = useRef(null);
    useLayoutEffect(() => {
        if (!invoicePreview || !isRTL) return undefined;
        let disposed = false;
        const align = () => { if (!disposed) alignPurchaseProductHeader(invoiceTableRef.current); };
        align();
        document.fonts?.ready.then(align);
        const observer = new ResizeObserver(align);
        if (invoiceTableRef.current) observer.observe(invoiceTableRef.current);
        return () => { disposed = true; observer.disconnect(); };
    }, [invoicePreview, isRTL]);
    const [editingId, setEditingId] = useState(null);
    const [saving, setSaving] = useState(false);
    const makeEmptyItem = () => ({ productId: '', productName: '', quantity: '', unitCost: '' });
    const [form, setForm] = useState({
        invoiceNumber: '', supplierName: '', supplierPhone: '', date: new Date().toISOString().slice(0, 10),
        paid: '', remaining: '', notes: '', paymentMethod: 'cash', invoiceStatus: 'paid', items: []
    });
    const [newItem, setNewItem] = useState(makeEmptyItem());
    const [productPickerOpen, setProductPickerOpen] = useState(false);
    const [editingItemIndex, setEditingItemIndex] = useState(null);

    const t = isRTL ? {
        title: 'إدارة المشتريات', subtitle: 'متابعة فواتير الشراء، الموردين، والمدفوعات', total: 'إجمالي المشتريات', paid: 'إجمالي المدفوع', remaining: 'إجمالي المتبقي', count: 'عدد فواتير المشتريات', invoices: 'فاتورة مسجلة', add: 'إضافة فاتورة شراء', report: 'تقرير المشتريات', search: 'بحث برقم الفاتورة أو اسم المورد أو المنتج...', all: 'الكل', paidStatus: 'مدفوع', partial: 'آجل', unpaid: 'معلق', period: 'الفترة', thisMonth: 'هذا الشهر', thisWeek: 'هذا الأسبوع', thisYear: 'هذا العام', custom: 'مخصص', invoice: 'رقم الفاتورة', supplier: 'اسم المورد', product: 'اسم المنتج', date: 'التاريخ', quantity: 'الكمية', totalOrder: 'إجمالي الطلب', paidCol: 'المدفوع', due: 'المتبقي', status: 'الحالة', actions: 'الإجراءات', noData: 'لا توجد فواتير مشتريات مطابقة', subtotal: 'الإجمالي', formTitleAdd: 'إضافة فاتورة شراء', formTitleEdit: 'تعديل فاتورة الشراء', save: 'حفظ الفاتورة', cancel: 'إلغاء', unitCost: 'سعر الوحدة', notes: 'ملاحظات', chooseProduct: 'اختر المنتج من المخزون', manualProduct: 'أو اكتب اسم المنتج', print: 'طباعة', deleteConfirm: 'هل أنت متأكد من حذف فاتورة الشراء؟', required: 'أكمل البيانات المطلوبة', close: 'إغلاق'
    } : {
        title: 'Purchase Management', subtitle: 'Track purchase invoices, suppliers, and payments', total: 'Total Purchases', paid: 'Total Paid', remaining: 'Total Remaining', count: 'Purchase Invoices', invoices: 'registered invoices', add: 'Add Purchase Invoice', report: 'Purchase Report', search: 'Search invoice, supplier, or product...', all: 'All', paidStatus: 'Paid', partial: 'Partial', unpaid: 'Unpaid', period: 'Period', thisMonth: 'This month', thisWeek: 'This week', thisYear: 'This year', custom: 'Custom', invoice: 'Invoice No.', supplier: 'Supplier', product: 'Product', date: 'Date', quantity: 'Qty', totalOrder: 'Order Total', paidCol: 'Paid', due: 'Remaining', status: 'Status', actions: 'Actions', noData: 'No matching purchase invoices', subtotal: 'Total', formTitleAdd: 'Add Purchase Invoice', formTitleEdit: 'Edit Purchase Invoice', save: 'Save Invoice', cancel: 'Cancel', unitCost: 'Unit Cost', notes: 'Notes', chooseProduct: 'Choose product from inventory', manualProduct: 'Or type product name', print: 'Print', deleteConfirm: 'Delete this purchase?', required: 'Complete the required fields', close: 'Close'
    };

    useEffect(() => {
        const unsubPurchases = onSnapshot(collection(db, 'purchases'), snap => {
            const list = snap.docs.map(item => ({ id: item.id, ...item.data() }));
            list.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
            setPurchases(list);
        }, err => console.error('Purchases listener:', err));
        return () => unsubPurchases();
    }, []);

    useEffect(() => {
        const unsubscribe = onSnapshot(collection(db, 'shipping_customs_expenses'), snap => {
            setShippingExpenses(snap.docs.map(item => ({ id: item.id, ...item.data() })));
        }, err => console.error('Shipping/customs ledger:', err));
        return () => unsubscribe();
    }, []);

    // Product data is only needed by the add/edit form. Delaying this listener
    // keeps the purchases list responsive and avoids loading the full catalog
    // before the user asks to create or edit an invoice.
    useEffect(() => {
        if (!modalOpen) return undefined;
        const unsubProducts = onSnapshot(collection(db, 'products'), snap => {
            setProducts(snap.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))));
        }, err => console.error('Products listener:', err));
        return () => unsubProducts();
    }, [modalOpen]);

    const handlePeriodChange = nextPeriod => {
        setPeriod(nextPeriod);
        if (nextPeriod === 'all') { setStartDate(''); setEndDate(''); return; }
        if (nextPeriod === 'custom') return;
        const now = new Date();
        const start = new Date(now);
        if (nextPeriod === 'this_month') start.setDate(1);
        if (nextPeriod === 'this_year') start.setMonth(0, 1);
        if (nextPeriod === 'this_week') start.setDate(now.getDate() - ((now.getDay() + 6) % 7));
        const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        setStartDate(fmt(start));
        setEndDate(fmt(now));
    };

    const matchingProducts = useMemo(() => {
        const needle = String(newItem.productName || '').trim().toLowerCase();
        return products.filter(product => [product.name, product.code, product.barcode].some(value => String(value || '').toLowerCase().includes(needle))).slice(0, 8);
    }, [products, newItem.productName]);
    const stockTone = product => {
        const stock = Math.max(0, Number(product.stock || 0));
        return stock === 0 ? 'text-red-500' : stock <= 5 ? 'text-amber-500' : 'text-emerald-600';
    };

    const inDateRange = (value) => (!startDate || value >= startDate) && (!endDate || value <= endDate);
    const getInvoiceItems = item => Array.isArray(item?.items) && item.items.length
        ? item.items
        : [{ productId: item?.productId || '', productName: item?.productName || '', quantity: item?.quantity || 0, unitCost: item?.unitCost || 0 }];
    const statusOf = item => item?.invoiceStatus || (Number(item.paid || 0) >= Number(item.total || 0) ? 'paid' : Number(item.paid || 0) > 0 ? 'deferred' : 'pending');
    const hasExplicitStatus = item => item?.invoiceStatus !== undefined && item?.invoiceStatus !== '';
    const paidOf = item => hasExplicitStatus(item)
        ? (statusOf(item) === 'paid' ? Math.max(0, Number(item?.total || 0)) : 0)
        : Math.max(0, Number(item?.paid || 0));
    const remainingOf = item => hasExplicitStatus(item)
        ? (statusOf(item) === 'paid' ? 0 : Math.max(0, Number(item?.total || 0)))
        : (item?.remaining !== undefined && item?.remaining !== ''
            ? Math.max(0, Number(item.remaining || 0))
            : Math.max(0, Number(item?.total || 0) - Number(item?.paid || 0)));
    const filtered = useMemo(() => purchases.filter(item => {
        const needle = search.trim().toLowerCase();
        const text = [item.invoiceNumber, item.supplierName, item.productName, ...getInvoiceItems(item).map(line => line.productName)].join(' ').toLowerCase();
        return (!needle || text.includes(needle)) && (statusFilter === 'all' || statusOf(item) === statusFilter) && inDateRange(item.date || '');
    }), [purchases, search, statusFilter, startDate, endDate]);
    const totals = filtered.reduce((out, item) => {
        out.total += Number(item.total || 0); out.paid += paidOf(item); out.remaining += remainingOf(item); out.quantity += Number(item.quantity || 0); return out;
    }, { total: 0, paid: 0, remaining: 0, quantity: 0 });
    const currencyLabel = getLocalizedCurrency(currency, lang);
    const money = value => formatPrice(value, currency);
    const number = value => Number(value || 0).toLocaleString('en-US');
    const toEnglishDigits = value => String(value ?? '').replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit));
    const numericInput = value => toEnglishDigits(value).replace(/[^0-9.]/g, '');
    const groupedNumericInput = value => {
        const clean = numericInput(value);
        if (!clean) return '';
        const [integer, ...decimalParts] = clean.split('.');
        const decimals = decimalParts.join('').slice(0, 2);
        return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decimalParts.length ? `.${decimals}` : '');
    };
    const integerInput = value => toEnglishDigits(value).replace(/[^0-9]/g, '');
    const dateInput = value => toEnglishDigits(value).replace(/[^0-9-]/g, '').slice(0, 10);
    const paymentMethodLabel = value => value === 'bank' ? (isRTL ? 'تحويل بنكي' : 'Bank transfer') : value === 'wallet' ? (isRTL ? 'محفظة جيب' : 'Jib wallet') : (isRTL ? 'نقدي / كاش' : 'Cash');
    const paymentAccountLabel = value => value === 'bank' ? (isRTL ? 'توريد إلى الحساب البنكي' : 'Bank account deposit') : value === 'wallet' ? (isRTL ? 'توريد عبر محفظة جيب' : 'Jib wallet deposit') : (isRTL ? 'توريد مباشر للحساب' : 'Direct account deposit');
    const invoiceStatusTone = value => value === 'paid' ? 'paid' : value === 'deferred' || value === 'partial' ? 'deferred' : 'pending';
    const invoiceStatusTextClass = value => invoiceStatusTone(value) === 'paid' ? 'text-emerald-600' : invoiceStatusTone(value) === 'deferred' ? 'text-amber-600' : 'text-rose-600';

    const resetForm = () => { setForm({ invoiceNumber: '', supplierName: '', supplierPhone: '', date: new Date().toISOString().slice(0, 10), paid: '', remaining: '', notes: '', paymentMethod: 'cash', invoiceStatus: 'paid', items: [] }); setNewItem(makeEmptyItem()); };
    const openAdd = () => {
        const localNextNumber = String(Math.max(79419, ...purchases.map(item => Number(item.invoiceNumber) || 0)) + 1);
        setEditingId(null);
        resetForm();
        setForm(prev => ({ ...prev, invoiceNumber: localNextNumber }));
        setProductPickerOpen(false);
        setEditingItemIndex(null);
        setModalOpen(true);
    };
    const openEdit = item => { setEditingId(item.id); setForm({ invoiceNumber: toEnglishDigits(item.invoiceNumber || ''), supplierName: item.supplierName || '', supplierPhone: toEnglishDigits(item.supplierPhone || ''), date: dateInput(item.date || new Date().toISOString().slice(0, 10)), paid: numericInput(item.paid ?? ''), remaining: numericInput(item.remaining ?? remainingOf(item)), notes: item.notes || '', paymentMethod: item.paymentMethod || 'cash', invoiceStatus: statusOf(item), items: getInvoiceItems(item).map(line => ({ ...line, quantity: toEnglishDigits(line.quantity ?? ''), unitCost: numericInput(line.unitCost ?? '') })) }); setNewItem(makeEmptyItem()); setProductPickerOpen(false); setEditingItemIndex(null); setModalOpen(true); };
    const addItemToInvoice = () => {
        const quantity = Number(newItem.quantity || 0); const unitCost = Number(newItem.unitCost || 0);
        if (!newItem.productName.trim() || quantity <= 0 || unitCost < 0) { alert(t.required); return; }
        const item = { ...newItem, productName: newItem.productName.trim(), quantity, unitCost };
        setForm(prev => ({ ...prev, items: [item, ...prev.items] }));
        setNewItem(makeEmptyItem());
    };
    const editItemInInvoice = index => { setEditingItemIndex(index); setProductPickerOpen(false); };
    const updateInvoiceItem = (index, field, value) => setForm(prev => {
        const items = [...prev.items];
        const updated = { ...items[index], [field]: value };
        if (field === 'productName') {
            const product = products.find(product => product.name === value);
            updated.productId = product?.id || '';
            if (product) updated.unitCost = product.costPrice ?? '';
        }
        items[index] = updated;
        return { ...prev, items };
    });
    const formTotal = form.items.reduce((sum, item) => sum + (Number(item.quantity || 0) * Number(item.unitCost || 0)), 0);
    const formPaid = form.invoiceStatus === 'paid' ? formTotal : 0;
    const formRemaining = form.invoiceStatus === 'paid' ? 0 : formTotal;
    const formQuantity = form.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);



    const save = async e => {
        e.preventDefault();
        const items = form.items.filter(item => item.productName?.trim() && Number(item.quantity) > 0 && Number(item.unitCost) >= 0).map(item => ({ ...item, quantity: Number(item.quantity), unitCost: Number(item.unitCost) }));
        const total = items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0);
        if (!form.date || !form.supplierName.trim() || !form.supplierPhone.trim() || !form.invoiceStatus || !items.length) { alert(t.required); return; }
        setSaving(true);
        try {
            const highestSavedNumber = Math.max(0, ...purchases.map(item => Number(item.invoiceNumber) || 0));
            const nextSavedNumber = Math.max(79420, highestSavedNumber + 1);
            const invoiceNumber = editingId ? form.invoiceNumber.trim() : await getNextPurchaseInvoiceNumber(db, nextSavedNumber);
            const paid = form.invoiceStatus === 'paid' ? total : 0;
            const remaining = form.invoiceStatus === 'paid' ? 0 : total;
            const payload = { invoiceNumber, supplierName: form.supplierName.trim(), supplierPhone: form.supplierPhone.trim(), productId: items[0]?.productId || '', productName: items.map(item => item.productName).join('، '), date: form.date, quantity: items.reduce((sum, item) => sum + item.quantity, 0), unitCost: items[0]?.unitCost || 0, total, paid, remaining, currency, notes: form.notes.trim(), paymentMethod: form.paymentMethod, invoiceStatus: form.invoiceStatus, items, updatedAt: serverTimestamp() };
            if (editingId) {
                await updateDoc(doc(db, 'purchases', editingId), payload);
            } else {
                await addDoc(collection(db, 'purchases'), { ...payload, createdAt: serverTimestamp() });
            }
            setModalOpen(false);
        } catch (err) { console.error('Save purchase:', err); alert(isRTL ? 'حدث خطأ أثناء حفظ الفاتورة' : 'Could not save purchase'); }
        finally { setSaving(false); }
    };
    const remove = async item => {
        if (!window.confirm(t.deleteConfirm)) return;
        try { await deleteDoc(doc(db, 'purchases', item.id)); } catch (err) { console.error('Delete purchase:', err); }
    };
    const openShipping = () => {
        setEditingShippingId(null);
        setShippingForm({ originCountry: '', destinationCountry: '', shippingCost: '', customsCost: '', company: '', trackingNumber: '', date: new Date().toISOString().slice(0, 10), currency, notes: '' });
        setShippingModalOpen(true);
    };
    const openEditShipping = item => {
        setEditingShippingId(item.id);
        setShippingForm({ originCountry: item.originCountry || '', destinationCountry: item.destinationCountry || '', shippingCost: String(item.shippingCost ?? ''), customsCost: String(item.customsCost ?? ''), company: item.company || '', trackingNumber: item.trackingNumber || '', date: item.date || new Date().toISOString().slice(0, 10), currency: item.currency || currency, notes: item.notes || '' });
        setShippingModalOpen(true);
    };
    const deleteShipping = async item => {
        if (!window.confirm(isRTL ? 'هل تريد حذف سجل دفعة الشحن والجمارك؟' : 'Delete this shipping/customs payment record?')) return;
        try { await deleteDoc(doc(db, 'shipping_customs_expenses', item.id)); } catch (err) { console.error('Delete shipping payment:', err); alert(isRTL ? 'تعذر حذف سجل الشحن والجمارك.' : 'Could not delete the shipping/customs record.'); }
    };
    const saveShipping = async event => {
        event.preventDefault();
        const shippingCost = Number(String(shippingForm.shippingCost || 0).replace(/,/g, ''));
        const customsCost = Number(String(shippingForm.customsCost || 0).replace(/,/g, ''));
        const total = shippingCost + customsCost;
        const todayValue = new Date().toISOString().slice(0, 10);
        const dateValue = shippingForm.date || todayValue;
        if (!shippingForm.originCountry.trim() || !shippingForm.destinationCountry.trim() || !shippingForm.company.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(dateValue) || shippingCost < 0 || customsCost < 0 || total <= 0 || total > 1000000000000) {
            alert(isRTL ? 'أكمل بيانات الشحنة وتأكد من صحة التكاليف والتاريخ.' : 'Complete the shipment details and check the costs and date.');
            return;
        }
        if (!auth.currentUser?.uid) { alert(isRTL ? 'تعذر التحقق من حساب المدير.' : 'Could not verify the manager account.'); return; }
        setShippingSaving(true);
        try {
            const payload = { amount: total, shippingCost, customsCost, originCountry: shippingForm.originCountry.trim(), destinationCountry: shippingForm.destinationCountry.trim(), trackingNumber: shippingForm.trackingNumber.trim(), currency: shippingForm.currency, date: dateValue, company: shippingForm.company.trim(), notes: shippingForm.notes.trim(), funding: 'approved_employee_deposits' };
            if (editingShippingId) await updateDoc(doc(db, 'shipping_customs_expenses', editingShippingId), payload);
            else await addDoc(collection(db, 'shipping_customs_expenses'), { ...payload, createdByUid: auth.currentUser.uid, createdAt: serverTimestamp() });
            setEditingShippingId(null);
            setShippingModalOpen(false);
        } catch (err) { console.error('Save shipping payment:', err); alert(isRTL ? 'حدث خطأ أثناء حفظ دفعة الشحن والجمارك.' : 'Could not save the shipping/customs payment.'); }
        finally { setShippingSaving(false); }
    };
    const openReport = () => setReportOpen(true);

    const openInvoicePreview = (item) => setInvoicePreview(item);

    const printPurchaseInvoice = (item) => {
        const win = window.open('', '_blank', 'width=700,height=900');
        if (!win) return;
        const total = Number(item.total || 0);
        const paid = paidOf(item);
        const remaining = remainingOf(item);
        const status = statusOf(item);
        const statusText = statusLabel(status);
        const printStatusClass = `status-${invoiceStatusTone(status)}`;
        const logo = generalSettings?.invoiceLogo || '/admin-new-icon.png';
        const invoiceItems = getInvoiceItems(item);
        const invoiceRows = invoiceItems.map((line, index) => `<tr><td>${number(index + 1)}</td><td class="product">${line.productName || '---'}</td><td>${number(line.quantity)}</td><td>${money(line.unitCost)}</td><td>${money(Number(line.quantity || 0) * Number(line.unitCost || 0))}</td></tr>`).join('');
        const payment = paymentMethodLabel(item.paymentMethod);
        const paymentAccount = paymentAccountLabel(item.paymentMethod);
        const invoiceDate = dateInput(item.date || '');
        const supplierPhone = toEnglishDigits(item.supplierPhone || '---');
        win.document.write(`<!doctype html><html dir="${isRTL ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title></title><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@900&display=swap" rel="stylesheet"><style>
        *{font-family:'Cairo',system-ui,sans-serif;font-weight:900}
        @page{size:A4 portrait;margin:8mm}*{box-sizing:border-box}body{margin:0;background:#fff;color:#1f2937;font-family:'Cairo',system-ui,sans-serif;font-weight:900;font-size:12px;line-height:1.45;-webkit-font-smoothing:antialiased}.sheet{border:1px solid #e5e7eb;border-top:7px solid #12b886;border-radius:10px;padding:20px 22px;min-height:260mm}.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1px solid #e5e7eb;padding-bottom:15px}.brand{display:flex;align-items:center;gap:12px}.brand img{width:54px;height:54px;object-fit:cover;border-radius:8px}.store{text-align:right}.store h1{font-size:22px;margin:0 0 4px;font-weight:900}.store p{margin:0;color:#6b7280;font-size:10px;font-weight:900}.invoice-card{min-width:190px;text-align:right}.status{display:inline-block;background:#ecfdf5;color:#059669;border:1px solid #34d399;border-radius:999px;padding:6px 11px;font-weight:900;font-size:11px}.invoice-line{font-size:11px;color:#64748b;font-weight:900;margin-top:6px}.invoice-line b{color:#1f2937;font-family:'Cairo',system-ui,sans-serif}.invoice-line .status-paid{color:#059669}.invoice-line .status-deferred{color:#d97706}.invoice-line .status-pending{color:#e11d48}.summary{display:flex;justify-content:space-between;gap:26px;margin-top:16px;padding:13px 16px;border:1px solid #e5e7eb;border-radius:8px;background:#fafafa}.supplier,.payment{width:48%}.payment{text-align:center}.summary-label{color:#9ca3af;font-size:10px;font-weight:900;margin-bottom:7px}.supplier-line{font-size:12px;line-height:1.9}.supplier-line span{color:#6b7280;font-weight:900}.supplier-line b{color:#1f2937}.payment-value{font-size:16px;font-weight:900;color:#1f2937}.account-note{font-size:10px;color:#6b7280;font-weight:900;margin-top:4px}.details{margin-top:16px;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden}.details table{width:100%;border-collapse:collapse}.details th{background:#f3f4f6;font-size:11px;padding:10px 9px;border-bottom:1px solid #d1d5db}.details td{text-align:center;padding:11px 8px;border-bottom:1px solid #e5e7eb;font-weight:900;font-size:12px}.details td.product{text-align:right}.details tr:last-child td{border-bottom:0}.totals{width:62%;margin:15px auto 0 0}.total-line{display:flex;justify-content:space-between;padding:9px 11px;margin-bottom:5px;border-radius:7px;background:#f9fafb;font-weight:900}.total-line.paid{background:#ecfdf5;color:#059669;border:1px solid #a7f3d0}.total-line.due{background:#fff1f2;color:#e11d48;border:1px solid #fecdd3}.signatures{display:flex;justify-content:space-between;border-top:1px solid #e5e7eb;margin-top:20px;padding-top:25px;text-align:center;font-size:11px;font-weight:900}.signature{width:35%}.line{border-bottom:2px solid #10b981;margin-top:22px}.no-print{display:none}@media print{.sheet{min-height:0;border-radius:0}}
        </style></head><body><main class="sheet"><div class="top"><div class="brand"><img src="${logo}"/><div class="store"><h1>${generalSettings?.storeName || (isRTL ? 'متجر ميلانو' : 'Milano Store')}</h1>${generalSettings?.storeAddress ? `<p>${generalSettings.storeAddress}</p>` : ''}${generalSettings?.phoneNumber ? `<p dir="ltr" style="text-align:right">${generalSettings.phoneNumber}</p>` : ''}<p>${isRTL ? 'نظام إدارة المخزون والمشتريات' : 'Inventory and purchases management system'}</p></div></div><div class="invoice-card"><span class="status">${isRTL ? 'فاتورة مشتريات رسمية' : 'Official Purchase Invoice'}</span><div class="invoice-line">${isRTL ? 'رقم الفاتورة:' : 'Invoice no.:'} <b dir="ltr">${item.invoiceNumber || '---'}</b></div><div class="invoice-line">${isRTL ? 'تاريخ الفاتورة:' : 'Invoice date:'} <b dir="ltr">${invoiceDate || '---'}</b></div><div class="invoice-line">${isRTL ? 'الحالة:' : 'Status:'} <b class="${printStatusClass}">${statusText}</b></div></div></div><div class="summary"><div class="supplier"><div class="summary-label">${isRTL ? 'بيانات المورد:' : 'Supplier details:'}</div><div class="supplier-line"><span>${isRTL ? 'الاسم:' : 'Name:'}</span> <b>${item.supplierName || '---'}</b></div><div class="supplier-line"><span>${isRTL ? 'الرقم:' : 'Phone:'}</span> <b dir="ltr">${supplierPhone}</b></div></div><div class="payment"><div class="summary-label">${isRTL ? 'طريقة الدفع والحساب:' : 'Payment method and account:'}</div><div class="payment-value">${payment}</div><div class="account-note">${paymentAccount}</div></div></div><div class="details"><table><thead><tr><th>#</th><th><span data-purchase-product-heading style="display:inline-block;position:relative">${isRTL ? 'اسم المنتج' : 'Product name'}</span></th><th>${isRTL ? 'الكمية' : 'Quantity'}</th><th>${isRTL ? 'سعر القطعة' : 'Unit price'}</th><th>${isRTL ? 'إجمالي الطلب' : 'Order total'}</th></tr></thead><tbody>${invoiceRows}</tbody></table></div><div style="display:flex;justify-content:space-between;align-items:flex-start"><div style="width:35%;margin-top:18px;font-weight:900;font-size:10px"><div>${isRTL ? 'إجمالي الأصناف:' : 'Items total:'} <span style="background:#e5e7eb;border-radius:999px;padding:5px 9px">${number(invoiceItems.reduce((sum, line) => sum + Number(line.quantity || 0), 0))} ${isRTL ? 'قطعة' : 'units'}</span></div><div style="margin-top:72px;text-align:right"><div>${isRTL ? 'الملاحظات:' : 'Notes:'}</div><div style="margin-top:6px;min-height:30px;color:#4b5563;font-size:10px;line-height:1.7;white-space:pre-wrap">${item.notes || '---'}</div></div></div><div class="totals"><div class="total-line"><span>${isRTL ? 'إجمالي الطلب:' : 'Order total:'}</span><b>${money(total)}</b></div><div class="total-line paid"><span>${isRTL ? 'المبلغ المدفوع:' : 'Paid amount:'}</span><b>${money(paid)}</b></div><div class="total-line due"><span>${isRTL ? 'المبلغ المتبقي:' : 'Remaining amount:'}</span><b>${money(remaining)}</b></div></div></div><div class="signatures"><div class="signature">${isRTL ? 'مدير المستودع أو المحاسب' : 'Warehouse manager or accountant'}<div class="line"></div><div style="margin-top:10px">${isRTL ? 'متجر ميلانو' : 'Milano Store'}</div></div><div class="signature">${isRTL ? 'توقيع وختم المورد' : 'Supplier signature and stamp'}<div class="line"></div><div style="margin-top:10px">${item.supplierName || '---'}</div></div></div></main><script>const alignProductHeading = () => { if (${isRTL}) (${alignPurchaseProductHeader.toString()})(document.querySelector('.details table')); };window.addEventListener('beforeprint',alignProductHeading);window.addEventListener('resize',alignProductHeading);window.onload=async()=>{if(document.fonts?.ready) await document.fonts.ready;alignProductHeading();window.focus();window.print()}</script></body></html>`);
        win.document.close();
    };

    const print = (rows = filtered) => {
        const win = window.open('', '_blank', 'width=1100,height=800'); if (!win) return;
        const printTotals = rows.reduce((out, item) => { out.total += Number(item.total || 0); out.paid += paidOf(item); out.remaining += remainingOf(item); out.quantity += Number(item.quantity || 0); return out; }, { total: 0, paid: 0, remaining: 0, quantity: 0 });
        const moneyHtml = value => `<span class="money-value"><span class="money-currency">${currencyLabel}</span><span dir="ltr">${number(value)}</span></span>`;
        const rowsHtml = rows.map((item, index) => `<tr><td>${index + 1}</td><td>${item.invoiceNumber || '---'}</td><td>${item.supplierName || '---'}</td><td>${item.productName || '---'}</td><td>${item.date || '---'}</td><td>${number(item.quantity)}</td><td>${moneyHtml(item.total)}</td><td>${moneyHtml(paidOf(item))}</td><td>${moneyHtml(remainingOf(item))}</td></tr>`).join('');
        const periodLabel = period === 'all' ? t.all : period === 'this_month' ? t.thisMonth : period === 'this_week' ? t.thisWeek : period === 'this_year' ? t.thisYear : t.custom;
        const rangeLabel = startDate || endDate ? `${startDate || '---'} - ${endDate || '---'}` : (isRTL ? 'كل الفترات' : 'All periods');
        const card = (label, value, tone) => `<div class="card ${tone}"><div class="card-label">${label}</div><strong>${value}</strong></div>`;
        win.document.write(`<!doctype html><html dir="${isRTL ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title></title><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@900&display=swap" rel="stylesheet"><style>
            @page{size:A4 landscape;margin:8mm 7mm}*{box-sizing:border-box}body{font-family:'Cairo',system-ui,sans-serif;font-weight:900;color:#172033;background:#fff;margin:0;padding:0 2mm;font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased;overflow-x:visible}h1{font-size:26px;margin:0 0 5px;font-weight:900;text-align:right;transform:none}p{margin:0;color:#64748b;font-size:14px;font-weight:900;text-align:right;transform:none}.report-head{border-bottom:2px solid #e5e7eb;padding:0 4px 14px;max-width:100%;overflow:visible}.meta{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px 18px;margin-top:10px;padding:0 4px;font-size:13px;color:#64748b;font-weight:900}.meta span{white-space:nowrap}.meta span:first-child{text-align:right}.filters{display:flex;gap:8px;margin:12px 0 10px}.filter{flex:1;border:1px solid #dbe4f0;background:#f8fbff;border-radius:7px;padding:7px 9px;color:#34445d;font-size:12px;font-weight:900}.filter b{display:block;color:#7b8aa1;font-size:12px;margin-bottom:3px}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:9px;margin-bottom:14px}.card{border:1px solid #dbe4f0;border-radius:9px;padding:9px 11px;background:#f8fbff;min-height:53px}.card-label{font-size:13px;font-weight:900;color:#52627b;margin-bottom:4px}.card strong{font-size:17px;display:inline-block;direction:rtl}.money-value{display:inline-flex;align-items:baseline;direction:ltr;gap:5px;white-space:nowrap}.money-currency{font-weight:900}.card small{font-size:8px;color:#63728a;margin-inline-start:5px}.card.blue{border-bottom:3px solid #3b82f6}.card.blue strong,.card.blue small,.card.blue .money-value,.card.blue .money-value *{color:#003b8f !important}.card.red{border-bottom:3px solid #f43f5e;background:#fff7f8}.card.red strong,.card.red small{color:#dc2626}.card.green{border-bottom:3px solid #10b981;background:#f2fffa}.card.green strong,.card.green small,.card.green .money-value,.card.green .money-value *{color:#006b3c !important}.card.purple{border-bottom:3px solid #8b5cf6;background:#faf8ff}.card.purple strong,.card.purple small{color:#7c3aed}h2{font-size:18px;margin:0 0 9px;border-bottom:1px solid #dbe4f0;padding-bottom:7px}table{width:100%;border-collapse:collapse;font-size:12px}th{background:#eef4fb;color:#334155;padding:10px 7px;border:1px solid #d5dfeb;font-weight:900}td{padding:9px 7px;border:1px solid #d5dfeb;text-align:center;font-weight:900}td:nth-child(4){text-align:center;font-weight:900}tfoot td{font-weight:900;background:#eef6ff;padding:9px}.bottom-summary{display:grid;overflow:visible;grid-template-columns:1.4fr 1fr 1fr 1fr;gap:8px;margin-top:12px;border:1px solid #cfe0f3;background:#eef7ff;border-radius:7px;padding:9px;font-weight:900}.bottom-summary span{display:block;color:#64748b;font-size:12px;margin-bottom:3px}.bottom-summary b{font-size:14px}.bottom-summary .summary-quantity b{display:block;text-align:center;margin-top:2px}.bottom-summary .summary-money{display:inline-flex;align-items:baseline;direction:ltr;gap:5px;white-space:nowrap;font-size:14px;font-weight:900}.bottom-summary .summary-quantity{text-align:center}.bottom-summary .summary-quantity span{display:block;text-align:center}.bottom-summary .summary-quantity b{display:block;text-align:center;margin-top:2px}.bottom-summary .summary-count{text-align:center}.bottom-summary .summary-count span,.bottom-summary .summary-count b{display:block;text-align:center}.bottom-summary .summary-count b{color:#7c3aed;margin-top:2px}.bottom-summary .summary-total b,.bottom-summary .summary-total .summary-money,.bottom-summary .summary-total .summary-money *{color:#003b8f !important}.bottom-summary .summary-paid b,.bottom-summary .summary-paid .summary-money,.bottom-summary .summary-paid .summary-money *{color:#006b3c !important}.bottom-summary .summary-total span,.bottom-summary .summary-paid span{font-weight:900}.report-signatures{width:100%;display:flex;justify-content:space-between;align-items:flex-end;gap:24px;margin:24px 0 0;text-align:center}.report-signature{width:max-content;min-width:0;padding:7px 0 28px;border-bottom:1px dotted #9ca3af;margin-top:10px;font-size:12px;white-space:nowrap}@media print{button{display:none}}
        </style></head><body>
            <section class="report-head"><h1>${t.title}</h1><p>${t.report}</p><div class="meta"><span>${isRTL ? 'تاريخ التقرير:' : 'Report date:'} ${new Date().toLocaleDateString()}</span><span>${isRTL ? 'الفترة:' : 'Period:'} ${periodLabel}</span><span>${rangeLabel}</span></div></section>
            <div class="filters"><div class="filter"><b>${isRTL ? 'بحث' : 'Search'}</b>${search || (isRTL ? 'كل الفواتير' : 'All invoices')}</div><div class="filter"><b>${isRTL ? 'حالة الفاتورة' : 'Invoice status'}</b>${statusFilter === 'all' ? t.all : statusLabel(statusFilter)}</div><div class="filter"><b>${isRTL ? 'الفترة المحددة' : 'Selected period'}</b>${periodLabel}</div></div>
            <div class="cards">${card(isRTL ? 'إجمالي المشتريات' : 'Total purchases', moneyHtml(printTotals.total), 'blue')}${card(isRTL ? 'إجمالي المدفوع' : 'Total paid', moneyHtml(printTotals.paid), 'green')}${card(isRTL ? 'إجمالي المتبقي' : 'Total remaining', moneyHtml(printTotals.remaining), 'red')}${card(isRTL ? 'عدد الفواتير' : 'Invoice count', number(rows.length), 'purple')}</div>
            <h2>${isRTL ? 'تفاصيل الفواتير' : 'Invoice details'}</h2><table><thead><tr><th>#</th><th>${t.invoice}</th><th>${t.supplier}</th><th>${t.product}</th><th>${t.date}</th><th>${t.quantity}</th><th>${t.totalOrder}</th><th>${t.paidCol}</th><th>${t.due}</th></tr></thead><tbody>${rowsHtml}</tbody></table>
            <div class="bottom-summary"><div class="summary-count"><span>${isRTL ? 'إجمالي الفواتير المحددة في التقرير' : 'Report invoice total'}</span><b>${number(rows.length)} ${isRTL ? 'فاتورة' : 'invoices'}</b></div><div class="summary-total"><span>${t.total}</span><b class="summary-money"><span>${currencyLabel}</span><span dir="ltr">${number(printTotals.total)}</span></b></div><div class="summary-paid"><span>${t.paid}</span><b class="summary-money"><span>${currencyLabel}</span><span dir="ltr">${number(printTotals.paid)}</span></b></div><div class="summary-quantity"><span>${isRTL ? 'إجمالي القطع المشتراة' : 'Purchased units'}</span><b>${number(printTotals.quantity)}</b></div></div><div class="report-signatures"><div class="report-signature">${isRTL ? 'توقيع المحاسب المسؤول' : 'Accountant signature'}</div><div class="report-signature">${isRTL ? 'اعتماد مدير المتجر' : 'Store manager approval'}</div></div>
            <script>window.onload=async()=>{if(document.fonts?.ready) await document.fonts.ready;window.print()}</script></body></html>`); win.document.close();
    };
    const statusLabel = value => value === 'paid' ? t.paidStatus : value === 'deferred' || value === 'partial' ? t.partial : t.unpaid;
    const statusClass = value => value === 'paid'
        ? 'bg-emerald-50 text-emerald-600 border-emerald-200 dark:border-emerald-400/40 dark:bg-emerald-400/15 dark:text-emerald-200'
        : value === 'deferred' || value === 'partial'
            ? 'bg-amber-50 text-amber-600 border-amber-200 dark:border-amber-400/40 dark:bg-amber-400/15 dark:text-amber-200'
            : 'bg-rose-50 text-rose-600 border-rose-200 dark:border-rose-400/40 dark:bg-rose-400/15 dark:text-rose-200';
    const shippingRows = shippingExpenses
        .filter(item => item.currency === currency)
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    const shippingTotal = shippingRows.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const cards = [{ label: t.total, value: totals.total, icon: <Package size={17} />, color: 'blue' }, { label: t.paid, value: totals.paid, icon: <Check size={17} />, color: 'emerald' }, { label: t.remaining, value: totals.remaining, icon: <XCircle size={17} />, color: 'rose' }, { label: t.count, value: filtered.length, icon: <FileText size={17} />, color: 'violet', count: true }];

    return <div className="purchase-management-page space-y-5" dir={isRTL ? 'rtl' : 'ltr'}>
        <div className="-mx-8 flex flex-wrap gap-2 rounded-2xl border border-gray-200 bg-white p-2 shadow-sm dark:border-white/10 dark:bg-[#1c1c1e]">
            <button type="button" onClick={() => setActiveView('purchases')} className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-black transition-colors ${activeView === 'purchases' ? 'bg-blue-600 text-white shadow-sm' : 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-white/10 dark:text-gray-300 dark:hover:bg-white/15'}`}><ClipboardList size={17} />{isRTL ? 'فواتير المشتريات' : 'Purchase invoices'}</button>
            <button type="button" onClick={() => setActiveView('shipping')} className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-black transition-colors ${activeView === 'shipping' ? 'bg-red-800 text-white shadow-sm' : 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-white/10 dark:text-gray-300 dark:hover:bg-white/15'}`}><Truck size={17} />{isRTL ? 'الشحن والجمارك' : 'Shipping & customs'}</button>
        </div>
        {activeView === 'shipping' ? <div className="-mx-8 space-y-5">
            <div className="rounded-2xl border border-red-100 bg-white p-5 shadow-sm dark:border-red-500/20 dark:bg-[#1c1c1e]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3"><div className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300"><Truck size={22} /></div><div><h1 className="text-xl font-black text-gray-900 dark:text-white">{isRTL ? 'الشحن والجمارك' : 'Shipping & customs'}</h1><p className="text-[11px] font-bold text-gray-400">{isRTL ? 'سجل مستقل عن فواتير المشتريات لبيانات الشحن والتكاليف والجمارك.' : 'A separate ledger for shipment details, shipping costs and customs.'}</p></div></div>
                    <button type="button" onClick={openShipping} className="inline-flex items-center gap-2 rounded-xl bg-red-800 px-4 py-2.5 text-xs font-black text-white shadow-md shadow-red-900/20 hover:bg-red-900"><Plus size={16} />{isRTL ? 'تسجيل دفعة شحن أو جمارك' : 'Record shipping/customs payment'}</button>
                </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-2xl border border-red-100 bg-gradient-to-br from-red-700 to-red-950 p-5 text-white shadow-sm"><p className="text-xs font-black text-white/80">{isRTL ? 'إجمالي دفعات الشحن والجمارك' : 'Total shipping & customs payments'}</p><strong dir="rtl" className="mt-3 block text-center text-2xl font-black">{formatPrice(shippingTotal, currency)}</strong></div>
                <div className="flex items-center justify-between gap-5 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-[#1c1c1e]"><div><p className="text-xs font-black text-gray-500 dark:text-gray-300">{isRTL ? 'عدد الدفعات المسجلة' : 'Recorded payments'}</p><strong className="mt-3 block text-2xl font-black text-red-700 dark:text-red-300">{shippingRows.length}</strong></div><div className="text-left"><p className="text-xs font-black text-gray-500 dark:text-gray-300">{isRTL ? 'إجمالي مصاريف الشحن والجمارك :' : 'Total shipping & customs expenses:'}</p><strong dir="rtl" className="mt-3 block whitespace-nowrap text-lg font-black text-gray-800 dark:text-white">{formatPrice(shippingTotal, currency)}</strong></div></div>
            </div>
            <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-white/10 dark:bg-[#1c1c1e]"><table className="w-full min-w-[1050px] text-xs"><thead className="bg-red-50 text-red-900 dark:bg-red-500/10 dark:text-red-200"><tr>{[isRTL ? 'اسم الشركة' : 'Company', isRTL ? 'من دولة' : 'From', isRTL ? 'إلى دولة' : 'To', isRTL ? 'التاريخ' : 'Date', isRTL ? 'تكلفة الشحن' : 'Shipping cost', isRTL ? 'تكلفة الجمارك' : 'Customs cost', isRTL ? 'الإجمالي' : 'Total', isRTL ? 'رقم التتبع' : 'Tracking number', isRTL ? 'إجراءات' : 'Actions'].map(label => <th key={label} className="whitespace-nowrap px-3 py-3 text-center font-black">{label}</th>)}</tr></thead><tbody className="divide-y divide-gray-100 dark:divide-white/10">{shippingRows.length === 0 ? <tr><td colSpan="9" className="py-16 text-center font-bold text-gray-400">{isRTL ? 'لا توجد دفعات شحن أو جمارك مسجلة.' : 'No shipping or customs payments recorded.'}</td></tr> : shippingRows.map(item => <tr key={item.id} className="hover:bg-red-50/30 dark:hover:bg-white/5"><td className="px-3 py-3 text-center font-black">{item.company || '---'}</td><td className="px-3 py-3 text-center">{item.originCountry || '---'}</td><td className="px-3 py-3 text-center">{item.destinationCountry || '---'}</td><td className="whitespace-nowrap px-3 py-3 text-center font-mono font-bold" dir="ltr">{item.date || '---'}</td><td className="whitespace-nowrap px-3 py-3 text-center font-black" dir="rtl">{formatPrice(item.shippingCost || 0, item.currency)}</td><td className="whitespace-nowrap px-3 py-3 text-center font-black" dir="rtl">{formatPrice(item.customsCost || 0, item.currency)}</td><td className="whitespace-nowrap px-3 py-3 text-center font-black text-red-700 dark:text-red-300" dir="rtl">{formatPrice(item.amount || 0, item.currency)}</td><td className="px-3 py-3 text-center font-mono" dir="rtl">{item.trackingNumber || '---'}</td><td className="px-3 py-3"><div className="flex items-center justify-center gap-2"><button type="button" onClick={() => openEditShipping(item)} aria-label={isRTL ? 'تعديل السجل' : 'Edit record'} title={isRTL ? 'تعديل' : 'Edit'} className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-blue-600/15 text-blue-700 transition hover:bg-blue-600/25 dark:bg-blue-400/20 dark:text-blue-300 dark:hover:bg-blue-400/30"><Edit3 size={13}/></button><button type="button" onClick={() => deleteShipping(item)} aria-label={isRTL ? 'حذف السجل' : 'Delete record'} title={isRTL ? 'حذف' : 'Delete'} className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-red-600/15 text-red-700 transition hover:bg-red-600/25 dark:bg-red-400/20 dark:text-red-300 dark:hover:bg-red-400/30"><Trash2 size={13}/></button></div></td></tr>)}</tbody></table></div>
        </div> : <>
        <div className="-mx-8 grid grid-cols-2 lg:grid-cols-4 gap-3">
            {cards.map(card => <div key={card.label} className="flex items-start justify-between rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-white/10 dark:bg-[#1c1c1e]"><div><p className="mb-2 text-[11px] font-black text-gray-500 dark:text-slate-300">{card.label}</p><p className={`text-xl font-black ${(card.color === 'emerald' || card.color === 'rose') ? 'mt-2 ' : ''}${card.color === 'emerald' ? 'text-emerald-500 dark:text-emerald-600' : card.color === 'rose' ? 'text-red-600 dark:text-red-600' : card.color === 'violet' ? 'text-violet-600 dark:text-violet-300' : 'text-gray-800 dark:text-white'}`}>{card.count ? card.value : money(card.value)}</p>{card.count && <span className="text-[10px] font-bold text-gray-400 dark:text-slate-300">{t.invoices}</span>}</div><div className={`flex h-9 w-9 items-center justify-center rounded-xl ${card.color === 'emerald' ? 'bg-emerald-50 text-emerald-500 dark:bg-emerald-400/15 dark:text-emerald-300' : card.color === 'rose' ? 'bg-rose-50 text-rose-500 dark:bg-rose-400/15 dark:text-rose-300' : card.color === 'violet' ? 'bg-violet-50 text-violet-500 dark:bg-violet-400/15 dark:text-violet-300' : 'bg-blue-50 text-blue-500 dark:bg-blue-400/15 dark:text-blue-300'}`}>{card.icon}</div></div>)}
        </div>
        <div className="-mx-8 bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="p-4 md:p-5 border-b border-gray-100 flex flex-col md:flex-row gap-4 items-start md:items-center justify-between"><div className="flex items-center gap-3"><div className="w-11 h-11 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center"><ClipboardList size={22}/></div><div><h1 className="text-xl font-black text-gray-900">{t.title}</h1><p className="text-[11px] font-bold text-gray-400">{t.subtitle}</p></div></div><div className="flex gap-2 w-full md:w-auto"><button onClick={openAdd} className="inline-flex items-center justify-center gap-1.5 rounded-full bg-blue-600 text-white px-3 py-2 text-xs font-black shadow-md shadow-blue-500/20 hover:bg-blue-700"><Plus size={15}/>{t.add}</button><button onClick={openReport} className="flex-1 md:flex-none inline-flex items-center justify-center gap-2 rounded-xl bg-gray-100 dark:bg-white/10 text-gray-700 dark:text-gray-200 px-4 py-2.5 text-sm font-black hover:bg-gray-200 dark:hover:bg-white/15"><Printer size={16}/>{t.report}</button></div></div>
            <div className="border-b border-gray-100 px-4 py-3">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                    <div className="relative min-w-0 w-full lg:w-[360px] lg:flex-none"><Search size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-gray-400"/><input value={search} onChange={e => setSearch(e.target.value)} placeholder={t.search} className="h-9 w-full rounded-xl border border-gray-200 bg-gray-50 py-2 pr-9 pl-3 text-xs font-bold outline-none placeholder:text-gray-400 focus:border-blue-400"/></div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1 rounded-xl bg-gray-100 p-1">{[['all', t.all], ['paid', t.paidStatus], ['deferred', t.partial], ['pending', t.unpaid]].map(([key, label]) => <button key={key} onClick={() => setStatusFilter(key)} className={`rounded-lg px-3 py-1.5 text-xs font-black transition-colors ${statusFilter === key ? 'bg-blue-600 text-white shadow-sm hover:bg-blue-600' : 'text-gray-600 hover:bg-white'}`}>{label}</button>)}</div>
                    <div className="flex shrink-0 items-center gap-2"><span className="text-[11px] font-black text-gray-500">{t.period}:</span><select value={period} onChange={e => handlePeriodChange(e.target.value)} className="h-9 min-w-[92px] rounded-xl border border-gray-200 bg-white px-3 text-xs font-black text-gray-700 outline-none focus:border-blue-400"><option value="all">{t.all}</option><option value="this_week">{t.thisWeek}</option><option value="this_month">{t.thisMonth}</option><option value="this_year">{t.thisYear}</option></select></div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2"><label className="flex h-9 items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-2.5 text-[10px] font-black text-gray-500"><span>{isRTL ? 'من' : 'From'}</span><input lang="en-US" dir="ltr" type="text" inputMode="numeric" placeholder="YYYY-MM-DD" value={startDate} onChange={e => setStartDate(e.target.value)} className="w-[112px] bg-transparent text-center font-mono text-[10px] font-bold text-gray-700 outline-none"/></label><label className="flex h-9 items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-2.5 text-[10px] font-black text-gray-500"><span>{isRTL ? 'إلى' : 'To'}</span><input lang="en-US" dir="ltr" type="text" inputMode="numeric" placeholder="YYYY-MM-DD" value={endDate} onChange={e => setEndDate(e.target.value)} className="w-[112px] bg-transparent text-center font-mono text-[10px] font-bold text-gray-700 outline-none"/></label></div>
                </div>
            </div>
            <div className="overflow-x-auto"><table className="w-full min-w-[1200px] table-fixed text-[13px]"><colgroup><col style={{ width: '110px' }}/><col style={{ width: '120px' }}/><col style={{ width: '210px' }}/><col style={{ width: '55px' }}/><col style={{ width: '105px' }}/><col style={{ width: '90px' }}/><col style={{ width: '110px' }}/><col style={{ width: '110px' }}/><col style={{ width: '120px' }}/><col style={{ width: '80px' }}/><col style={{ width: '110px' }}/></colgroup><thead className="bg-gray-50 text-gray-500 font-black"><tr>{[t.invoice, t.supplier, t.product, t.quantity, (isRTL ? 'طريقة الدفع' : 'Payment method'), t.date, t.paidCol, t.due, t.totalOrder, t.status, t.actions].map((label, index) => <th key={label} className="px-3 py-3 text-center whitespace-nowrap"><span className={index === 0 ? 'inline-block -translate-x-1' : index === 1 ? 'inline-block translate-x-1' : index === 2 ? 'inline-block translate-x-9' : index === 3 ? 'inline-block translate-x-12' : index === 4 ? 'inline-block translate-x-10' : index === 5 ? 'inline-block translate-x-9' : index === 6 ? 'inline-block translate-x-11' : index === 7 ? 'inline-block translate-x-6' : index === 8 ? 'inline-block translate-x-2' : ''}>{label}</span></th>)}</tr></thead><tbody className="divide-y divide-gray-100">{filtered.length === 0 ? <tr><td colSpan="11" className="py-16 text-center text-gray-400 font-bold">{t.noData}</td></tr> : filtered.map(item => { const state = statusOf(item); const paymentTone = item.paymentMethod === 'bank' ? 'border-cyan-200 bg-cyan-50 text-cyan-600 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-300' : item.paymentMethod === 'wallet' ? 'border-purple-200 bg-purple-50 text-purple-600 dark:border-purple-500/30 dark:bg-purple-500/10 dark:text-purple-300' : 'border-emerald-200 bg-emerald-50 text-emerald-600 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'; return <tr key={item.id} className="bg-white dark:bg-[#1c1c1e] hover:bg-blue-50/30 dark:hover:bg-white/5"><td className="whitespace-nowrap px-3 py-3 text-center font-mono font-black text-blue-600 -translate-x-1">{item.invoiceNumber || '---'}</td><td className="whitespace-nowrap px-3 py-3 text-center font-black text-gray-700 dark:text-gray-200 translate-x-1">{item.supplierName || '---'}</td><td className="whitespace-nowrap px-3 py-3 text-center font-bold text-gray-700 dark:text-gray-200 translate-x-9"><div className="flex flex-col items-center space-y-1 whitespace-nowrap leading-5">{getInvoiceItems(item).map((line, itemIndex) => <p key={`${line.productName}-${itemIndex}`} className="m-0 text-center">{line.productName || '---'}</p>)}</div></td><td className="px-3 py-3 text-center font-black translate-x-11">{number(item.quantity)}</td><td className="whitespace-nowrap px-3 py-3 text-center translate-x-10"><span className={`inline-flex rounded-full border px-2.5 py-1 text-[10px] font-black ${paymentTone}`}>{paymentMethodLabel(item.paymentMethod)}</span></td><td className="whitespace-nowrap px-3 py-3 text-center font-mono text-gray-500 dark:text-gray-300 translate-x-9">{item.date || '---'}</td><td className="whitespace-nowrap px-3 py-3 text-center font-black text-emerald-600 translate-x-11">{money(paidOf(item))}</td><td className="min-w-[135px] whitespace-nowrap px-3 py-3 text-center font-black text-rose-500 translate-x-6">{money(remainingOf(item))}</td><td className="whitespace-nowrap px-3 py-3 text-center font-black translate-x-2">{money(item.total)}</td><td className="px-3 py-3 text-center"><span className={`inline-flex whitespace-nowrap px-2.5 py-1 rounded-full border text-[10px] font-black ${statusClass(state)}`}>{statusLabel(state)}</span></td><td className="px-3 py-3"><div className="flex justify-center gap-1.5"><button onClick={() => openInvoicePreview(item)} title={t.print} className="w-8 h-8 rounded-lg bg-gray-100 text-gray-600 flex items-center justify-center hover:bg-gray-200"><Printer size={14}/></button><button onClick={() => openEdit(item)} title={t.formTitleEdit} className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center hover:bg-blue-100"><Edit3 size={14}/></button><button onClick={() => remove(item)} title={isRTL ? 'حذف' : 'Delete'} className="w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center hover:bg-rose-100 dark:hover:bg-rose-500/20"><Trash2 size={14}/></button></div></td></tr>; })}</tbody><tfoot className="bg-gray-50 border-t border-gray-200"><tr><td colSpan="3" className="px-3 py-3 font-black text-gray-700">{t.subtotal} ({number(filtered.length)} {isRTL ? 'فواتير' : 'invoices'})</td><td className="whitespace-nowrap px-3 py-3 text-center font-black text-blue-600 translate-x-11">{number(totals.quantity)}</td><td></td><td></td><td className="whitespace-nowrap px-3 py-3 text-center font-black text-emerald-600 translate-x-11">{money(totals.paid)}</td><td className="whitespace-nowrap px-3 py-3 text-center font-black text-rose-500 translate-x-6">{money(totals.remaining)}</td><td className="whitespace-nowrap px-3 py-3 text-center font-black text-blue-600 translate-x-2">{money(totals.total)}</td><td colSpan="2"></td></tr></tfoot></table></div>
        </div>
        </>}
        {invoicePreview && <div className="fixed inset-0 z-[110] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-3 md:p-6">
            <div className="w-full max-w-2xl max-h-[96vh] overflow-y-auto bg-gray-100 dark:bg-[#202124] rounded-2xl shadow-2xl">
                <div className="no-print sticky top-0 z-10 h-16 px-5 bg-white dark:bg-[#242528] border-b border-gray-200 dark:border-white/10 flex items-center justify-between"><div className="flex items-center gap-3"><span className="text-xs font-mono font-black text-gray-700 dark:text-white">{invoicePreview.invoiceNumber || '---'}</span><span className="rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200 px-3 py-1 text-[10px] font-black">{isRTL ? 'فاتورة مشتريات' : 'Purchase Invoice'} ({statusLabel(statusOf(invoicePreview))})</span></div><button onClick={() => setInvoicePreview(null)} className="w-9 h-9 rounded-xl text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10 flex items-center justify-center"><X size={18}/></button></div>
                <div className="p-4 md:p-7">
                    <div className="rounded-xl border-t-[7px] border-emerald-500 bg-white p-5 text-gray-900 shadow-sm md:p-7" dir={isRTL ? 'rtl' : 'ltr'}>
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between border-b border-gray-200 pb-5">
                            <div className="flex items-center gap-3"><img src={generalSettings?.invoiceLogo || '/admin-new-icon.png'} className="h-14 w-14 rounded-lg object-cover"/><div><h2 className="text-xl font-black">{generalSettings?.storeName || (isRTL ? 'متجر ميلانو' : 'Milano Store')}</h2>{generalSettings?.storeAddress && <p className="text-[10px] font-bold text-gray-500">{generalSettings.storeAddress}</p>}{generalSettings?.phoneNumber && <p dir="ltr" style={{ direction: 'ltr', textAlign: 'right' }} className="text-right text-[10px] font-bold text-gray-500">{generalSettings.phoneNumber}</p>}<p className="text-[10px] font-bold text-gray-500">{isRTL ? 'نظام إدارة المخزون والمشتريات' : 'Inventory and purchases management system'}</p></div></div>
                            <div className="min-w-0 text-right"><span className="inline-flex rounded-full border border-emerald-400 bg-emerald-50 px-3 py-1 text-[10px] font-black text-emerald-700">{isRTL ? 'فاتورة مشتريات رسمية' : 'Official Purchase Invoice'}</span><p className="mt-2 text-[10px] font-bold text-gray-500">{isRTL ? 'رقم الفاتورة:' : 'Invoice no.:'} <b dir="ltr" className="font-mono text-gray-800">{invoicePreview.invoiceNumber || '---'}</b></p><p className="mt-1 text-[10px] font-bold text-gray-500">{isRTL ? 'تاريخ الفاتورة:' : 'Invoice date:'} <b dir="ltr" className="font-mono text-gray-800">{dateInput(invoicePreview.date || '') || '---'}</b></p><p className="mt-1 text-[10px] font-bold text-gray-500">{isRTL ? 'الحالة:' : 'Status:'} <b className={invoiceStatusTextClass(statusOf(invoicePreview))}>{statusLabel(statusOf(invoicePreview))}</b></p></div>
                        </div>
                        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-5 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3.5">
                            <div><p className="text-[10px] font-bold text-gray-400">{isRTL ? 'بيانات المورد:' : 'Supplier details:'}</p><p className="mt-2 text-xs font-bold text-gray-800"><span className="text-gray-500">{isRTL ? 'الاسم:' : 'Name:'}</span> {invoicePreview.supplierName || '---'}</p><p className="mt-1 text-xs font-bold text-gray-800"><span className="text-gray-500">{isRTL ? 'الرقم:' : 'Phone:'}</span> <span dir="ltr">{toEnglishDigits(invoicePreview.supplierPhone || '---')}</span></p></div>
                            <div className="text-center"><p className="text-[10px] font-bold text-gray-400">{isRTL ? 'طريقة الدفع والحساب:' : 'Payment method and account:'}</p><p className="mt-2 text-sm font-black text-gray-800">{paymentMethodLabel(invoicePreview.paymentMethod)}</p><p className="mt-1 text-[10px] font-bold text-gray-500">{paymentAccountLabel(invoicePreview.paymentMethod)}</p></div>
                        </div>
                        <div className="mt-5 overflow-x-auto rounded-lg border border-gray-200"><table ref={invoiceTableRef} className="w-full text-[8px]"><thead className="bg-gray-100"><tr>{['#', t.product, t.quantity, isRTL ? 'سعر القطعة' : 'Unit price', t.totalOrder].map((label, index) => <th key={label} className="px-2 py-2 text-center font-black">{index === 1 ? <span data-purchase-product-heading style={{ display: 'inline-block', position: 'relative' }}>{label}</span> : label}</th>)}</tr></thead><tbody>{getInvoiceItems(invoicePreview).map((line, index) => <tr key={`${line.productName}-${index}`}><td className="px-2 py-3 text-center">{number(index + 1)}</td><td className="px-2 py-3 text-right font-bold">{line.productName || '---'}</td><td className="px-2 py-3 text-center font-bold">{number(line.quantity)}</td><td className="px-2 py-3 text-center">{money(line.unitCost)}</td><td className="px-2 py-3 text-center font-black">{money(Number(line.quantity || 0) * Number(line.unitCost || 0))}</td></tr>)}</tbody></table></div>
                        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between"><div className="mt-5 text-xs font-black"><div>{isRTL ? 'إجمالي الأصناف:' : 'Items total:'} <span className="rounded-full bg-gray-200 px-2 py-1">{number(getInvoiceItems(invoicePreview).reduce((sum, line) => sum + Number(line.quantity || 0), 0))} {isRTL ? 'قطعة' : 'units'}</span></div><div className="mt-[72px] text-right"><div>{isRTL ? 'الملاحظات:' : 'Notes:'}</div><div className="mt-1.5 min-h-8 whitespace-pre-wrap text-[10px] font-bold leading-5 text-gray-500">{invoicePreview.notes || '---'}</div></div></div><div className="mt-5 w-full sm:w-[62%] space-y-1.5 text-xs"><div className="flex justify-between rounded-lg bg-gray-50 p-2.5 font-black"><span>{isRTL ? 'إجمالي الطلب:' : 'Order total:'}</span><b>{money(invoicePreview.total)}</b></div><div className="flex justify-between rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 font-black text-emerald-700"><span>{isRTL ? 'المبلغ المدفوع:' : 'Paid amount:'}</span><b>{money(paidOf(invoicePreview))}</b></div><div className="flex justify-between rounded-lg border border-rose-200 bg-rose-50 p-2.5 font-black text-rose-600"><span>{isRTL ? 'المبلغ المتبقي:' : 'Remaining amount:'}</span><b>{money(remainingOf(invoicePreview))}</b></div></div></div>
                        <div className="mt-6 flex flex-col gap-5 sm:flex-row sm:justify-between border-t border-gray-200 pt-6 text-center text-[10px] font-bold"><div>{isRTL ? 'مدير المستودع أو المحاسب' : 'Warehouse manager or accountant'}<div className="mt-7 w-28 border-b-2 border-emerald-500"></div><div className="mt-2">{isRTL ? 'متجر ميلانو' : 'Milano Store'}</div></div><div>{isRTL ? 'توقيع وختم المورد' : 'Supplier signature and stamp'}<div className="mt-7 w-28 border-b-2 border-emerald-500"></div><div className="mt-2">{invoicePreview.supplierName || '---'}</div></div></div>
                    </div>
                </div>
                <div className="no-print px-5 py-3 flex items-center justify-between bg-white dark:bg-[#242528] border-t border-gray-200 dark:border-white/10"><button onClick={() => setInvoicePreview(null)} className="px-4 py-2 rounded-xl bg-gray-100 dark:bg-white/10 text-gray-600 dark:text-gray-200 text-xs font-black">{t.close}</button><button onClick={() => printPurchaseInvoice(invoicePreview)} className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black shadow-lg shadow-blue-500/20"><Printer size={14}/>{isRTL ? 'طباعة الفاتورة' : 'Print Invoice'}</button></div>
            </div>
        </div>}
        {reportOpen && <div className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-3 md:p-6">
            <div className="w-full max-w-5xl max-h-[96vh] overflow-y-auto bg-gray-100 dark:bg-[#202124] rounded-2xl shadow-2xl">
                <div className="no-print sticky top-0 z-10 h-16 px-5 bg-white dark:bg-[#242528] border-b border-gray-200 dark:border-white/10 flex items-center justify-between">
                    <div className="flex items-center gap-3"><Printer size={17} className="text-blue-500"/><span className="font-black text-sm text-gray-800 dark:text-white">{isRTL ? 'تقرير فواتير المشتريات الفاتورة' : 'Purchase Invoices Report'}</span></div>
                    <div className="flex items-center gap-2"><button onClick={() => setReportOpen(false)} className="w-9 h-9 rounded-xl text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10 flex items-center justify-center"><X size={18}/></button></div>
                </div>
                <div className="p-4 md:p-7">
                    <div className="bg-white text-gray-900 rounded-2xl shadow-sm border border-gray-200 p-5 md:p-7" dir={isRTL ? 'rtl' : 'ltr'}>
                        <div className="flex items-start justify-between border-b border-gray-200 pb-5"><div><h2 className="text-xl md:text-2xl font-black">{generalSettings?.storeName || (isRTL ? 'متجر ميلانو للرياضة' : 'Milano Sports Store')}</h2>{generalSettings?.storeAddress && <p className="text-[11px] text-gray-500 font-bold mt-1">{generalSettings.storeAddress}</p>}{generalSettings?.phoneNumber && <p dir="ltr" style={{ direction: 'ltr', textAlign: 'right' }} className="text-right text-[11px] text-gray-500 font-bold">{generalSettings.phoneNumber}</p>}<p className="text-[11px] text-gray-500 font-bold mt-1">{isRTL ? 'نظام إدارة المخزون والمشتريات' : 'Inventory and purchases management system'}</p></div><div className="text-left"><span className="inline-flex rounded-full bg-gray-100 px-3 py-1 text-[10px] font-black text-gray-600">{isRTL ? 'تقرير رسمي معتمد' : 'Official Report'}</span><p className="text-[10px] text-gray-400 mt-3">{new Date().toLocaleDateString()}</p></div></div>
                        <div className="py-5 border-b border-gray-200"><h1 className="text-center text-xl font-black">{isRTL ? 'تقرير فواتير المشتريات الفاتورة' : 'Purchase Invoices Report'}</h1><div className="mt-2 flex flex-wrap justify-center gap-x-5 gap-y-1 text-[10px] text-gray-500 font-bold"><span>{isRTL ? 'تاريخ التقرير:' : 'Report date:'} {new Date().toLocaleDateString()}</span><span>{isRTL ? 'الفترة المحددة:' : 'Selected period:'} {period === 'all' ? t.all : period === 'this_month' ? t.thisMonth : period === 'this_week' ? t.thisWeek : period === 'this_year' ? t.thisYear : t.custom}</span><span>{t.count}: {filtered.length}</span></div></div>
                        <div className="overflow-hidden rounded-xl border border-gray-200 mt-5"><table className="w-full text-[9px] md:text-[10px]"><thead className="bg-gray-100"><tr>{[t.invoice, t.supplier, t.product, t.quantity, t.totalOrder, t.paidCol, t.due, t.status, t.date].map(label => <th key={label} className="px-2 py-2 text-center font-black whitespace-nowrap">{label}</th>)}</tr></thead><tbody className="divide-y divide-gray-200">{filtered.map(item => { const state = statusOf(item); return <tr key={item.id}><td className="px-2 py-2 text-center font-mono font-bold">{item.invoiceNumber || '---'}</td><td className="px-2 py-2 text-center font-bold">{item.supplierName || '---'}</td><td className="px-2 py-2 text-center">{item.productName || '---'}</td><td className="px-2 py-2 text-center font-bold">{number(item.quantity)}</td><td className="px-2 py-2 text-center font-bold">{money(item.total)}</td><td className="px-2 py-2 text-center font-bold text-emerald-600">{money(paidOf(item))}</td><td className="px-2 py-2 text-center font-bold text-rose-500">{money(remainingOf(item))}</td><td className="px-2 py-2 text-center"><span className={`rounded-full border px-2 py-0.5 text-[9px] font-black ${statusClass(state)}`}>{statusLabel(state)}</span></td><td className="px-2 py-2 text-center font-mono">{item.date || '---'}</td></tr>})}</tbody></table></div>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4 rounded-xl border border-gray-200 bg-gray-50 p-4 text-center"><div><p className="text-[10px] text-gray-500 font-bold">{t.total}</p><strong className="text-sm font-black text-blue-600">{money(totals.total)}</strong></div><div><p className="text-[10px] text-emerald-600 font-bold">{t.paid}</p><strong className="text-sm font-black text-emerald-600">{money(totals.paid)}</strong></div><div><p className="text-[10px] text-rose-500 font-bold">{t.remaining}</p><strong className="text-sm font-black text-rose-600">{money(totals.remaining)}</strong></div><div><p className="text-[10px] text-gray-500 font-bold">{isRTL ? 'إجمالي القطع المشتراة' : 'Total purchased units'}</p><strong className="text-sm font-black">{totals.quantity.toLocaleString('en-US')}</strong></div></div>
                        <div className="mt-6 pt-5 border-t border-gray-200 flex justify-between text-[10px] text-gray-500 font-bold"><span>{isRTL ? 'توقيع المحاسب المسؤول' : 'Accountant signature'}<span className="block mt-5 w-28 border-b border-gray-400"></span></span><span>{isRTL ? 'اعتماد مدير المتجر' : 'Store manager approval'}<span className="block mt-5 w-28 border-b border-gray-400"></span></span></div>
                    </div>
                </div>
                <div className="no-print px-5 py-3 flex items-center justify-between bg-white dark:bg-[#242528] border-t border-gray-200 dark:border-white/10"><span className="text-[10px] text-gray-400 font-bold">{isRTL ? 'التقرير جاهز للطباعة والتصدير' : 'Report ready to print and export'}</span><div className="flex gap-2"><button onClick={() => setReportOpen(false)} className="px-4 py-2 rounded-xl bg-gray-100 dark:bg-white/10 text-gray-600 dark:text-gray-200 text-xs font-black">{t.close}</button><button onClick={() => print()} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-black"><Printer size={14}/>{isRTL ? 'طباعة التقرير' : 'Print Report'}</button></div></div>
            </div>
        </div>}
        <style>{`
            .purchase-management-page { font-family: 'Cairo', system-ui, sans-serif; font-weight: 900; -webkit-font-smoothing: antialiased; }
            .purchase-management-page table th, .purchase-management-page table td { font-size: 13px; line-height: 1.55; }
            .purchase-management-page table th { font-weight: 900; }
            .purchase-management-page table td { font-weight: 900; }
            .dark .purchase-invoice-modal { background: #1c1c1e !important; color: #f9fafb !important; }
            .dark .purchase-invoice-modal .purchase-modal-header { background: #1c1c1e !important; border-color: rgba(255,255,255,.1) !important; }
            .dark .purchase-invoice-modal input,
            .dark .purchase-invoice-modal select,
            .dark .purchase-invoice-modal textarea { background: #0d0d0e !important; color: #f9fafb !important; border-color: rgba(255,255,255,.12) !important; }
            .dark .purchase-invoice-modal .purchase-items-section { background: #242528 !important; border-color: rgba(255,255,255,.1) !important; }
            .dark .purchase-invoice-modal .purchase-items-table { background: #1c1c1e !important; border-color: rgba(255,255,255,.1) !important; }
            .dark .purchase-invoice-modal .purchase-items-table thead { background: #111827 !important; color: #f9fafb !important; }
            .dark .purchase-invoice-modal .purchase-totals > div { background: #242528 !important; border-color: rgba(255,255,255,.12) !important; }
            .dark .purchase-invoice-modal .purchase-totals > div:nth-child(2) { background: rgba(244,63,94,.12) !important; border-color: rgba(244,63,94,.45) !important; }
            .dark .purchase-invoice-modal .purchase-paid-input { background: transparent !important; background-color: transparent !important; box-shadow: none !important; }
            .dark .purchase-invoice-modal .purchase-product-picker { background: #1c1c1e !important; border-color: rgba(255,255,255,.12) !important; color: #f9fafb !important; }
            .dark .purchase-invoice-modal .purchase-product-picker .text-gray-800 { color: #f9fafb !important; }
            .dark .purchase-invoice-modal .purchase-product-picker .divide-y > * { border-color: rgba(255,255,255,.1) !important; }
            .dark .purchase-invoice-modal .purchase-product-picker button:hover { background: rgba(255,255,255,.08) !important; }
            .dark .purchase-invoice-modal .text-gray-700,
            .dark .purchase-invoice-modal .text-gray-800,
            .dark .purchase-invoice-modal .text-gray-900,
            .dark .purchase-invoice-modal .text-gray-600 { color: #e5e7eb !important; }
            .dark .purchase-invoice-modal .bg-gray-50,
            .dark .purchase-invoice-modal .bg-gray-100 { background: rgba(255,255,255,.08) !important; }
        `}</style>
        {shippingModalOpen && <div className="fixed inset-0 z-[125] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-3 md:p-6">
            <div className="w-full max-w-3xl max-h-[94vh] overflow-y-auto rounded-[28px] bg-white shadow-2xl dark:bg-[#1c1c1e]" dir={isRTL ? 'rtl' : 'ltr'}>
                <div className="sticky top-0 z-10 flex items-center justify-between border-b border-gray-200 bg-white px-5 py-4 dark:border-white/10 dark:bg-[#242528]"><div className="flex items-center gap-3"><div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-100 text-red-700"><Truck size={23}/></div><div><h2 className="text-base font-black text-gray-900 dark:text-white">{editingShippingId ? (isRTL ? 'تعديل دفعة شحن أو جمارك' : 'Edit shipping or customs payment') : (isRTL ? 'تسجيل دفعة شحن أو جمارك' : 'Record shipping or customs payment')}</h2><p className="mt-1 text-[10px] font-bold text-gray-400">{isRTL ? 'تسجيل تفاصيل الشحنة ومصاريفها في سجل الشحن والجمارك' : 'Record shipment details and costs in the shipping ledger'}</p></div></div><button type="button" onClick={() => { setShippingModalOpen(false); setEditingShippingId(null); }} className="flex h-9 w-9 items-center justify-center rounded-xl bg-red-50 text-red-600 hover:bg-red-100"><X size={18}/></button></div>
                <form onSubmit={saveShipping} className="space-y-5 p-5 md:p-7">
                    <div className="rounded-2xl border border-red-100 bg-red-50/60 p-4 dark:border-red-500/20 dark:bg-red-500/10"><div className="mb-3 flex items-center gap-2 text-sm font-black text-red-800 dark:text-red-200"><Truck size={17}/>{isRTL ? 'بيانات مسار الشحنة' : 'Shipment route'}</div><div className="grid gap-4 md:grid-cols-2"><label className="space-y-1.5"><span className="text-[11px] font-black text-gray-700 dark:text-gray-200">{isRTL ? 'الدولة التي شُحنت منها البضاعة' : 'Origin country'} <span className="text-[15px] font-black leading-none text-red-600">*</span></span><input required maxLength={100} value={shippingForm.originCountry} onChange={e => setShippingForm({...shippingForm, originCountry:e.target.value})} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-sm font-bold outline-none focus:border-red-500" placeholder={isRTL ? 'مثال: الصين' : 'e.g. China'}/></label><label className="space-y-1.5"><span className="text-[11px] font-black text-gray-700 dark:text-gray-200">{isRTL ? 'الدولة التي يتم تسليم البضاعة إليها' : 'Destination country'} <span className="text-[15px] font-black leading-none text-red-600">*</span></span><input required maxLength={100} value={shippingForm.destinationCountry} onChange={e => setShippingForm({...shippingForm, destinationCountry:e.target.value})} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-sm font-bold outline-none focus:border-red-500" placeholder={isRTL ? 'مثال: اليمن' : 'e.g. Yemen'}/></label></div></div>
                    <div className="grid gap-4 md:grid-cols-2"><label className="space-y-1.5"><span className="text-[11px] font-black text-gray-700 dark:text-gray-200">{isRTL ? 'تكلفة الشحن' : 'Shipping cost'} <span className="text-[15px] font-black leading-none text-red-600">*</span></span><input required inputMode="decimal" type="text" dir="ltr" value={shippingForm.shippingCost} onChange={e => setShippingForm({...shippingForm, shippingCost:groupedNumericInput(e.target.value)})} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-right text-sm font-mono font-black outline-none focus:border-red-500"/></label><label className="space-y-1.5"><span className="text-[11px] font-black text-gray-700 dark:text-gray-200">{isRTL ? 'تكلفة الجمارك' : 'Customs cost'} <span className="text-[15px] font-black leading-none text-red-600">*</span></span><input required inputMode="decimal" type="text" dir="ltr" value={shippingForm.customsCost} onChange={e => setShippingForm({...shippingForm, customsCost:groupedNumericInput(e.target.value)})} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-right text-sm font-mono font-black outline-none focus:border-red-500"/></label><label className="space-y-1.5"><span className="text-[11px] font-black text-gray-700 dark:text-gray-200">{isRTL ? 'اسم شركة الشحن أو الجمارك' : 'Shipping or customs company name'} <span className="text-[15px] font-black leading-none text-red-600">*</span></span><input required maxLength={150} value={shippingForm.company} onChange={e => setShippingForm({...shippingForm, company:e.target.value})} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-sm font-bold outline-none focus:border-red-500"/></label><label className="space-y-1.5"><span className="text-[11px] font-black text-gray-700 dark:text-gray-200">{isRTL ? 'رقم التتبع أو الشحنة' : 'Tracking / shipment number'}</span><input maxLength={150} dir="rtl" value={shippingForm.trackingNumber} onChange={e => setShippingForm({...shippingForm, trackingNumber:e.target.value})} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-right text-sm font-mono font-bold outline-none focus:border-red-500"/></label><label className="space-y-1.5"><span className="text-[11px] font-black text-gray-700 dark:text-gray-200">{isRTL ? 'تاريخ الشحنة / الدفع' : 'Shipment / payment date'}</span><input type="text" inputMode="numeric" dir="ltr" pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}" placeholder="YYYY-MM-DD" maxLength={10} value={shippingForm.date} onChange={e => setShippingForm({...shippingForm, date:dateInput(e.target.value)})} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-right text-sm font-mono font-bold outline-none focus:border-red-500"/></label><label className="space-y-1.5"><span className="text-[11px] font-black text-gray-700 dark:text-gray-200">{isRTL ? 'العملة' : 'Currency'} <span className="text-[15px] font-black leading-none text-red-600">*</span></span><select value={shippingForm.currency} onChange={e => setShippingForm({...shippingForm, currency:e.target.value})} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-sm font-black outline-none focus:border-red-500"><option value="YER">ريال يمني (YER)</option><option value="SAR">ريال سعودي (SAR)</option><option value="AED">درهم إماراتي (AED)</option><option value="USD">دولار أمريكي (USD)</option></select></label></div>
                    <label className="block space-y-1.5"><span className="text-[11px] font-black text-gray-700 dark:text-gray-200">{isRTL ? 'ملاحظات وباقي بيانات الشحن' : 'Notes and additional shipment details'}</span><textarea maxLength={1000} rows="3" value={shippingForm.notes} onChange={e => setShippingForm({...shippingForm, notes:e.target.value})} className="w-full resize-none rounded-xl border border-gray-300 bg-white px-3 py-3 text-sm font-bold outline-none focus:border-red-500"/></label>
                    <div className="flex items-center justify-between gap-3 border-t border-gray-100 pt-4 dark:border-white/10"><p className="text-[11px] font-bold text-gray-500">{isRTL ? 'سيُحفظ الإجمالي كمجموع تكلفة الشحن والجمارك.' : 'The ledger total will equal shipping cost plus customs cost.'}</p><div className="flex gap-2"><button type="button" onClick={() => { setShippingModalOpen(false); setEditingShippingId(null); }} className="rounded-xl bg-gray-100 px-5 py-3 text-xs font-black text-gray-600">{t.cancel}</button><button disabled={shippingSaving} className="inline-flex items-center gap-2 rounded-xl bg-red-800 px-5 py-3 text-xs font-black text-white shadow-lg shadow-red-900/20 hover:bg-red-900 disabled:opacity-50"><Truck size={15}/>{shippingSaving ? '...' : (editingShippingId ? (isRTL ? 'حفظ التعديل' : 'Save changes') : (isRTL ? 'حفظ دفعة الشحن' : 'Save payment'))}</button></div></div>
                </form>
            </div>
        </div>}
        {modalOpen && <div className="fixed inset-0 z-[120] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-3 md:p-5">
            <div className="purchase-invoice-modal w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-[30px] bg-white shadow-2xl" dir={isRTL ? 'rtl' : 'ltr'}>
                <div className="purchase-modal-header sticky top-0 z-10 flex items-center justify-between rounded-t-[30px] border-b border-gray-100 bg-white px-5 py-3">
                    <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center"><ClipboardList size={18}/></div>
                    <div className="text-center"><h2 className="text-base font-black text-gray-900">{editingId ? t.formTitleEdit : (isRTL ? 'إضافة فاتورة شراء جديدة' : 'Add New Purchase Invoice')}</h2><p className="text-[10px] font-bold text-gray-400">{isRTL ? 'تسجيل فاتورة شراء جديدة وإضافة المنتجات للمخزون' : 'Record a new purchase invoice and add products to inventory'}</p></div>
                    <button type="button" onClick={() => setModalOpen(false)} aria-label={isRTL ? 'إغلاق' : 'Close'} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-600 transition-colors hover:bg-red-100 hover:text-red-700"><X size={18} strokeWidth={2.25}/></button>
                </div>
                <form onSubmit={save} className="p-4 md:p-5 space-y-4">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                        <label className="flex flex-col gap-1.5"><span className="h-[17px] text-center text-[11px] font-black leading-[17px] text-gray-700">{t.invoice} <span className="text-rose-500">*</span></span><input lang="en" dir="ltr" required value={form.invoiceNumber} onChange={e => setForm({ ...form, invoiceNumber: e.target.value })} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-center text-xs font-black text-gray-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"/></label>
                        <label className="flex flex-col gap-1.5"><span className="h-[17px] text-center text-[11px] font-black leading-[17px] text-gray-700">{t.date} <span className="text-rose-500">*</span></span><div className="relative"><CalendarDays size={15} className="absolute right-3 top-3 text-gray-500 pointer-events-none"/><input lang="en" dir="ltr" required type="text" inputMode="numeric" pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}" placeholder="YYYY-MM-DD" value={form.date} onChange={e => setForm({ ...form, date: dateInput(e.target.value) })} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-9 py-2 text-center font-mono text-xs font-black text-gray-800 outline-none placeholder:text-gray-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100"/></div></label>
                        <label className="flex flex-col gap-1.5"><span className="h-[17px] text-center text-[11px] font-black leading-[17px] text-gray-700">{t.supplier} <span className="text-rose-500">*</span></span><input required value={form.supplierName} onChange={e => setForm({ ...form, supplierName: e.target.value })} placeholder={isRTL ? 'تاجر بواتي' : 'Supplier company'} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-center text-xs font-bold text-gray-800 outline-none placeholder:text-gray-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100"/></label>
                        <label className="flex flex-col gap-1.5"><span className="h-[17px] text-center text-[11px] font-black leading-[17px] text-gray-700">{isRTL ? 'هاتف المورد' : 'Supplier phone'} <span className="text-rose-500">*</span></span><input lang="en-US" dir="ltr" required value={form.supplierPhone} onChange={e => setForm({ ...form, supplierPhone: e.target.value })} placeholder="771234567" className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-center text-xs font-bold text-gray-800 outline-none placeholder:text-gray-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100"/></label>
                    </div>

                    <section className="purchase-items-section rounded-xl border border-gray-200 bg-[#fcfcfc] p-3">
                        <div className="mb-3 flex flex-col gap-1 md:flex-row md:items-center md:justify-between"><div><h3 className="text-xs font-black text-blue-700">{isRTL ? 'المنتجات المشتراة في الفاتورة (يمكنك إضافة أكثر من منتج)' : 'Purchased items in this invoice (add more than one product)'}</h3><p className="mt-1 text-[10px] font-bold text-gray-400">{isRTL ? `عدد المنتجات المضافة: ${number(form.items.length)}` : `Added items: ${number(form.items.length)}`}</p></div></div>
                        <div className="grid grid-cols-1 items-end gap-2 md:grid-cols-[1fr_105px_150px_42px]">
                            <label className="relative space-y-1"><span className="inline-block -translate-x-6 text-[10px] font-black text-gray-600">{isRTL ? 'اسم المنتج / الصنف' : 'Product / item name'} <span className="text-rose-500">*</span></span><div className="relative"><Search size={14} className="absolute right-3 top-3 text-gray-400 pointer-events-none"/><input value={newItem.productName} onFocus={() => setProductPickerOpen(true)} onBlur={() => window.setTimeout(() => setProductPickerOpen(false), 140)} onChange={e => { const value = e.target.value; const product = products.find(product => product.name === value); setNewItem({ ...newItem, productName: value, productId: product?.id || '', unitCost: product?.costPrice ?? '' }); setProductPickerOpen(true); }} placeholder={isRTL ? 'ابحث باسم المنتج، الكود أو الباركود...' : 'Search by name, code, or barcode...'} className="h-10 w-full rounded-xl border border-gray-300 bg-white py-2 pr-9 pl-3 text-xs font-bold text-gray-800 outline-none placeholder:text-gray-300 focus:border-blue-500"/></div>{productPickerOpen && <div className="purchase-product-picker absolute inset-x-0 top-[66px] z-40 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl"><div className="max-h-56 overflow-y-auto divide-y divide-gray-100">{matchingProducts.length === 0 ? <div className="px-4 py-5 text-center text-[11px] font-bold text-gray-400">{isRTL ? 'لا توجد منتجات مطابقة في المخزون' : 'No matching inventory products'}</div> : matchingProducts.map(product => { const stock = Math.max(0, Number(product.stock || 0)); return <button key={product.id} type="button" onMouseDown={e => e.preventDefault()} onClick={() => { setNewItem({ productId: product.id, productName: product.name || '', quantity: newItem.quantity, unitCost: product.costPrice ?? '' }); setProductPickerOpen(false); }} className="w-full px-3 py-2.5 text-right hover:bg-blue-50 transition-colors"><div className="flex items-center justify-between gap-3"><div className="min-w-0"><p className="truncate text-[11px] font-black text-gray-800">{product.name || '---'}</p><p className="mt-0.5 text-[9px] font-bold text-gray-400">{product.code ? `Code: ${product.code}` : ''}</p></div><div className="shrink-0 text-left"><p className="text-[10px] font-black text-blue-600">{money(product.costPrice ?? product.price ?? 0)}</p><p className={`mt-0.5 text-[10px] font-black ${stockTone(product)}`}>{isRTL ? `المخزون: ${number(stock)}` : `Stock: ${number(stock)}`}</p></div></div></button>; })}</div></div>}</label>
                            <label className="space-y-1"><span className="inline-block -translate-x-7 text-[10px] font-black text-gray-600">{t.quantity} <span className="text-rose-500">*</span></span><input lang="en" dir="ltr" type="text" inputMode="numeric" pattern="[0-9]*" value={newItem.quantity} onChange={e => setNewItem({ ...newItem, quantity: integerInput(e.target.value) })} className="h-10 w-full rounded-xl border border-gray-300 bg-white px-3 text-center font-mono text-xs font-black outline-none focus:border-blue-500"/></label>
                            <label className="space-y-1"><span className="inline-block -translate-x-2 text-[10px] font-black text-gray-600">{isRTL ? `سعر القطعة (${currencyLabel})` : `Unit price (${currencyLabel})`} <span className="text-rose-500">*</span></span><input lang="en" dir="ltr" type="text" inputMode="decimal" pattern="[0-9.]*" value={newItem.unitCost} onChange={e => setNewItem({ ...newItem, unitCost: numericInput(e.target.value) })} className="h-10 w-full rounded-xl border border-gray-300 bg-white px-3 text-center font-mono text-xs font-black outline-none focus:border-blue-500"/></label>
                            <button type="button" onClick={addItemToInvoice} title={isRTL ? 'إضافة المنتج' : 'Add product'} className="h-10 w-10 rounded-xl bg-black text-white flex items-center justify-center transition-transform hover:scale-105 hover:bg-gray-800"><Plus size={20}/></button>
                        </div>
                        <div className="purchase-items-table mt-3 max-h-[156px] overflow-y-auto rounded-xl border border-gray-200 bg-white"><table className="w-full text-xs"><thead className="sticky top-0 z-10 bg-gray-50 text-gray-600"><tr>{[t.product, t.quantity, isRTL ? 'السعر' : 'Price', t.totalOrder, t.actions].map(label => <th key={label} className="px-3 py-2.5 text-center text-[10px] font-black">{label}</th>)}</tr></thead><tbody className="divide-y divide-gray-100">{form.items.length === 0 ? <tr><td colSpan="5" className="px-3 py-9 text-center text-[11px] font-bold text-gray-400">{isRTL ? 'لم تتم إضافة أي منتج بعد. اكتب اسم المنتج أعلاه واضغط على زر (+) لإضافته.' : 'No product has been added. Enter an item above and press (+) to add it.'}</td></tr> : form.items.map((item, index) => { const editing = editingItemIndex === index; return <tr key={`${item.productName}-${index}`} className={editing ? 'bg-blue-50/50' : ''}><td className="px-3 py-2.5 text-center font-bold text-gray-800">{editing ? <input value={item.productName} onChange={e => updateInvoiceItem(index, 'productName', e.target.value)} className="w-full rounded-lg border border-blue-300 bg-white px-2 py-1 text-center text-xs font-bold outline-none focus:border-blue-500"/> : item.productName}</td><td className="px-3 py-2.5 text-center font-black">{editing ? <input lang="en" dir="ltr" type="text" inputMode="numeric" pattern="[0-9]*" value={item.quantity} onChange={e => updateInvoiceItem(index, 'quantity', integerInput(e.target.value))} className="w-16 rounded-lg border border-blue-300 bg-white px-1 py-1 text-center font-mono text-xs font-black outline-none focus:border-blue-500"/> : number(item.quantity)}</td><td className="px-3 py-2.5 text-center">{editing ? <input lang="en" dir="ltr" type="text" inputMode="decimal" pattern="[0-9.]*" value={item.unitCost} onChange={e => updateInvoiceItem(index, 'unitCost', numericInput(e.target.value))} className="w-20 rounded-lg border border-blue-300 bg-white px-1 py-1 text-center font-mono text-xs font-black outline-none focus:border-blue-500"/> : money(item.unitCost)}</td><td className="px-3 py-2.5 text-center font-black">{money(Number(item.quantity) * Number(item.unitCost))}</td><td className="px-3 py-2.5 text-center"><div className="flex items-center justify-center gap-1.5">{editing ? <button type="button" onClick={() => setEditingItemIndex(null)} title={isRTL ? 'حفظ تعديل المنتج' : 'Save item edit'} className="w-7 h-7 rounded-lg bg-blue-600 text-white hover:bg-blue-700 flex items-center justify-center"><Check size={13}/></button> : <button type="button" onClick={() => editItemInInvoice(index)} title={isRTL ? 'تعديل المنتج' : 'Edit item'} className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 hover:bg-blue-100 flex items-center justify-center"><Edit3 size={13}/></button>}<button type="button" onClick={() => { setForm(prev => ({ ...prev, items: prev.items.filter((_, lineIndex) => lineIndex !== index) })); if (editingItemIndex === index) setEditingItemIndex(null); }} className="w-7 h-7 rounded-lg bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 dark:bg-rose-500/10 dark:text-rose-400 dark:hover:bg-rose-500/20 flex items-center justify-center"><Trash2 size={13}/></button></div></td></tr>; })}</tbody></table></div>
                    </section>

                    <div className="purchase-totals grid grid-cols-1 gap-3 md:grid-cols-3">
                        <div className="rounded-xl border border-emerald-400 bg-emerald-50/50 px-3 py-1.5 text-center"><p className="text-[10px] font-black text-emerald-600">{t.paidCol} ({currencyLabel})</p><input lang="en" dir="ltr" type="text" inputMode="numeric" value={formPaid} readOnly className="purchase-paid-input mt-0.5 w-full bg-transparent text-center font-mono text-sm font-black text-emerald-700 outline-none"/></div>
                        <div className="rounded-xl border border-rose-400 bg-rose-50/70 px-3 py-1.5 text-center"><p className="text-[10px] font-black text-rose-600">{t.due}</p><p dir="ltr" className="mt-0.5 font-mono text-sm font-black text-rose-600">{number(formRemaining)}</p></div>
                        <div className="rounded-xl border border-gray-300 bg-gray-50 px-3 py-1.5 text-center"><p className="text-[10px] font-black text-gray-700">{t.totalOrder} ({currencyLabel})</p><p dir="ltr" className="mt-0.5 font-mono text-sm font-black text-gray-900">{number(formTotal)}</p></div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2"><label className="space-y-1.5"><span className="inline-block -translate-x-2 text-[11px] font-black text-gray-700">{isRTL ? 'حالة الفاتورة' : 'Invoice status'} <span className="text-rose-500">*</span></span><select value={form.invoiceStatus} onChange={e => setForm({ ...form, invoiceStatus: e.target.value })} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-xs font-black outline-none focus:border-blue-500"><option value="paid">{t.paidStatus}</option><option value="deferred">{t.partial}</option><option value="pending">{t.unpaid}</option></select></label><label className="space-y-1.5"><span className="inline-block -translate-x-2 text-[11px] font-black text-gray-700">{isRTL ? 'طريقة الدفع' : 'Payment method'}</span><select value={form.paymentMethod} onChange={e => setForm({ ...form, paymentMethod: e.target.value })} className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-xs font-black outline-none focus:border-blue-500"><option value="cash">{isRTL ? 'نقدي / كاش' : 'Cash'}</option><option value="bank">{isRTL ? 'تحويل بنكي' : 'Bank transfer'}</option><option value="wallet">{isRTL ? 'محفظة جيب' : 'Jib wallet'}</option></select></label></div>
                    <label className="block space-y-1.5"><span className="inline-block -translate-x-2 text-[11px] font-black text-gray-700">{isRTL ? 'ملاحظات الفاتورة' : 'Invoice notes'}</span><textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} rows="2" placeholder={isRTL ? 'اكتب أي ملاحظات إضافية حول المورد أو الفاتورة...' : 'Add any notes about the supplier or invoice...'} className="w-full resize-none rounded-xl border border-gray-300 bg-white px-3 py-3 text-xs font-bold outline-none placeholder:text-gray-300 focus:border-blue-500"/></label>
                    <div className="flex items-center gap-3 border-t border-gray-100 pt-4"><button type="button" onClick={() => setModalOpen(false)} className="rounded-xl bg-gray-100 px-5 py-3 text-xs font-black text-gray-600 hover:bg-gray-200">{t.cancel}</button><button disabled={saving} className="flex-1 rounded-xl bg-blue-600 py-3 text-xs font-black text-white shadow-lg shadow-blue-500/25 transition-colors hover:bg-blue-700 disabled:opacity-50">{saving ? '...' : t.save}</button></div>
                </form>
            </div>
        </div>}

    </div>;
};

export default PurchasesView;
