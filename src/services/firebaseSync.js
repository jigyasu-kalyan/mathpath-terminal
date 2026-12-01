import { mergeUniqueById } from './helpers.js';

function getFirebaseEnv() {
  const projectId = process.env.FIREBASE_PROJECT_ID || '';
  const apiKey = process.env.FIREBASE_API_KEY || '';
  return {
    projectId,
    apiKey,
    configured: Boolean(projectId && apiKey),
  };
}

function fromFirestoreFields(fields = {}) {
  const out = {};
  for (const [k, val] of Object.entries(fields)) {
    if ('stringValue' in val) out[k] = val.stringValue;
    else if ('integerValue' in val) out[k] = Number(val.integerValue);
    else if ('doubleValue' in val) out[k] = Number(val.doubleValue);
    else if ('booleanValue' in val) out[k] = Boolean(val.booleanValue);
    else if ('arrayValue' in val) {
      out[k] = (val.arrayValue.values || []).map((v) => v.stringValue ?? '');
    }
  }
  return out;
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string') fields[k] = { stringValue: v };
    else if (typeof v === 'number') {
      fields[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    } else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
    else if (Array.isArray(v)) {
      fields[k] = { arrayValue: { values: v.map((item) => ({ stringValue: String(item) })) } };
    }
  }
  return fields;
}

export async function syncResourcesWithFirebase(store) {
  const env = getFirebaseEnv();
  const local = store.getResources();
  if (!env.configured) {
    return { mode: 'local-sqlite', resources: local };
  }

  try {
    const url = `https://firestore.googleapis.com/v1/projects/${env.projectId}/databases/(default)/documents/resources?key=${env.apiKey}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const remote = (data.documents || []).map((doc) => {
      const id = doc.name.split('/').pop();
      return { id, ...fromFirestoreFields(doc.fields), synced: true };
    });
    for (const item of remote) {
      store.upsertResource(item);
    }
    return {
      mode: 'firebase-rest',
      resources: mergeUniqueById(remote, store.getResources()),
    };
  } catch (err) {
    return { mode: 'local-sqlite', resources: local, error: err.message };
  }
}

export async function pushResourceToFirebase(resource) {
  const env = getFirebaseEnv();
  if (!env.configured) return { synced: false };

  try {
    const url = `https://firestore.googleapis.com/v1/projects/${env.projectId}/databases/(default)/documents/resources/${encodeURIComponent(resource.id)}?key=${env.apiKey}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: toFirestoreFields(resource) }),
    });
    return { synced: res.ok };
  } catch {
    return { synced: false };
  }
}

export async function pushChatMessageToFirebase(domainId, msg, simulateFail = false) {
  if (simulateFail) {
    await new Promise((r) => setTimeout(r, 250));
    throw new Error('Simulated network failure');
  }
  const env = getFirebaseEnv();
  if (!env.configured) {
    await new Promise((r) => setTimeout(r, 180));
    return { ...msg, status: 'delivered' };
  }

  const url = `https://firestore.googleapis.com/v1/projects/${env.projectId}/databases/(default)/documents/domainChats/${encodeURIComponent(domainId)}/messages/${encodeURIComponent(msg.id)}?key=${env.apiKey}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: toFirestoreFields({ ...msg, status: 'delivered' }) }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { ...msg, status: 'delivered' };
}
