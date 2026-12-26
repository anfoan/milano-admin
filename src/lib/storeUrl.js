export const DEFAULT_STORE_URL = 'https://milanoyemen.vercel.app';

export const normalizeStoreUrl = (value = '') => String(value).trim().replace(/\/$/, '');
