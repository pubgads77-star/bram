import { initializeApp } from 'firebase/app';
import {
  initializeAuth,
  inMemoryPersistence,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  initializeFirestore,
  type FirestoreSettings,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
const firestoreSettings: FirestoreSettings = {
  experimentalForceLongPolling: true,
  experimentalLongPollingOptions: { timeoutSeconds: 15 },
  ...({ useFetchStreams: false } as Partial<FirestoreSettings>),
};

export const db =
  databaseId === '(default)'
    ? initializeFirestore(app, firestoreSettings)
    : initializeFirestore(app, firestoreSettings, databaseId);
export const auth = initializeAuth(app, {
  persistence: inMemoryPersistence,
});

export const BOOTSTRAP_ADMIN_EMAIL = 'bram.h.m@gmail.com';
export const BOOTSTRAP_ADMIN_UID = 'nAJ5zjwLc6S0qFVhC42pDVphOOF2';
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIREBASE_DATABASE_ID = databaseId;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'site_config', 'content'));
    return true;
  } catch {
    return false;
  }
}
