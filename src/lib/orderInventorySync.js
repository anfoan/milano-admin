import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from './firebase';
import { isCompletedOrderStatus } from './walletRewards';
import { getCanonicalSizeStocks, getSizeStocksTotal, toStockNumber } from './stockUtils';
import { notifyAdminOfInventoryChanges } from './pushEvent';

const itemSize = item => item?.selectedSize || item?.size || '';
const normalizeSize = value => String(value ?? '')
    .replace(/[٠-٩]/g, digit => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit))
    .replace(/^\s*مقاس\s*/i, '')
    .replace(/[：:]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
const resolveSizeKey = (sizeStocks, requestedSize) => {
    if (Object.prototype.hasOwnProperty.call(sizeStocks, requestedSize)) return requestedSize;
    const normalized = normalizeSize(requestedSize);
    return Object.keys(sizeStocks).find(key => normalizeSize(key) === normalized) || null;
};
const groupedItems = items => {
    const groups = new Map();
    (items || []).forEach(item => {
        if (!item?.id) return;
        const group = groups.get(item.id) || { total: 0, bySize: {} };
        const quantity = Math.max(0, Number(item.quantity) || 0);
        group.total += quantity;
        const size = itemSize(item);
        if (size) group.bySize[size] = (group.bySize[size] || 0) + quantity;
        groups.set(item.id, group);
    });
    return groups;
};

/**
 * Inventory is committed only when an order becomes completed. A transition
 * away from completed reverses exactly the previous committed quantity.
 */
export const syncOrderInventoryForStatus = async (orderId, nextStatus) => {
    const orderRef = doc(db, 'orders', orderId);
    const shouldCommit = isCompletedOrderStatus(nextStatus);
    const result = await runTransaction(db, async transaction => {
        const orderSnap = await transaction.get(orderRef);
        if (!orderSnap.exists()) return { synced: false, reason: 'order-missing' };
        const order = orderSnap.data();
        const wasCommitted = order.inventoryCommitted === true ||
            (order.inventoryCommitted === undefined && isCompletedOrderStatus(order.status));

        if (wasCommitted === shouldCommit) {
            transaction.update(orderRef, { status: nextStatus, inventoryCommitted: shouldCommit, updatedAt: serverTimestamp() });
            return { synced: false, reason: 'already-in-target-state' };
        }

        const groups = groupedItems(order.cartItems);
        const productIds = [...groups.keys()];
        const productRefs = productIds.map(id => doc(db, 'products', id));
        // Firestore transactions require every read to finish before any write.
        // Read product documents sequentially so status changes cannot abort
        // before the inventory update on browsers with strict transaction checks.
        const productSnaps = [];
        for (const productRef of productRefs) {
            productSnaps.push(await transaction.get(productRef));
        }
        const inventoryChanges = [];

        productSnaps.forEach((snap, index) => {
            if (!snap.exists()) throw new Error(`PRODUCT_NOT_FOUND:${productIds[index]}`);
            const product = snap.data();
            const group = groups.get(productIds[index]);
            const hasSizes = product.sizeStocks && Object.keys(product.sizeStocks).length > 0;
            const currentSizes = hasSizes ? (getCanonicalSizeStocks(product) || { ...product.sizeStocks }) : null;
            const currentStock = hasSizes
                ? Object.values(currentSizes).reduce((sum, value) => sum + Math.max(0, toStockNumber(value)), 0)
                : Math.max(0, toStockNumber(product.stock));
            const direction = shouldCommit ? -1 : 1;
            let nextStock;

            if (hasSizes) {
                Object.entries(group.bySize).forEach(([size, quantity]) => {
                    const resolvedKey = resolveSizeKey(currentSizes, size);
                    if (!resolvedKey) throw new Error(`SIZE_NOT_FOUND:${productIds[index]}:${size}`);
                    const next = toStockNumber(currentSizes[resolvedKey]) + direction * quantity;
                    if (next < 0) throw new Error(`INSUFFICIENT_SIZE_STOCK:${productIds[index]}:${resolvedKey}`);
                    currentSizes[resolvedKey] = next;
                });
                nextStock = getSizeStocksTotal(product, currentSizes) ?? Object.values(currentSizes).reduce((sum, value) => sum + Math.max(0, toStockNumber(value)), 0);
                transaction.update(productRefs[index], {
                    sizeStocks: currentSizes,
                    stock: nextStock
                });
            } else {
                nextStock = currentStock + direction * group.total;
                if (nextStock < 0) throw new Error(`INSUFFICIENT_STOCK:${productIds[index]}`);
                transaction.update(productRefs[index], { stock: nextStock });
            }
            inventoryChanges.push({ id: productIds[index], name: product.title || product.name || 'منتج', image: product.mainImage || product.image || '', quantity: nextStock });
        });

        transaction.update(orderRef, {
            status: nextStatus,
            inventoryCommitted: shouldCommit,
            inventorySyncedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        return { synced: true, committed: shouldCommit, inventoryChanges };
    });
    if (result?.synced && result.inventoryChanges?.length) {
        void notifyAdminOfInventoryChanges(result.inventoryChanges, 'order-sync');
    }
    return result;
};

/**
 * Updates an order and reconciles the inventory delta when its committed items
 * are edited. A positive delta restores stock; a negative delta consumes stock.
 */
export const updateOrderWithInventoryReconciliation = async (orderId, nextCartItems, orderUpdates = {}) => {
    const orderRef = doc(db, 'orders', orderId);
    const result = await runTransaction(db, async transaction => {
        const orderSnap = await transaction.get(orderRef);
        if (!orderSnap.exists()) return { synced: false, reason: 'order-missing' };
        const order = orderSnap.data();
        const committed = order.inventoryCommitted === true ||
            (order.inventoryCommitted === undefined && isCompletedOrderStatus(order.status));

        if (!committed) {
            transaction.update(orderRef, { ...orderUpdates, updatedAt: serverTimestamp() });
            return { synced: false, reason: 'inventory-not-committed' };
        }

        const previousGroups = groupedItems(order.cartItems);
        const nextGroups = groupedItems(nextCartItems);
        const productIds = [...new Set([...previousGroups.keys(), ...nextGroups.keys()])];
        const productRefs = productIds.map(id => doc(db, 'products', id));
        const productSnaps = [];
        for (const productRef of productRefs) productSnaps.push(await transaction.get(productRef));
        const inventoryChanges = [];

        productSnaps.forEach((snap, index) => {
            if (!snap.exists()) throw new Error(`PRODUCT_NOT_FOUND:${productIds[index]}`);
            const product = snap.data();
            const previous = previousGroups.get(productIds[index]) || { total: 0, bySize: {} };
            const next = nextGroups.get(productIds[index]) || { total: 0, bySize: {} };
            const hasSizes = product.sizeStocks && Object.keys(product.sizeStocks).length > 0;
            if (hasSizes) {
                const currentSizes = getCanonicalSizeStocks(product) || { ...product.sizeStocks };
                const sizeKeys = new Set([...Object.keys(previous.bySize), ...Object.keys(next.bySize)]);
                for (const size of sizeKeys) {
                    const resolvedKey = resolveSizeKey(currentSizes, size);
                    if (!resolvedKey) throw new Error(`SIZE_NOT_FOUND:${productIds[index]}:${size}`);
                    const delta = (previous.bySize[size] || 0) - (next.bySize[size] || 0);
                    const quantity = toStockNumber(currentSizes[resolvedKey]) + delta;
                    if (quantity < 0) throw new Error(`INSUFFICIENT_SIZE_STOCK:${productIds[index]}:${resolvedKey}`);
                    currentSizes[resolvedKey] = quantity;
                }
                const stock = getSizeStocksTotal(product, currentSizes) ?? Object.values(currentSizes).reduce((sum, value) => sum + Math.max(0, toStockNumber(value)), 0);
                transaction.update(productRefs[index], { sizeStocks: currentSizes, stock });
                inventoryChanges.push({ id: productIds[index], name: product.title || product.name || 'منتج', image: product.mainImage || product.image || '', quantity: stock });
            } else {
                const stock = toStockNumber(product.stock) + previous.total - next.total;
                if (stock < 0) throw new Error(`INSUFFICIENT_STOCK:${productIds[index]}`);
                transaction.update(productRefs[index], { stock });
                inventoryChanges.push({ id: productIds[index], name: product.title || product.name || 'منتج', image: product.mainImage || product.image || '', quantity: stock });
            }
        });

        transaction.update(orderRef, { ...orderUpdates, updatedAt: serverTimestamp(), inventoryCommitted: true });
        return { synced: true, inventoryChanges };
    });
    if (result?.synced && result.inventoryChanges?.length) {
        void notifyAdminOfInventoryChanges(result.inventoryChanges, 'order-sync');
    }
    return result;
};
