import { useState, useEffect, useMemo, useRef } from 'react';
import { Bell, Check, ShoppingBag, Clock, MessageSquare, AlertTriangle, Trash2, X } from 'lucide-react';
import { db, auth } from '../../lib/firebase';
import { safeLocalGet, safeLocalSet, safeSessionGet } from '../../lib/safeStorage';
import { signInAnonymously } from 'firebase/auth';
import { collection, query, where, orderBy, onSnapshot, limit, updateDoc, deleteDoc, doc } from 'firebase/firestore';
// eslint-disable-next-line no-unused-vars -- motion is used as <motion.div> in JSX
import { motion, AnimatePresence } from 'framer-motion';
import { useCurrency } from '../../context/CurrencyContext';
import { reconcilePendingCustomerOrder } from '../../lib/pendingOrderSync';
import { enableAdminPush, getAdminPushState } from '../../lib/pushNotifications';

const AdminNotifications = ({ lang: propLang }) => {
    const { formatPrice } = useCurrency();
    const [isOpen, setIsOpen] = useState(false);
    const [activeToast, setActiveToast] = useState(null);
    
    // Counters to prevent sound/toast looping
    const lastOrderCount = useRef(0);
    const lastMessageCount = useRef(0);
    const lastNotifiedId = useRef(safeLocalGet('milano_last_notified_order_id') || '');
    const lastInventoryNotificationId = useRef('');

    const lang = propLang || safeLocalGet('adminLang') || 'ar';
    const isRTL = lang === 'ar';
    const dropdownRef = useRef(null);
    const toastTimerRef = useRef(null);

    const formatOrderNotificationAmount = (item) => {
        const currency = String(item?.currency || 'YER').trim().toUpperCase();
        const storedTotal = item?.total !== undefined
            ? Number(item.total)
            : Number(item?.subTotal || 0) - Number(item?.discount || 0) + Number(item?.deliveryCost || 0);
        const isStorefront = !item?.isPOS && !item?.isExternal && item?.source !== 'pos' && item?.source !== 'external';
        const baseTotal = item?.totalInYER !== undefined
            ? Number(item.totalInYER)
            : isStorefront ? storedTotal : null;

        if (Number.isFinite(baseTotal)) return formatPrice(baseTotal, currency);
        if (!Number.isFinite(storedTotal)) return isRTL ? 'غير متوفر' : 'Unavailable';

        const labels = isRTL
            ? { YER: 'ريال يمني', SAR: 'ريال سعودي', USD: 'دولار أمريكي' }
            : { YER: 'YER', SAR: 'SAR', USD: 'USD' };
        return `${Math.round(storedTotal).toLocaleString('en-US')} ${labels[currency] || currency}`;
    };

    const [orderNotifications, setOrderNotifications] = useState([]);
    const [messageNotifications, setMessageNotifications] = useState([]);
    const [inventoryNotifications, setInventoryNotifications] = useState([]);
    const [authReady, setAuthReady] = useState(false);
    const notificationAudioRef = useRef(null);
    const pendingSyncIdsRef = useRef(new Set());
    const [pushState, setPushState] = useState({ supported: false, enabled: false, permission: 'default' });
    const [pushLoading, setPushLoading] = useState(false);
    const [pushError, setPushError] = useState('');

    // Workers use a local login, so prepare their Firebase anonymous session
    // before starting the notification listeners.
    useEffect(() => {
        let mounted = true;
        const isWorker = safeSessionGet('isPOSWorkerAuthenticated') === 'true';
        const unsubscribe = auth.onAuthStateChanged(async (user) => {
            if (isWorker && !user) {
                try {
                    await signInAnonymously(auth);
                } catch (error) {
                    console.error('Worker notification auth failed', error);
                    return;
                }
            }
            if (mounted) setAuthReady(true);
        });
        return () => {
            mounted = false;
            unsubscribe();
        };
    }, []);

    // Browsers require a user gesture before allowing later notification audio.
    useEffect(() => {
        const unlockAudio = () => {
            if (!notificationAudioRef.current) {
                notificationAudioRef.current = new Audio('https://assets.mixkit.co/active_storage/sfx/2358/2358-preview.mp3');
                notificationAudioRef.current.volume = 0.01;
            }
            const audio = notificationAudioRef.current;
            audio.play().then(() => {
                audio.pause();
                audio.currentTime = 0;
                audio.volume = 1;
            }).catch(() => {});
            window.removeEventListener('pointerdown', unlockAudio);
            window.removeEventListener('keydown', unlockAudio);
        };
        window.addEventListener('pointerdown', unlockAudio, { once: true });
        window.addEventListener('keydown', unlockAudio, { once: true });
        return () => {
            window.removeEventListener('pointerdown', unlockAudio);
            window.removeEventListener('keydown', unlockAudio);
        };
    }, []);

    // Close dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (event) => {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    useEffect(() => {
        getAdminPushState().then(setPushState).catch(() => {});
    }, []);

    const handleEnablePush = async () => {
        setPushLoading(true);
        setPushError('');
        try {
            const subscription = await enableAdminPush();
            setPushState({ supported: true, enabled: Boolean(subscription), permission: Notification.permission, subscription });
        } catch (error) {
            setPushError(error.message === 'permission-denied' ? (isRTL ? 'تم رفض إذن الإشعارات من المتصفح.' : 'Browser notification permission was denied.') : (isRTL ? 'تعذر تفعيل الإشعارات حالياً.' : 'Notifications could not be enabled right now.'));
        } finally {
            setPushLoading(false);
        }
    };

    // New Listeners for both Orders and Messages
    useEffect(() => {
        if (!authReady) return undefined;
        const orderQ = query(collection(db, "orders"), orderBy("createdAt", "desc"), limit(1));
        const messageQ = query(collection(db, "contact_messages"), where("status", "==", "new"), orderBy("createdAt", "desc"), limit(1));

        const playNotificationSound = () => {
             const audio = notificationAudioRef.current || new Audio('https://assets.mixkit.co/active_storage/sfx/2358/2358-preview.mp3');
             notificationAudioRef.current = audio;
             audio.volume = 1;
             audio.currentTime = 0;
             audio.play().catch(e => console.log("Audio play failed", e));
        };

        const showToast = (item) => {
            window.clearTimeout(toastTimerRef.current);
            setActiveToast(item);
            playNotificationSound();
            // Keep one controlled timer so repeated snapshots cannot stack visual toasts.
            toastTimerRef.current = window.setTimeout(() => setActiveToast(null), 6000);
        };

        const unsubscribeOrders = onSnapshot(orderQ, (snapshot) => {
            if (snapshot.empty) return;
            
            const latestDoc = snapshot.docs[0];
            const latestOrder = { id: latestDoc.id, type: 'order', ...latestDoc.data() };

            // Show toast if this is a genuinely new order (different from last notified)
            if (latestOrder.id !== lastNotifiedId.current) {
                showToast(latestOrder);
                lastNotifiedId.current = latestOrder.id;
                safeLocalSet('milano_last_notified_order_id', latestOrder.id);
            }
            lastOrderCount.current = snapshot.size;

            // Also update the full list (separately if needed, or we can just fetch more)
            // For the dropdown, we need the last 10
        });

        // Separate listener for the full list (to keep logic clean)
        const fullOrdersQ = query(collection(db, "orders"), orderBy("createdAt", "desc"));
        const unsubscribeFullOrders = onSnapshot(fullOrdersQ, (snap) => {
             const orders = snap.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(order => !order.adminNotificationDeleted);
             setOrderNotifications(orders);
             orders.filter(order => order.inventorySyncPending || order.couponUsagePending).forEach(order => {
                 if (pendingSyncIdsRef.current.has(order.id)) return;
                 pendingSyncIdsRef.current.add(order.id);
                 reconcilePendingCustomerOrder(order.id)
                     .catch(error => console.error('Pending customer order reconciliation failed:', order.id, error))
                     .finally(() => pendingSyncIdsRef.current.delete(order.id));
             });
        });

        const inventoryQ = query(collection(db, 'admin_notifications'), orderBy('createdAt', 'desc'), limit(50));
        const unsubscribeInventory = onSnapshot(inventoryQ, (snap) => {
            const inventoryItems = snap.docs.map(doc => ({
                id: doc.id,
                type: 'inventory',
                ...doc.data()
            }));
            setInventoryNotifications(inventoryItems.filter(item => !item.adminNotificationDeleted));

            // Play the alert only for an inventory event received after the initial load.
            const latestInventory = inventoryItems[0];
            if (latestInventory && lastInventoryNotificationId.current && latestInventory.id !== lastInventoryNotificationId.current) {
                showToast(latestInventory);
            }
            if (latestInventory) lastInventoryNotificationId.current = latestInventory.id;
        }, (error) => {
            console.error('Error loading inventory notifications', error);
        });

        const unsubscribeMessages = onSnapshot(messageQ, (snapshot) => {
            if (snapshot.empty) return;

            const latestDoc = snapshot.docs[0];
            const latestMsg = { id: latestDoc.id, type: 'message', ...latestDoc.data() };
            
            // Sound/Toast logic for Messages
            if (lastMessageCount.current !== 0 && snapshot.size > lastMessageCount.current) {
                 showToast(latestMsg);
            }
            lastMessageCount.current = snapshot.size;

            const messages = snapshot.docs.map(doc => ({
                id: doc.id,
                type: 'message',
                ...doc.data()
            })).filter(message => !message.adminNotificationDeleted);
            setMessageNotifications(messages);
        });

        return () => {
            unsubscribeOrders();
            unsubscribeFullOrders();
            unsubscribeMessages();
            unsubscribeInventory();
            window.clearTimeout(toastTimerRef.current);
        };
    }, [authReady]);

    // These values are fully derived from the two realtime sources. Keeping them out
    // of a second effect avoids an extra header render after every snapshot.
    const { notifications, unreadCount } = useMemo(() => {
        const notifications = [
            ...orderNotifications.map(o => ({ ...o, type: 'order', sortDate: o.createdAt?.toDate ? o.createdAt.toDate() : new Date(o.date) })),
            ...messageNotifications.map(m => ({ ...m, type: 'message', sortDate: m.createdAt?.toDate ? m.createdAt.toDate() : new Date(m.date) })),
            ...inventoryNotifications.map(item => ({ ...item, sortDate: item.createdAt?.toDate ? item.createdAt.toDate() : new Date(item.date) }))
        ].sort((a, b) => b.sortDate - a.sortDate);
        const unreadCount = notifications.filter(n => ((n.type === 'order' && ((n.status === 'new' && !n.adminViewed) || ((n.isPOS === true || n.isExternal === true) && n.adminViewed === false))) || (n.type === 'message' && n.status === 'new') || (n.type === 'inventory' && !n.adminViewed))).length;
        return { notifications, unreadCount };
    }, [orderNotifications, messageNotifications, inventoryNotifications]);

    // Keep the installed Home Screen app badge synchronized with the real unread total.
    useEffect(() => {
        if (typeof navigator === 'undefined' || typeof navigator.setAppBadge !== 'function') return;
        const updateAppBadge = async () => {
            try {
                if (unreadCount > 0) await navigator.setAppBadge(unreadCount);
                else if (typeof navigator.clearAppBadge === 'function') await navigator.clearAppBadge();
            } catch (_) {
                // Badges are optional and can be disabled by the device settings.
            }
        };
        void updateAppBadge();
    }, [unreadCount]);

    const handleMarkAsRead = async () => {
        // This is tricky if we don't have a 'read' field.
        // User asked for "Mark all as read". 
        // If we change status to 'processing', it moves them out of 'new' bucket.
        // Let's ask user or just implement it as changing status to 'processing'?
        // No, that changes business logic. 
        // Let's implement a local "viewed" state or a separate field `adminViewed: true`.

        // For now, "Mark as read" might just be a visual clear if we don't update DB.
        // But to be "Real", we should probably update a field `adminViewed`.
        // Let's check if we can update documents.

        const unreadDocs = notifications.filter(n => (n.type === 'order' && ((n.status === 'new' && !n.adminViewed) || ((n.isPOS === true || n.isExternal === true) && n.adminViewed === false))) || (n.type === 'inventory' && !n.adminViewed));

        unreadDocs.forEach(async (order) => {
            try {
                const collectionName = order.type === 'inventory' ? 'admin_notifications' : 'orders';
                await updateDoc(doc(db, collectionName, order.id), { adminViewed: true });
            } catch (e) {
                console.error("Error marking read", e);
            }
        });
        setIsOpen(false);
    };

    const handleOpenNotification = async (item) => {
        setIsOpen(false);
        if (item.type === 'inventory') {
            try {
                await updateDoc(doc(db, 'admin_notifications', item.id), { adminViewed: true });
            } catch (error) {
                console.error('Error marking inventory notification as read', error);
            }
            window.dispatchEvent(new CustomEvent('admin-navigate', { detail: { view: 'inventory' } }));
            return;
        }
        if (item.type === 'order') {
            try {
                await updateDoc(doc(db, 'orders', item.id), { adminViewed: true });
            } catch (error) {
                console.error('Error marking order notification as read', error);
            }
            window.dispatchEvent(new CustomEvent('admin-navigate', { detail: { view: 'order-details', data: item } }));
        } else {
            window.dispatchEvent(new CustomEvent('admin-navigate', { detail: { view: 'admin-chat', chatId: item.id } }));
        }
    };

    const handleDeleteNotification = async (event, item) => {
        event.stopPropagation();
        try {
            if (item.type === 'inventory') {
                await deleteDoc(doc(db, 'admin_notifications', item.id));
            } else {
                const collectionName = item.type === 'order' ? 'orders' : 'contact_messages';
                await updateDoc(doc(db, collectionName, item.id), { adminNotificationDeleted: true });
            }
        } catch (error) {
            console.error('Error deleting dashboard notification', error);
        }
    };

    // Translation Object
    const t = {
        ar: {
            title: "إشعارات",
            mark_read: "وضع الكل كمقروءة",
            no_notifs: "لا توجد إشعارات جديدة",
            new_order: "طلب جديد",
            pos_order: "طلب جديد من نقطة البيع 🛍️",
            store_order: "طلب جديد من المتجر 🛍️",
            external_order: "طلب جديد خارجي 🛍️",
            order_amount: "مبلغ الطلب :",
            moments: "منذ لحظات",
            minute: "دقيقة",
            hour: "ساعة",
            day: "يوم",
            ago: "منذ"
        },
        en: {
            title: "Notifications",
            mark_read: "Mark all as read",
            no_notifs: "No new notifications",
            new_order: "New order",
            pos_order: "New POS order 🛍️",
            store_order: "New store order 🛍️",
            external_order: "New external order 🛍️",
            order_amount: "Order amount:",
            moments: "Just now",
            minute: "m",
            hour: "h",
            day: "d",
            ago: "ago"
        }
    };
    const txt = t[lang];
    const getOrderItems = (order) => Array.isArray(order?.cartItems) ? order.cartItems : (Array.isArray(order?.items) ? order.items : []);
    const getOrderImage = (order) => getOrderItems(order).find(item => item?.image || item?.imageUrl || item?.productImage)?.image || getOrderItems(order).find(item => item?.imageUrl || item?.productImage)?.imageUrl || getOrderItems(order).find(item => item?.productImage)?.productImage || order?.productImage || '';
    const getOrderProductName = (order) => {
        const item = getOrderItems(order)[0];
        return item?.title || item?.name || item?.productName || order?.productName || (lang === 'ar' ? 'منتج' : 'Product');
    };
    const getOrderProductLabel = (order) => {
        const item = getOrderItems(order)[0];
        const productName = getOrderProductName(order);
        const size = item?.selectedSize || item?.size || item?.variant?.size || order?.size || '';
        if (!size) return productName;
        return `${productName} : ${lang === 'ar' ? 'مقاس' : 'Size'} ${size}`;
    };
    const getNotificationImage = (item) => item?.type === 'inventory' ? (item.image || '') : getOrderImage(item);
    const getOrderSourceLabel = (order) => {
        if (order?.isExternal === true || order?.source === 'external') return txt.external_order;
        if (order?.isPOS === true || order?.source === 'pos') return txt.pos_order;
        return txt.store_order;
    };
    const isUnreadOrder = (order) => order?.type === 'order' && ((order.status === 'new' && !order.adminViewed) || ((order.isPOS === true || order.isExternal === true) && order.adminViewed === false));
    const isUnreadInventory = (item) => item?.type === 'inventory' && !item.adminViewed;

    // Helper to format time "2 days ago" etc
    const formatTimeAgo = (dateString) => {
        const date = new Date(dateString);
        const now = new Date();
        const seconds = Math.floor((now - date) / 1000);

        if (seconds < 60) return txt.moments;
        const minutes = Math.floor(seconds / 60);

        if (lang === 'ar') {
            if (minutes < 60) return `منذ ${minutes} دقيقة`;
            const hours = Math.floor(minutes / 60);
            if (hours < 24) return `منذ ${hours} ساعة`;
            const days = Math.floor(hours / 24);
            return `منذ ${days} يوم`;
        } else {
            if (minutes < 60) return `${minutes}m ago`;
            const hours = Math.floor(minutes / 60);
            if (hours < 24) return `${hours}h ago`;
            const days = Math.floor(hours / 24);
            return `${days}d ago`;
        }
    };

    return (
        <div className="relative" ref={dropdownRef}>
            {/* --- Premium Floating Toast --- */}
            <AnimatePresence>
                {activeToast && (
                    <motion.div
                        initial={{ opacity: 0, y: -50, x: '-50%', scale: 0.8 }}
                        animate={{ opacity: 1, y: 20, x: '-50%', scale: 1 }}
                        exit={{ opacity: 0, y: -20, x: '-50%', scale: 0.8 }}
                        className="fixed top-0 left-1/2 z-[9999] w-[90%] max-w-sm"
                    >
                        <div 
                            onClick={() => {
                                void handleOpenNotification(activeToast);
                                setActiveToast(null);
                            }}
                            className="bg-white dark:bg-[#1c1c1e] border-2 border-[#10b981] shadow-[0_20px_50px_rgba(16,185,129,0.2)] rounded-2xl p-4 flex items-center gap-4 cursor-pointer active:scale-95 transition-transform"
                        >
                            <div className={`w-12 h-12 rounded-lg flex items-center justify-center shrink-0 overflow-hidden ${activeToast.type === 'order' ? 'bg-[#10b981]/10 text-[#10b981]' : activeToast.type === 'inventory' ? 'bg-blue-100 text-blue-600' : 'bg-blue-100 text-blue-600'}`}>
                                {getNotificationImage(activeToast) ? (
                                    <img src={getNotificationImage(activeToast)} alt="" className="h-full w-full rounded-lg object-cover" />
                                ) : activeToast.type === 'order' ? <ShoppingBag size={24} className="animate-bounce" /> : activeToast.type === 'inventory' ? <AlertTriangle size={24} className="animate-pulse" /> : <MessageSquare size={24} className="animate-pulse" />}
                            </div>
                            <div className="flex-1 min-w-0 text-start">
                                <h4 className="font-black text-gray-900 dark:text-white text-sm">
                                    {activeToast.type === 'order' ? getOrderSourceLabel(activeToast) : activeToast.type === 'inventory' ? 'مخزون منخفض ⚠️' : (lang === 'ar' ? 'رسالة جديدة ✉️' : 'New Message ✉️')}
                                </h4>
                                {activeToast.type === 'order' ? (
                                    <div className="text-xs text-gray-500">
                                        <p className="truncate font-black text-gray-700 dark:text-gray-200">{activeToast.formData?.name || (lang === 'ar' ? 'زائر' : 'Guest')} — {activeToast.orderId || activeToast.id || ''}</p>
                                        <p className="truncate">{getOrderProductLabel(activeToast)}</p>
                                        <p className="truncate">{txt.order_amount} {formatOrderNotificationAmount(activeToast)}</p>
                                    </div>
                                ) : activeToast.type === 'inventory' ? (
                                    <div className="text-xs text-gray-500">
                                        <p className="truncate font-black text-gray-700 dark:text-gray-200">{activeToast.productName || 'منتج'} — الكمية المتبقية: {Number(activeToast.quantity || 0)}</p>
                                    </div>
                                ) : (
                                    <p className="text-xs text-gray-500 truncate">{activeToast.name}: {activeToast.message?.substring(0, 30)}...</p>
                                )}
                            </div>
                            <button 
                                onClick={(e) => { e.stopPropagation(); setActiveToast(null); }}
                                className="p-1 hover:bg-gray-100 dark:hover:bg-white/10 rounded-lg text-gray-400"
                            >
                                <X size={18} />
                            </button>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            <button
                onClick={() => setIsOpen(!isOpen)}
                className="relative p-2.5 bg-gray-50 dark:bg-white/5 hover:bg-gray-100 dark:hover:bg-white/10 rounded-xl transition-colors translate-y-[3px]"
                title={txt.title}
            >
                <Bell size={24} className="text-gray-600 dark:text-gray-300" />
                {unreadCount > 0 && (
                    <span className="absolute -top-1.5 -left-1.5 bg-red-500 text-white text-[10px] font-black min-w-[20px] h-5 px-1 rounded-full flex items-center justify-center border border-white dark:border-[#1c1c1e] shadow-sm">
                        {unreadCount}
                    </span>
                )}
            </button>

            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        initial={{ opacity: 0, y: 10, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 10, scale: 0.95 }}
                        transition={{ duration: 0.2 }}
                        className="fixed top-16 right-2 z-[100] w-[calc(100vw-1rem)] max-w-[32rem] translate-x-0 overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-2xl dark:border-white/5 dark:bg-[#1c1c1e] sm:top-20 sm:right-3 sm:w-[min(92vw,32rem)] xl:absolute xl:top-full xl:left-1/2 xl:right-auto xl:mt-2 xl:translate-x-1/2"
                    >
                        <div className="p-4 border-b border-gray-100 dark:border-white/5 flex justify-between items-center bg-gray-50/50 dark:bg-white/5">
                            <h3 className="font-black text-gray-800 dark:text-white">{txt.title}</h3>
                            {unreadCount > 0 && (
                                <button
                                    onClick={handleMarkAsRead}
                                    className="text-xs font-bold text-blue-500 hover:text-blue-600 flex items-center gap-1"
                                >
                                    <Check size={14} />
                                    {txt.mark_read}
                                </button>
                            )}
                        </div>
                        {pushState.supported && (
                            <div className="border-b border-gray-100 bg-emerald-50/70 p-3 dark:border-white/5 dark:bg-emerald-400/10">
                                <button onClick={handleEnablePush} disabled={pushLoading} className="w-full rounded-xl bg-emerald-600 px-3 py-2 text-xs font-black text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-60">
                                    {pushLoading ? (isRTL ? 'جارٍ التفعيل...' : 'Enabling...') : (isRTL ? (pushState.enabled ? 'إعادة تفعيل إشعارات الجهاز' : 'تفعيل إشعارات الجهاز') : (pushState.enabled ? 'Renew device notifications' : 'Enable device notifications'))}
                                </button>
                                {pushError && <p className="mt-2 text-center text-[10px] font-bold text-red-600">{pushError}</p>}
                            </div>
                        )}

                        <div className="max-h-[calc(100vh-10rem)] overflow-x-hidden overflow-y-auto">
                            {notifications.length === 0 ? (
                                <div className="p-8 text-center text-gray-400">
                                    <Bell size={32} className="mx-auto mb-2 opacity-50" />
                                    <p className="font-bold text-sm">{txt.no_notifs}</p>
                                </div>
                            ) : (
                                <div className="divide-y divide-gray-50 dark:divide-white/5">
                                    {notifications.map((item) => (
                                        <div
                                            key={item.id}
                                            onClick={() => { void handleOpenNotification(item); }}
                                            className={`relative p-4 pl-14 transition-colors cursor-pointer flex gap-3 ${isRTL ? 'text-right' : 'text-left'} ${((item.type === 'order' && isUnreadOrder(item)) || (item.type === 'message' && item.status === 'new') || isUnreadInventory(item)) ? 'mx-2 my-1 rounded-xl bg-gray-200/70 hover:bg-gray-200/70 dark:bg-gray-700/35 dark:hover:bg-gray-700/35' : 'hover:bg-gray-50 dark:hover:bg-white/5'}`}
                                        >
                                            <div className="shrink-0">
                                                <div className={`w-10 h-10 rounded-lg flex items-center justify-center overflow-hidden ${isUnreadOrder(item) || isUnreadInventory(item) || item.status === 'new' ? 'bg-blue-100 text-blue-600' : 'bg-gray-100 text-gray-500'}`}>
                                                    {getNotificationImage(item) ? (
                                                        <>
                                                            <img
                                                                src={getNotificationImage(item)}
                                                                alt=""
                                                                className="h-full w-full rounded-lg object-cover"
                                                                onError={(event) => {
                                                                    event.currentTarget.style.display = 'none';
                                                                    event.currentTarget.nextElementSibling?.classList.remove('hidden');
                                                                }}
                                                            />
                                                            <span data-notification-fallback className="hidden">
                                                                {item.type === 'order' ? <ShoppingBag size={18} /> : <AlertTriangle size={18} />}
                                                            </span>
                                                        </>
                                                    ) : item.type === 'order' ? <ShoppingBag size={18} /> : item.type === 'inventory' ? <AlertTriangle size={18} /> : <MessageSquare size={18} />}
                                                </div>
                                            </div>
                                            <button
                                                type="button"
                                                aria-label={lang === 'ar' ? 'حذف الإشعار' : 'Delete notification'}
                                                title={lang === 'ar' ? 'حذف الإشعار' : 'Delete notification'}
                                                onClick={(event) => { void handleDeleteNotification(event, item); }}
                                                className="absolute left-3 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-red-100 text-red-600 transition-colors hover:bg-red-600 hover:text-white dark:bg-red-500/15 dark:text-red-400 dark:hover:bg-red-600 dark:hover:text-white"
                                            >
                                                <Trash2 size={15} />
                                            </button>
                                            <div className="flex-1 min-w-0">
                                                {item.type === 'order' ? (
                                                    <div className="mb-1 text-sm font-bold leading-6 text-gray-800 dark:text-white">
                                                        <p className="break-words font-black">{getOrderSourceLabel(item)}</p>
                                                        <p className="break-words font-black">{getOrderProductLabel(item)}</p>
                                                        <p className="break-words">{txt.order_amount} <span dir="ltr" className="font-black">{formatOrderNotificationAmount(item)}</span></p>
                                                    </div>
                                                ) : item.type === 'inventory' ? (
                                                    <div className="mb-1 text-sm font-bold leading-6 text-gray-800 dark:text-white">
                                                        <p className="break-words font-black">مخزون منخفض ⚠️</p>
                                                        <p className="break-words">{item.productName || 'منتج'} — الكمية المتبقية: {Number(item.quantity || 0)}</p>
                                                    </div>
                                                ) : (
                                                    <p className="text-sm font-bold text-gray-800 dark:text-white mb-1">
                                                        رسالة جديدة من: <span className="text-blue-600">{item.name}</span>
                                                    </p>
                                                )}
                                                <div className="flex justify-between items-center">
                                                    {item.type !== 'inventory' && (
                                                        <span className="text-[10px] bg-gray-100 dark:bg-white/10 px-2 py-0.5 rounded text-gray-500 font-mono">
                                                            {item.type === 'order' ? item.orderId : (item.subject || 'بدون موضوع')}
                                                        </span>
                                                    )}
                                                    <span className="text-xs text-gray-400 flex items-center gap-1">
                                                        <Clock size={10} />
                                                        {formatTimeAgo(item.createdAt?.toDate ? item.createdAt.toDate() : (item.date || new Date()))}
                                                    </span>
                                                </div>
                                            </div>
                                            {((item.type === 'order' && isUnreadOrder(item)) || (item.type === 'message' && item.status === 'new')) && (
                                                <div className="shrink-0 self-center">
                                                    <div className="w-2 h-2 bg-blue-500 rounded-full ring-2 ring-white dark:ring-[#1c1c1e]"></div>
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export default AdminNotifications;
