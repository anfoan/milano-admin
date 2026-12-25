export const DEFAULT_STORE_URL = 'https://milanoyemen.pages.dev';

export const normalizeStoreUrl = (value = '') => String(value).trim().replace(/\/$/, '');
