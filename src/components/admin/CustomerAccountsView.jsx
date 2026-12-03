import { useEffect, useMemo, useState } from 'react';
import { collection, deleteDoc, doc, onSnapshot, setDoc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { KeyRound, Pencil, Save, Trash2, UserRound, Wallet, X } from 'lucide-react';
import { db } from '../../lib/firebase';

const normalizePhone = value => String(value || '')
    .replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit))
    .replace(/[^0-9]/g, '')
    .replace(/^00967|^967/, '');
const walletIdForPhone = phone => `phone-${normalizePhone(phone)}`;
const isValidPassword = value => /^[0-9]{4,6}$/.test(String(value || ''));
const hashPassword = async password => {
    const bytes = new TextEncoder().encode(`milano-wallet-v1:${password}`);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
};

const CustomerAccountsView = () => {
    const [wallets, setWallets] = useState([]);
    const [credentials, setCredentials] = useState([]);
    const [walletSettings, setWalletSettings] = useState({ defaultReward: 500, enabled: true });
    const [walletDisplayCurrency, setWalletDisplayCurrency] = useState('YER');
    const [rewardModalOpen, setRewardModalOpen] = useState(false);
    const [rewardValue, setRewardValue] = useState('');
    const [rewardSaving, setRewardSaving] = useState(false);
    const [rewardError, setRewardError] = useState('');
    const [editing, setEditing] = useState(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        const stopWallets = onSnapshot(collection(db, 'customer_wallets'), snapshot => setWallets(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))));
        const stopCredentials = onSnapshot(collection(db, 'wallet_customer_credentials'), snapshot => setCredentials(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))));
        const stopWalletSettings = onSnapshot(doc(db, 'settings', 'wallet'), snapshot => {
            if (snapshot.exists()) setWalletSettings(previous => ({ ...previous, ...snapshot.data() }));
        });
        return () => { stopWallets(); stopCredentials(); stopWalletSettings(); };
    }, []);

    const credentialMap = useMemo(() => new Map(credentials.map(item => [item.walletId || item.id, item])), [credentials]);
    const customers = useMemo(() => wallets.filter(wallet => normalizePhone(wallet.phone).length >= 7).sort((a, b) => String(a.phone || '').localeCompare(String(b.phone || ''))), [wallets]);
    const welcomeReward = Math.max(0, Number(walletSettings.welcomeReward ?? walletSettings.defaultReward ?? 0));
    const displayedReward = walletDisplayCurrency === 'SAR' ? Math.round(welcomeReward / 140) : Math.round(welcomeReward);
    const displayedBalance = balance => walletDisplayCurrency === 'SAR' ? Math.round(Number(balance || 0) / 140) : Math.round(Number(balance || 0));
    const displayedCurrencyLabel = walletDisplayCurrency === 'SAR' ? 'ريال سعودي' : 'ريال يمني';
    const closeEditor = () => { setEditing(null); setError(''); };
    const openEdit = wallet => setEditing({ wallet, phone: normalizePhone(wallet.phone), password: credentialMap.get(wallet.walletId || wallet.id)?.password || '', balance: String(wallet.balance ?? 0) });
    const openRewardEditor = () => { setRewardValue(String(walletDisplayCurrency === 'SAR' ? Math.round(welcomeReward / 140) : Math.round(welcomeReward))); setRewardError(''); setRewardModalOpen(true); };
    const saveWelcomeReward = async event => {
        event.preventDefault();
        const amount = Number(rewardValue || 0);
        if (!Number.isFinite(amount) || amount < 0) { setRewardError('أدخل مبلغًا صحيحًا.'); return; }
        setRewardSaving(true); setRewardError('');
        try {
            const amountInYER = walletDisplayCurrency === 'SAR' ? Math.round(amount * 140) : Math.round(amount);
            await setDoc(doc(db, 'settings', 'wallet'), { welcomeReward: amountInYER, updatedAt: serverTimestamp() }, { merge: true });
            setRewardModalOpen(false);
        } catch (saveError) {
            console.error('Welcome reward save failed:', saveError);
            setRewardError('تعذّر حفظ مكافأة الحساب الجديد. حاول مرة أخرى.');
        } finally { setRewardSaving(false); }
    };
    const removeCustomer = async wallet => {
        if (!window.confirm('هل أنت متأكد من حذف حساب العميل؟')) return;
        try {
            await Promise.all([
                deleteDoc(doc(db, 'customer_wallets', wallet.id)),
                deleteDoc(doc(db, 'wallet_customer_credentials', wallet.walletId || wallet.id))
            ]);
        } catch (deleteError) {
            console.error('Customer account delete failed:', deleteError);
        }
    };

    const saveCustomer = async event => {
        event.preventDefault();
        if (!editing) return;
        const phone = normalizePhone(editing.phone);
        const password = String(editing.password || '');
        const balance = Number(editing.balance || 0);
        if (phone.length < 7) { setError('أدخل رقم هاتف صحيح للعميل.'); return; }
        if (!isValidPassword(password)) { setError('كلمة المرور يجب أن تكون من 4 إلى 6 أرقام إنجليزية.'); return; }
        if (!Number.isFinite(balance) || balance < 0) { setError('أدخل رصيدًا صحيحًا للعميل.'); return; }
        setSaving(true); setError('');
        const sourceId = editing.wallet.id;
        const nextId = walletIdForPhone(phone);
        try {
            const passwordPatch = { pinHash: await hashPassword(password), pinConfigured: true };
            if (sourceId === nextId) {
                await updateDoc(doc(db, 'customer_wallets', sourceId), { phone, balance, ...passwordPatch, updatedAt: serverTimestamp() });
            } else {
                if (wallets.some(item => item.id === nextId)) throw new Error('PHONE_ALREADY_REGISTERED');
                const walletData = { ...editing.wallet, walletId: nextId, phone, balance, ...passwordPatch, updatedAt: serverTimestamp() };
                delete walletData.id;
                await setDoc(doc(db, 'customer_wallets', nextId), walletData);
                await deleteDoc(doc(db, 'customer_wallets', sourceId));
            }
            await setDoc(doc(db, 'wallet_customer_credentials', nextId), { walletId: nextId, phone, password, updatedAt: serverTimestamp() }, { merge: true });
            if (sourceId !== nextId) await deleteDoc(doc(db, 'wallet_customer_credentials', sourceId));
            closeEditor();
        } catch (saveError) {
            console.error('Customer account save failed:', saveError);
            setError(saveError?.message === 'PHONE_ALREADY_REGISTERED' ? 'رقم الهاتف هذا مسجل مسبقًا.' : 'تعذّر حفظ بيانات العميل. حاول مرة أخرى.');
        } finally { setSaving(false); }
    };

    return <section dir="rtl" className="space-y-4">
        <header className="flex items-center justify-between gap-3 rounded-[14px] border border-blue-200/80 bg-blue-50/70 px-4 py-3 text-blue-700 shadow-sm shadow-blue-200/30 backdrop-blur-sm dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-300"><div className="flex min-w-0 items-center gap-3"><div className="rounded-xl bg-blue-100/80 p-2.5 text-blue-700 dark:bg-blue-400/15 dark:text-blue-300"><UserRound size={24} /></div><h1 className="text-base font-black">إدارة حسابات العملاء</h1></div><div dir="ltr" className="flex shrink-0 items-center gap-2"><div dir="rtl" className="flex flex-col items-stretch gap-0.5"><button type="button" onClick={() => setWalletDisplayCurrency('YER')} className={`rounded-[5px] px-2 py-[2px] text-[8px] font-black leading-3 shadow-sm transition ${walletDisplayCurrency === 'YER' ? 'bg-emerald-600 text-white shadow-emerald-600/25' : 'border border-slate-200 bg-white text-slate-500 hover:border-emerald-300 dark:border-white/10 dark:bg-white/5 dark:text-slate-300'}`}>ريال يمني</button><button type="button" onClick={() => setWalletDisplayCurrency('SAR')} className={`rounded-[5px] px-2 py-[2px] text-[8px] font-black leading-3 shadow-sm transition ${walletDisplayCurrency === 'SAR' ? 'bg-emerald-600 text-white shadow-emerald-600/25' : 'border border-slate-200 bg-white text-slate-500 hover:border-emerald-300 dark:border-white/10 dark:bg-white/5 dark:text-slate-300'}`}>ريال سعودي</button></div><div className="relative -top-1 flex flex-col items-center"><button type="button" onClick={openRewardEditor} title="تعديل مكافأة الحساب الجديد" className="inline-flex h-8 min-w-[118px] items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 text-emerald-600 shadow-sm transition hover:bg-emerald-100 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-200 dark:hover:bg-emerald-400/15"><Pencil size={13}/><span className="font-sans text-sm font-black">$</span><span className="font-mono text-sm font-black tabular-nums">{displayedReward.toLocaleString('en-US')}</span><Wallet size={14}/></button><span dir="rtl" className="relative top-2 mt-0.5 whitespace-nowrap text-[8px] font-black leading-3 text-emerald-700 dark:text-emerald-200">مكافأة الحساب الجديد</span></div></div></header>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {customers.map((wallet, index) => { const credential = credentialMap.get(wallet.walletId || wallet.id); return <article key={wallet.id} className="rounded-[16px] border border-slate-200 bg-slate-50/80 p-3 shadow-sm dark:border-white/10 dark:bg-white/[0.035]"><div className="mb-2 flex items-center justify-start gap-2"><span dir="ltr" className="inline-flex min-w-6 items-center justify-center rounded-md border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-black text-blue-700 dark:border-blue-400/30 dark:bg-blue-400/10 dark:text-blue-200">{customers.length - index}</span><span className="relative right-[6px] max-w-[120px] truncate text-[10px] font-black text-slate-600 dark:text-slate-300">{wallet.customerName || '---'}</span></div><div className="flex items-start justify-between gap-3"><div className="order-last flex flex-col items-center gap-2"><button type="button" onClick={() => openEdit(wallet)} title="تعديل بيانات العميل" className="relative right-[3px] -top-8 rounded-lg border border-blue-200 bg-blue-50 p-2 text-blue-600 transition hover:bg-blue-100 dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-300"><Pencil size={14} /></button><button type="button" onClick={() => removeCustomer(wallet)} title="حذف حساب العميل" className="relative right-[3px] rounded-lg border border-rose-300/70 bg-rose-500/10 p-2 text-rose-600 transition hover:bg-rose-500/20 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-300"><Trash2 size={14} /></button></div><div className="min-w-0 flex-1 space-y-2"><div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2"><span className="text-[10px] font-black text-slate-500 dark:text-slate-300">رقم الهاتف:</span><span dir="ltr" className="text-right font-mono text-[12px] font-black text-slate-800 dark:text-white">{normalizePhone(wallet.phone)}</span><span className="text-[10px] font-black text-slate-500 dark:text-slate-300">كلمة المرور:</span><span dir="ltr" className="w-fit justify-self-start rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-left font-mono text-[9px] font-black text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100">{credential?.password || '---'}</span></div><div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 dark:border-emerald-400/25 dark:bg-emerald-400/10"><span className="text-[10px] font-black text-emerald-700 dark:text-emerald-200">رصيد العميل الحالي:</span><span dir="rtl" className="inline-flex items-baseline gap-1 text-left"><span dir="ltr" className="font-mono text-sm font-black text-emerald-700 dark:text-emerald-300">$ {displayedBalance(wallet.balance).toLocaleString('en-US')}</span><span className="text-[9px] font-black text-emerald-700/80 dark:text-emerald-200">{displayedCurrencyLabel}</span></span></div></div></div></article>; })}
            {customers.length === 0 && <div className="col-span-full rounded-xl border border-dashed border-blue-200 py-10 text-center text-[11px] font-bold text-slate-400 dark:border-blue-400/20">لا توجد حسابات عملاء حاليًا.</div>}
        </div>
        {rewardModalOpen && <div className="fixed inset-0 z-[210] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"><form dir="rtl" onSubmit={saveWelcomeReward} className="w-full max-w-[380px] overflow-hidden rounded-[22px] bg-white shadow-2xl dark:bg-[#1a1d23]"><header className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-white/10"><button type="button" onClick={() => setRewardModalOpen(false)} className="text-slate-400 transition hover:text-rose-500"><X size={19}/></button><div className="flex items-center gap-2"><div className="rounded-lg border border-emerald-200 bg-emerald-50 p-1.5 text-emerald-600 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300"><Wallet size={15}/></div><h2 className="text-sm font-black">مكافأة الحساب الجديد</h2></div></header><div className="space-y-3 px-5 py-4"><p className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-right text-[10px] font-bold leading-5 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-200">تُضاف هذه المكافأة مرة واحدة عند إنشاء حساب جديد برقم غير مسجل مسبقًا، وهي منفصلة عن مكافأة الفاتورة المكتملة.</p><label className="block text-right"><span className="mb-1.5 block text-[10px] font-black text-slate-600 dark:text-slate-300">المبلغ ({displayedCurrencyLabel})</span><div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-emerald-600 dark:text-emerald-300">$</span><input autoFocus required dir="ltr" inputMode="numeric" value={rewardValue} onChange={event => setRewardValue(event.target.value.replace(/[^0-9]/g, ''))} className="w-full rounded-xl border border-emerald-200 bg-emerald-50 py-2.5 pl-8 pr-3 text-center font-mono text-sm font-black text-emerald-700 outline-none focus:border-emerald-500 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-200" /></div></label>{rewardError && <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-center text-[10px] font-black text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-200">{rewardError}</p>}</div><footer className="flex items-center gap-4 border-t border-slate-100 px-5 py-3 dark:border-white/10"><button disabled={rewardSaving} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-black text-white shadow-lg shadow-emerald-600/20 disabled:opacity-60">{rewardSaving ? 'جاري الحفظ...' : 'حفظ المكافأة'}</button><button type="button" onClick={() => setRewardModalOpen(false)} className="text-xs font-black text-slate-500">إلغاء</button></footer></form></div>}
        {editing && <div className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"><form dir="rtl" onSubmit={saveCustomer} className="w-full max-w-[420px] overflow-hidden rounded-[22px] bg-white shadow-2xl dark:bg-[#1a1d23]"><header dir="ltr" className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-white/10"><button type="button" onClick={closeEditor} className="text-slate-400 transition hover:text-rose-500"><X size={19} /></button><div dir="rtl" className="flex items-center gap-2"><div className="rounded-lg border border-blue-200 bg-blue-50 p-1.5 text-blue-600 dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-300"><Pencil size={15} /></div><h2 className="text-sm font-black">تعديل بيانات العميل</h2></div></header><div className="space-y-4 px-5 py-4"><label className="block"><span className="mb-1.5 block text-right text-[10px] font-black text-slate-600 dark:text-slate-300">رقم الهاتف <b className="text-rose-500">*</b></span><input dir="ltr" required inputMode="tel" value={editing.phone} onChange={event => setEditing(current => ({ ...current, phone: event.target.value.replace(/[^0-9]/g, '').slice(0, 15) }))} className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-center font-mono text-sm font-black outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5" /></label><label className="block"><span className="mb-1.5 block text-right text-[10px] font-black text-slate-600 dark:text-slate-300">كلمة المرور <b className="text-rose-500">*</b></span><div className="relative"><KeyRound size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-amber-500" /><input dir="ltr" required inputMode="numeric" value={editing.password} onChange={event => setEditing(current => ({ ...current, password: event.target.value.replace(/[^0-9]/g, '').slice(0, 6) }))} className="w-full rounded-xl border border-amber-200 bg-amber-50 py-2.5 pl-3 pr-9 text-center font-mono text-sm font-black outline-none focus:border-amber-500 dark:border-amber-400/25 dark:bg-amber-400/10" /></div></label><label className="block"><span className="mb-1.5 block text-right text-[10px] font-black text-slate-600 dark:text-slate-300">رصيد العميل الحالي</span><div className="relative rounded-xl border border-emerald-200 bg-emerald-50 p-1 dark:border-emerald-400/25 dark:bg-emerald-400/10"><Wallet size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-emerald-600 dark:text-emerald-300"/><span className="absolute left-4 top-1/2 -translate-y-1/2 font-mono text-emerald-600 dark:text-emerald-300">$</span><input dir="ltr" required inputMode="decimal" value={editing.balance} onChange={event => setEditing(current => ({ ...current, balance: event.target.value.replace(/[^0-9.]/g, '') }))} className="w-full rounded-lg bg-transparent py-2.5 pl-8 pr-9 text-center font-mono text-sm font-black text-emerald-700 outline-none dark:text-emerald-200"/></div><p className="mt-1 text-[8px] font-bold text-emerald-700/75 dark:text-emerald-200/75">يمكن تعديل رصيد العميل الحالي من هنا.</p></label>{error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-center text-[10px] font-black text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-200">{error}</p>}</div><footer className="flex items-center gap-4 border-t border-slate-100 px-5 py-3 dark:border-white/10"><button disabled={saving} className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-black text-white shadow-lg shadow-blue-600/20 disabled:opacity-60"><Save size={15} />{saving ? 'جاري الحفظ...' : 'حفظ البيانات'}</button><button type="button" onClick={closeEditor} className="text-xs font-black text-slate-500">إلغاء</button></footer></form></div>}
    </section>;
};

export default CustomerAccountsView;
