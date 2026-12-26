import React, { useEffect, useRef, useState } from 'react';
import { Film, Upload, Trash2, X, ArrowRight, ArrowLeft, Loader2, Play, Volume2, VolumeX, Power, Search, GripVertical, Save, Package } from 'lucide-react';
import { collection, deleteDoc, doc, onSnapshot, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { uploadVideoToCloudinary } from '../../services/uploadService';

const optimizeVideoUrl = (url) => {
    if (!url || typeof url !== 'string') return url;
    if (!url.includes('res.cloudinary.com') || !url.includes('/upload/')) return url;
    return url.replace('/upload/', '/upload/q_90,vc_auto,h_1080,c_limit/');
};

const VideoShowcaseManager = ({ lang = 'ar', mode = 'videos', onBack }) => {
    const inputRef = useRef(null);
    const [videos, setVideos] = useState([]);
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState('');
    const [selectedVideo, setSelectedVideo] = useState(null);
    const [selectedMuted, setSelectedMuted] = useState(true);
    const [products, setProducts] = useState([]);
    const [selectedProductIds, setSelectedProductIds] = useState([]);
    const [productSearch, setProductSearch] = useState('');
    const [savingNewArrivals, setSavingNewArrivals] = useState(false);
    const [hasUnsavedNewArrivals, setHasUnsavedNewArrivals] = useState(false);
    const [draggedNewArrivalIndex, setDraggedNewArrivalIndex] = useState(null);
    const [draggedVideoIndex, setDraggedVideoIndex] = useState(null);
    const [hasUnsavedVideoOrder, setHasUnsavedVideoOrder] = useState(false);
    const [savingVideoOrder, setSavingVideoOrder] = useState(false);
    const isRTL = lang === 'ar';

    useEffect(() => onSnapshot(collection(db, 'promotional_videos'), snap => {
        setVideos(snap.docs.map(item => ({ id: item.id, ...item.data() }))
            .sort((a, b) => {
                const orderDifference = Number(a.order ?? 0) - Number(b.order ?? 0);
                if (orderDifference !== 0) return orderDifference;
                const aTime = a.createdAt?.seconds || a.createdAt?._seconds || 0;
                const bTime = b.createdAt?.seconds || b.createdAt?._seconds || 0;
                return aTime - bTime;
            }));
    }, err => { console.error(err); setError('تعذر تحميل الفيديوهات'); }), []);

    useEffect(() => {
        const unsubscribeProducts = onSnapshot(collection(db, 'products'), snap => {
            setProducts(snap.docs.map(item => ({ id: item.id, ...item.data() })));
        }, err => { console.error(err); setError('تعذر تحميل المنتجات'); });
        const unsubscribeNewArrivals = onSnapshot(doc(db, 'settings', 'new_arrivals'), snap => {
            const ids = snap.exists() && Array.isArray(snap.data()?.productIds) ? snap.data().productIds : [];
            setSelectedProductIds(ids.slice(0, 10));
            setHasUnsavedNewArrivals(false);
        }, err => { console.error(err); setError('تعذر تحميل منتجات جديدنا وصل'); });
        return () => { unsubscribeProducts(); unsubscribeNewArrivals(); };
    }, []);

    const selectedProducts = selectedProductIds
        .map(id => products.find(product => product.id === id))
        .filter(Boolean);
    const availableProducts = products.filter(product => {
        if (selectedProductIds.includes(product.id)) return false;
        const query = productSearch.trim().toLowerCase();
        if (!query) return true;
        return [product.name, product.code, product.barcode].some(value => String(value || '').toLowerCase().includes(query));
    });
    const toggleNewArrivalProduct = (id) => {
        setHasUnsavedNewArrivals(true);
        setSelectedProductIds(current => current.includes(id)
            ? current.filter(itemId => itemId !== id)
            : (current.length >= 10 ? current : [...current, id]));
    };
    const dropNewArrivalProduct = (targetIndex) => {
        if (draggedNewArrivalIndex === null || draggedNewArrivalIndex === targetIndex) return;
        setHasUnsavedNewArrivals(true);
        setSelectedProductIds(current => {
            const next = [...current];
            const [movedId] = next.splice(draggedNewArrivalIndex, 1);
            next.splice(targetIndex, 0, movedId);
            return next;
        });
        setDraggedNewArrivalIndex(null);
    };
    const saveNewArrivals = async () => {
        setSavingNewArrivals(true);
        try {
            await setDoc(doc(db, 'settings', 'new_arrivals'), {
                productIds: selectedProductIds.slice(0, 10),
                updatedAt: serverTimestamp()
            }, { merge: true });
            setHasUnsavedNewArrivals(false);
        } catch (err) {
            console.error(err);
            setError(`تعذر حفظ منتجات جديدنا وصل: ${err.message || 'تحقق من صلاحيات Firebase'}`);
        } finally {
            setSavingNewArrivals(false);
        }
    };

    const handleUpload = async (event) => {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (!files.length) return;
        setError(''); setUploading(true);
        try {
            for (const file of files) {
                if (!file.type.startsWith('video/')) throw new Error('يرجى اختيار ملف فيديو فقط');
                const url = await uploadVideoToCloudinary(file, `milano-reel-${Date.now()}`);
                if (!url) throw new Error('فشل رفع الفيديو');
                const ref = doc(collection(db, 'promotional_videos'));
                await setDoc(ref, { url, title: file.name, order: videos.length, active: true, createdAt: serverTimestamp() });
            }
        } catch (err) { console.error(err); setError(err.message || 'تعذر رفع الفيديو'); }
        finally { setUploading(false); }
    };
    const removeVideo = async (id) => {
        if (!window.confirm('هل أنت متأكد من حذف هذا الفيديو؟')) return;
        await deleteDoc(doc(db, 'promotional_videos', id));
    };
    const toggleVideo = async (video) => {
        try {
            await updateDoc(doc(db, 'promotional_videos', video.id), { active: video.active === false });
        } catch (err) {
            console.error(err);
            setError('تعذر تغيير حالة الفيديو');
        }
    };
    const dropVideo = (targetIndex) => {
        if (draggedVideoIndex === null || draggedVideoIndex === targetIndex) return;
        setVideos(current => {
            const next = [...current];
            const [movedVideo] = next.splice(draggedVideoIndex, 1);
            next.splice(targetIndex, 0, movedVideo);
            return next;
        });
        setHasUnsavedVideoOrder(true);
        setDraggedVideoIndex(null);
    };
    const saveVideoOrder = async () => {
        setSavingVideoOrder(true);
        try {
            await Promise.all(videos.map((video, index) => updateDoc(doc(db, 'promotional_videos', video.id), { order: index })));
            setHasUnsavedVideoOrder(false);
        } catch (err) {
            console.error(err);
            setError('تعذر حفظ ترتيب الفيديوهات');
        } finally {
            setSavingVideoOrder(false);
        }
    };

    return <div className="space-y-5 font-['Cairo']" dir={isRTL ? 'rtl' : 'ltr'}>
        <div className="rounded-[22px] border border-blue-400/30 bg-gradient-to-l from-[#172d69] to-[#13204b] text-white p-4 md:p-5 flex flex-col md:flex-row items-center justify-between gap-4 shadow-lg">
            <div className="flex items-center gap-3 text-center md:text-right">
                <div className="w-12 h-12 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center"><Film size={25} /></div>
                <div><div className="flex items-center gap-2 justify-center md:justify-start"><h2 className="text-lg md:text-xl font-black">{mode === 'new-arrivals' ? 'جديدنا وصل 🔥' : 'إضافة فيديوهات متحركة'}</h2><span className="text-[10px] bg-blue-400/30 px-2 py-1 rounded-full font-black">{mode === 'new-arrivals' ? 'اختيار المنتجات' : 'ريلز المتجر'}</span></div><p className="text-blue-100/80 text-xs font-bold mt-1">{mode === 'new-arrivals' ? 'اختر المنتجات ورتبها لتظهر في بطاقة جديدنا وصل داخل المتجر.' : 'أضف فيديوهات صامتة لعرضها في نهاية أقسام المنتجات داخل المتجر.'}</p></div>
            </div>
            <button onClick={onBack} className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 font-black text-xs flex items-center gap-2">العودة لقائمة المنتجات <ArrowLeft size={16} /></button>
        </div>
        <div className="bg-white dark:bg-[#15171b] rounded-[22px] border border-gray-100 dark:border-white/10 p-5 shadow-sm">
            {mode === 'new-arrivals' && <div className="mb-5 rounded-2xl border border-orange-200 bg-gradient-to-l from-orange-50 to-amber-50 p-4 dark:border-orange-400/20 dark:from-orange-400/10 dark:to-amber-400/5">
                <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div>
                        <h3 className="font-black text-gray-900 dark:text-white">جديدنا وصل 🔥</h3>
                        <p className="mt-1 text-xs font-bold text-gray-500 dark:text-gray-400">اختر 10 منتجات فقط وحدد ترتيب ظهورها في بطاقة المتجر.</p>
                    </div>
                    {hasUnsavedNewArrivals && <button type="button" onClick={saveNewArrivals} disabled={savingNewArrivals} className="inline-flex items-center justify-center gap-2 rounded-xl bg-orange-500 px-4 py-2.5 text-xs font-black text-white shadow-sm transition hover:bg-orange-600 disabled:opacity-60">
                        {savingNewArrivals ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} حفظ الترتيب
                    </button>}
                </div>
                <div className="relative mt-4">
                    <Search size={16} className="absolute right-3 top-3 text-gray-400" />
                    <input type="text" value={productSearch} onChange={event => setProductSearch(event.target.value)} placeholder="ابحث في جميع منتجات المتجر..." className="h-10 w-full rounded-xl border border-orange-100 bg-white py-2 pr-9 pl-3 text-xs font-bold text-gray-900 outline-none focus:border-orange-400 dark:border-white/10 dark:bg-white/5 dark:text-white" />
                </div>
                <div className="mt-3 flex items-center justify-between text-[11px] font-black text-gray-500 dark:text-gray-400">
                    <span>المحدد: {selectedProductIds.length} / 10</span>
                    <span>اضغط على المنتج للإضافة أو الإزالة</span>
                </div>
                {error && <div className="mt-3 rounded-xl bg-red-50 p-3 text-xs font-bold text-red-600 dark:bg-red-400/10 dark:text-red-300">{error}</div>}
                {selectedProducts.length > 0 && <>
                <p className="mt-4 text-xs font-black text-gray-700 dark:text-gray-200">المنتجات المختارة</p>
                <div className="mt-2 grid max-h-60 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                    {selectedProducts.map((product, index) => <button type="button" key={product.id} onClick={() => toggleNewArrivalProduct(product.id)} className="flex items-center gap-2 rounded-xl border border-orange-400 bg-orange-100/70 p-2 text-right transition dark:border-orange-400/60 dark:bg-orange-400/15">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-100 dark:bg-white/10">{product.mainImage || product.image ? <img src={product.mainImage || product.image} alt="" className="h-full w-full object-cover" /> : <Package size={17} className="text-gray-400" />}</span>
                        <span className="min-w-0 flex-1"><span className="block truncate text-xs font-black text-gray-800 dark:text-white">{product.name || 'منتج بدون اسم'}</span><span className="text-[10px] font-bold text-gray-400">الترتيب {index + 1}</span></span><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-orange-500 text-[10px] font-black text-white">{index + 1}</span>
                    </button>)}
                </div>
                </>}
                <p className="mt-4 text-xs font-black text-gray-700 dark:text-gray-200">المنتجات غير المختارة</p>
                <div className="mt-2 grid max-h-60 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                    {availableProducts.map(product => {
                        return <button type="button" key={product.id} onClick={() => toggleNewArrivalProduct(product.id)} className="flex items-center gap-2 rounded-xl border border-gray-100 bg-white p-2 text-right transition hover:border-orange-200 dark:border-white/10 dark:bg-white/5">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-100 dark:bg-white/10">{product.mainImage || product.image ? <img src={product.mainImage || product.image} alt="" className="h-full w-full object-cover" /> : <Package size={17} className="text-gray-400" />}</span>
                            <span className="min-w-0 flex-1"><span className="block truncate text-xs font-black text-gray-800 dark:text-white">{product.name || 'منتج بدون اسم'}</span><span className="text-[10px] font-bold text-gray-400">غير محدد</span></span>
                        </button>;
                    })}
                    {!availableProducts.length && <p className="col-span-full py-6 text-center text-xs font-bold text-gray-400">لا توجد منتجات مطابقة للبحث</p>}
                </div>
                {selectedProducts.length > 0 && <div className="mt-4 space-y-2 border-t border-orange-100 pt-3 dark:border-white/10">
                    <p className="text-xs font-black text-gray-700 dark:text-gray-200">ترتيب العرض في المتجر</p>
                    {selectedProducts.map((product, index) => <div key={product.id} draggable onDragStart={() => setDraggedNewArrivalIndex(index)} onDragOver={event => event.preventDefault()} onDrop={() => dropNewArrivalProduct(index)} className="flex cursor-grab items-center gap-2 rounded-xl bg-white p-2 shadow-sm active:cursor-grabbing dark:bg-white/5">
                        <GripVertical size={15} className="text-gray-400" /><span className="flex h-6 w-6 items-center justify-center rounded-full bg-orange-500 text-[10px] font-black text-white">{index + 1}</span><span className="min-w-0 flex-1 truncate text-xs font-black text-gray-800 dark:text-white">{product.name}</span>
                        <button type="button" onClick={() => { setHasUnsavedNewArrivals(true); setSelectedProductIds(current => current.filter(itemId => itemId !== product.id)); }} className="rounded-lg bg-red-500 p-1.5 text-white shadow-sm transition hover:bg-red-600" aria-label="حذف المنتج من الترتيب"><Trash2 size={15} /></button>
                    </div>)}
                </div>}
            </div>}
            {mode !== 'new-arrivals' && <>
            <div className="flex flex-col md:flex-row items-center justify-between gap-4 border-b border-gray-100 dark:border-white/10 pb-5">
                <div><h3 className="font-black text-gray-900 dark:text-white">إضافة فيديو جديد للمتجر</h3><p className="text-xs text-gray-400 font-bold mt-1">MP4 أو WebM — فيديو صامت — يتم رفع الملفات الكبيرة على أجزاء تلقائياً</p></div>
                <button disabled={uploading} onClick={() => inputRef.current?.click()} className="px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black text-sm flex items-center gap-2 disabled:opacity-60">{uploading ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />} {uploading ? 'جارٍ الرفع...' : 'رفع فيديوهات جديدة'}</button>
                <input ref={inputRef} type="file" accept="video/mp4,video/webm,video/quicktime" multiple hidden onChange={handleUpload} />
            </div>
            {error && <div className="mt-4 p-3 rounded-xl bg-red-50 text-red-600 font-bold text-sm">{error}</div>}
            <div className="mt-5 rounded-2xl border border-blue-100 bg-blue-50/60 p-4 dark:border-blue-400/20 dark:bg-blue-400/5">
                <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div>
                        <h3 className="text-sm font-black text-gray-900 dark:text-white">ترتيب ظهور الفيديوهات</h3>
                        <p className="mt-1 text-xs font-bold text-gray-500 dark:text-gray-400">اسحب الفيديو إلى الموقع الذي تريده ليظهر بنفس الترتيب داخل المتجر.</p>
                    </div>
                    {hasUnsavedVideoOrder && <button type="button" onClick={saveVideoOrder} disabled={savingVideoOrder} className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-black text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-60">
                        {savingVideoOrder ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} حفظ الترتيب
                    </button>}
                </div>
                {videos.length > 0 && <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {videos.map((video, index) => <div key={`order-${video.id}`} draggable onDragStart={() => setDraggedVideoIndex(index)} onDragOver={event => event.preventDefault()} onDrop={() => dropVideo(index)} className="flex cursor-grab items-center gap-2 rounded-xl border border-blue-100 bg-white p-2 shadow-sm active:cursor-grabbing dark:border-white/10 dark:bg-white/5">
                        <GripVertical size={16} className="shrink-0 text-gray-400" />
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[10px] font-black text-white">{index + 1}</span>
                        <span className="min-w-0 flex-1 truncate text-xs font-black text-gray-800 dark:text-white">{video.title || 'فيديو المتجر'}</span>
                    </div>)}
                </div>}
            </div>
            <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                {videos.map((video, index) => <div key={video.id} className={`relative overflow-hidden rounded-2xl bg-gray-900 aspect-[9/16] border ${video.active === false ? 'border-red-300 opacity-70' : 'border-gray-200 dark:border-white/10'} group`}>
                    <button type="button" onClick={() => { setSelectedVideo(video); setSelectedMuted(true); }} className="absolute inset-0 z-10 cursor-pointer" aria-label="فتح الفيديو" />
                    <video src={optimizeVideoUrl(video.url)} muted loop playsInline autoPlay preload="auto" className="w-full h-full object-cover" />
                    <div className="absolute left-1/2 top-2 z-20 -translate-x-1/2 rounded-full bg-blue-600/95 px-3 py-1 text-[10px] font-black text-white shadow-lg backdrop-blur-sm">الترتيب {index + 1}</div>
                    <div className="absolute inset-x-2 top-2 z-20 flex justify-between items-center"><button type="button" onClick={() => toggleVideo(video)} className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[9px] font-black text-white ${video.active === false ? 'bg-red-500' : 'bg-emerald-500'}`}><Power size={12} />{video.active === false ? 'معطل' : 'نشط'}</button><button type="button" onClick={() => removeVideo(video.id)} className="w-8 h-8 rounded-lg bg-red-500/90 text-white flex items-center justify-center"><Trash2 size={15} /></button></div>
                    <div className="absolute inset-x-2 bottom-2 z-20 rounded-lg bg-black/60 text-white text-[10px] font-bold p-2 truncate">{video.title || 'فيديو المتجر'}</div>
                    <div className="absolute inset-0 z-10 pointer-events-none flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"><Play size={28} className="text-white drop-shadow" /></div>
                </div>)}
                {!videos.length && <div className="col-span-full py-12 text-center text-gray-400 font-bold"><Film size={42} className="mx-auto mb-3 opacity-30" />لا توجد فيديوهات مضافة بعد</div>}
            </div>
            </>}
        </div>
        {selectedVideo && <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" onClick={() => setSelectedVideo(null)}>
            <div className="relative h-[min(84vh,720px)] w-[min(92vw,460px)] overflow-hidden rounded-[24px] bg-black shadow-2xl ring-1 ring-white/20" onClick={event => event.stopPropagation()}>
                <video src={optimizeVideoUrl(selectedVideo.url)} autoPlay loop playsInline muted={selectedMuted} controls={!selectedMuted} preload="auto" className="h-full w-full object-contain" />
                <button type="button" onClick={() => setSelectedVideo(null)} className="absolute left-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white"><X size={19} /></button>
                <button type="button" onClick={() => setSelectedMuted(value => !value)} className="absolute bottom-3 left-3 inline-flex items-center gap-1 rounded-xl bg-black/65 px-3 py-2 text-xs font-black text-white">{selectedMuted ? <><VolumeX size={16} /> صامت</> : <><Volume2 size={16} /> تشغيل الصوت</>}</button>
            </div>
        </div>}
    </div>;
};
export default VideoShowcaseManager;
