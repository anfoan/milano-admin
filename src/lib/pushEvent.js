import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { db } from './firebase';

const ADMIN_PUSH_EVENT_ENDPOINT = 'https://milano-admin.pages.dev/api/push/event';

const send = (payload) => fetch(ADMIN_PUSH_EVENT_ENDPOINT, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
  keepalive: true
}).catch(() => undefined);

export const notifyAdminOfInventoryChanges = (changes = [], source = 'inventory') => {
  const validChanges = changes
    .filter(change => change?.id && Number.isFinite(Number(change.quantity)) && Number(change.quantity) >= 0)
    .filter(change => Number(change.quantity) <= 5);

  const events = validChanges.map(change => send({
      type: 'inventory',
      source,
      product: {
        id: change.id,
        name: change.name,
        quantity: Number(change.quantity),
        image: change.image || change.mainImage || ''
      }
    }));
  const bellNotifications = validChanges.map(change => addDoc(collection(db, 'admin_notifications'), {
    type: 'inventory',
    source,
    productId: change.id,
    productName: change.name || 'منتج',
    quantity: Number(change.quantity),
    image: change.image || change.mainImage || '',
    adminViewed: false,
    createdAt: serverTimestamp()
  }));

  return Promise.allSettled([...events, ...bellNotifications]);
};

export const notifyAdminOfNewMessage = (message) => {
  if (!message?.id) return Promise.resolve();
  return send({
    type: 'message',
    message: {
      id: message.id,
      name: message.name,
      subject: message.subject
    }
  });
};
