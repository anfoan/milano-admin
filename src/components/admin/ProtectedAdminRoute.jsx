import React, { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { Loader2 } from 'lucide-react';
import { getAdminEmails, FALLBACK_ADMIN_EMAILS } from '../../lib/adminEmails';
import { safeSessionGet } from '../../lib/safeStorage';

const ProtectedAdminRoute = ({ children }) => {
    const { currentUser, loading } = useAuth();
    const [adminEmails, setAdminEmails] = useState(null); // null = still loading
    const [showIntro, setShowIntro] = useState(true);
    const introReady = !loading && adminEmails !== null;

    // Allow workers through session storage (no Firebase Auth needed)
    const isWorker = safeSessionGet('isPOSWorkerAuthenticated') === 'true';

    useEffect(() => {
        let mounted = true;
        getAdminEmails().then(list => {
            if (mounted) setAdminEmails(list || FALLBACK_ADMIN_EMAILS);
        });
        return () => { mounted = false; };
    }, []);

    useEffect(() => {
        if (!introReady) return undefined;
        const timer = window.setTimeout(() => setShowIntro(false), 5000);
        return () => window.clearTimeout(timer);
    }, [introReady]);

    if (loading || adminEmails === null) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[#121212]">
                <div className="flex flex-col items-center gap-4">
                    <Loader2 className="w-10 h-10 text-blue-500 animate-spin" />
                    <p className="text-gray-500 font-bold">{isWorker ? 'جاري تحميل لوحة الموظف...' : 'جاري التحقق من الصلاحيات...'}</p>
                </div>
            </div>
        );
    }

    // Firestore list + fallback list (case-insensitive)
    const combined = new Set([...(adminEmails || []), ...FALLBACK_ADMIN_EMAILS]);
    const isAllowedAdmin = currentUser && [...combined].some(e => String(e).toLowerCase() === String(currentUser.email || '').toLowerCase());

    if (!isWorker && !isAllowedAdmin) {
        return <Navigate to="/milano-secure-gate-99" replace />;
    }

    if (showIntro) {
        return (
            <div
                className="relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-[#0b1220] via-[#111827] to-[#1e3a8a] px-6 font-['Cairo']"
                style={{ minHeight: '100vh', background: 'linear-gradient(135deg, #0b1220 0%, #111827 52%, #1e3a8a 100%)' }}
                dir="rtl"
            >
                <div className="absolute -left-24 -top-24 h-72 w-72 rounded-full bg-blue-500/20 blur-3xl" />
                <div className="absolute -bottom-32 -right-24 h-80 w-80 rounded-full bg-indigo-500/20 blur-3xl" />
                <div className="relative flex flex-col items-center text-center">
                    <div
                        className="mb-7 flex h-32 w-32 items-center justify-center rounded-[34px] border border-white/20 bg-white/10 p-2 shadow-2xl shadow-blue-950/50 backdrop-blur-md"
                        style={{ width: 128, height: 128, flex: '0 0 128px', boxSizing: 'border-box' }}
                    >
                        <img
                            src="/admin-new-icon.png"
                            alt="شعار ميلانو"
                            className="h-full w-full rounded-[27px] object-cover"
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        />
                    </div>
                    <h1 className="text-3xl font-black tracking-tight text-white">ميلانو</h1>
                    <p className="mt-2 text-sm font-bold text-blue-100">جاري تجهيز لوحة التحكم</p>
                    <div className="mt-7 h-1.5 w-28 overflow-hidden rounded-full bg-white/15" dir="rtl">
                        <div className="h-full w-0 rounded-full bg-blue-300" style={{ animation: 'milanoIntroProgress 5s linear forwards' }} />
                    </div>
                </div>
                <style>{`@keyframes milanoIntroProgress { from { width: 0; } to { width: 100%; } }`}</style>
            </div>
        );
    }

    return children;
};

export default ProtectedAdminRoute;
