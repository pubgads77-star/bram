import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  EmailAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  type User,
} from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import {
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  BOOTSTRAP_ADMIN_UID,
  db,
} from '../firebase';

export type AuthActionError =
  | 'INVALID_CREDENTIALS'
  | 'UNAUTHORIZED'
  | 'USER_DISABLED'
  | 'UNAUTHORIZED_DOMAIN'
  | 'TOO_MANY_REQUESTS'
  | 'NETWORK'
  | 'WRONG_PASSWORD'
  | 'WEAK_PASSWORD'
  | 'OPERATION_NOT_ALLOWED'
  | 'USER_NOT_FOUND'
  | 'REQUIRES_RECENT_LOGIN'
  | 'EMAIL_ALREADY_VERIFIED'
  | 'FAILED';

export type AuthErrorContext = 'login' | 'passwordChange' | 'reset' | 'verify';

export interface AuthActionResult {
  ok: boolean;
  error?: AuthActionError;
}

export interface FirebaseAuthContextValue {
  user: User | null;
  emailVerified: boolean;
  authReady: boolean;
  isAdmin: boolean;
  isCheckingAdmin: boolean;
  signInWithEmail: (email: string, password: string) => Promise<AuthActionResult>;
  changeAdminPassword: (
    currentPassword: string,
    newPassword: string
  ) => Promise<AuthActionResult>;
  sendAdminPasswordReset: (
    email: string,
    lang?: 'ar' | 'en'
  ) => Promise<AuthActionResult>;
  sendAdminVerificationEmail: (lang?: 'ar' | 'en') => Promise<AuthActionResult>;
  refreshAdminUser: () => Promise<boolean>;
  signOutAdmin: () => Promise<void>;
}

const FirebaseAuthContext = createContext<FirebaseAuthContextValue | null>(null);

function mapFirebaseAuthError(err: unknown): AuthActionError {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
    case 'auth/invalid-email':
    case 'auth/missing-email':
    case 'auth/missing-password':
      return 'INVALID_CREDENTIALS';
    case 'auth/wrong-password':
      return 'WRONG_PASSWORD';
    case 'auth/user-not-found':
      return 'USER_NOT_FOUND';
    case 'auth/user-disabled':
      return 'USER_DISABLED';
    case 'auth/weak-password':
      return 'WEAK_PASSWORD';
    case 'auth/too-many-requests':
    case 'auth/quota-exceeded':
      return 'TOO_MANY_REQUESTS';
    case 'auth/network-request-failed':
      return 'NETWORK';
    case 'auth/operation-not-allowed':
      return 'OPERATION_NOT_ALLOWED';
    case 'auth/unauthorized-domain':
    case 'auth/invalid-continue-uri':
    case 'auth/unauthorized-continue-uri':
      return 'UNAUTHORIZED_DOMAIN';
    case 'auth/requires-recent-login':
      return 'REQUIRES_RECENT_LOGIN';
    default:
      return 'FAILED';
  }
}

export function getAuthErrorMessage(
  error: AuthActionError | undefined,
  lang: 'ar' | 'en',
  context: AuthErrorContext
): string {
  const isAr = lang === 'ar';
  switch (error) {
    case 'UNAUTHORIZED':
      return isAr
        ? 'هذا البريد الإلكتروني غير مخوّل للدخول إلى لوحة الإدارة.'
        : 'This email is not authorized to access the admin panel.';
    case 'USER_DISABLED':
      return isAr
        ? 'تم تعطيل هذا الحساب من قِبل إدارة النظام. راجع إعدادات Firebase Authentication.'
        : 'This account has been disabled in Firebase Authentication.';
    case 'UNAUTHORIZED_DOMAIN':
      return isAr
        ? 'نطاق الاستضافة الحالي غير مضاف في Authorized domains داخل Firebase Console. أضف النطاق ثم أعد المحاولة.'
        : 'This domain is not listed under Authorized domains in Firebase Console.';
    case 'OPERATION_NOT_ALLOWED':
      return isAr
        ? 'تسجيل الدخول بالبريد وكلمة المرور غير مفعّل في Firebase Console ← Authentication ← Sign-in method.'
        : 'Email/Password sign-in is disabled in Firebase Console.';
    case 'TOO_MANY_REQUESTS':
      return isAr
        ? 'تم تجاوز عدد المحاولات المسموح بها مؤقتاً. انتظر قليلاً ثم أعد المحاولة.'
        : 'Too many attempts. Please wait a moment and try again.';
    case 'NETWORK':
      return isAr
        ? 'تعذّر الاتصال بخدمة المصادقة. تحقّق من اتصال الإنترنت وحاول مجدداً.'
        : 'Unable to reach authentication service. Check your internet connection.';
    case 'REQUIRES_RECENT_LOGIN':
      return isAr
        ? 'لأسباب أمنية، يرجى تسجيل الخروج ثم الدخول مجدداً قبل تنفيذ هذه العملية.'
        : 'For security reasons, please sign out and sign back in first.';
    case 'WEAK_PASSWORD':
      return isAr
        ? 'كلمة المرور ضعيفة؛ اختر كلمة مرور من 8 خانات على الأقل تجمع بين حروف وأرقام ورموز.'
        : 'Password is too weak. Use at least 8 characters with letters, numbers, and symbols.';
    case 'EMAIL_ALREADY_VERIFIED':
      return isAr
        ? 'تم توثيق البريد الإلكتروني مسبقاً.'
        : 'Your email address is already verified.';
    case 'WRONG_PASSWORD':
    case 'INVALID_CREDENTIALS':
    case 'USER_NOT_FOUND':
      if (context === 'passwordChange') {
        return isAr
          ? 'كلمة المرور الحالية غير صحيحة.'
          : 'Current password is incorrect.';
      }
      if (context === 'reset') {
        return isAr
          ? 'يرجى التأكد من إدخال بريد إلكتروني صحيح.'
          : 'Please make sure you entered a valid email address.';
      }
      return isAr
        ? 'البريد الإلكتروني أو كلمة المرور غير صحيحة.'
        : 'Incorrect email address or password.';
    default:
      if (context === 'passwordChange') {
        return isAr
          ? 'تعذّر تحديث كلمة المرور الآن. حاول مرة أخرى.'
          : 'Could not update password right now. Please try again.';
      }
      if (context === 'reset') {
        return isAr
          ? 'تعذّر إرسال رابط إعادة التعيين حالياً. تأكد من صحة البريد وإعدادات النطاق.'
          : 'Could not send reset link right now. Verify email and domain settings.';
      }
      if (context === 'verify') {
        return isAr
          ? 'تعذّر إرسال رسالة التوثيق الآن. انتظر قليلاً ثم أعد المحاولة.'
          : 'Could not send verification email right now. Please try again shortly.';
      }
      return isAr
        ? 'تعذّر تسجيل الدخول حالياً. يرجى المحاولة مرة أخرى.'
        : 'Could not sign in right now. Please try again.';
  }
}

async function checkIsAdminUser(user: User | null): Promise<boolean> {
  if (!user) return false;
  // Mirror firestore.rules strictly: bootstrap UID is allowed directly;
  // every other account must have a verified email AND match bootstrap email or /admins/{uid}.
  if (user.uid === BOOTSTRAP_ADMIN_UID) {
    return true;
  }
  if (!user.emailVerified) return false;
  if (user.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) {
    return true;
  }
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export function FirebaseAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [emailVerified, setEmailVerified] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isCheckingAdmin, setIsCheckingAdmin] = useState(false);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      if (!active) return;
      setUser(nextUser);
      setEmailVerified(Boolean(nextUser?.emailVerified));
      if (!nextUser) {
        setIsAdmin(false);
        setIsCheckingAdmin(false);
        setAuthReady(true);
        return;
      }
      setIsCheckingAdmin(true);
      void checkIsAdminUser(nextUser).then(async (allowed) => {
        if (!active) return;
        if (!allowed) {
          setIsAdmin(false);
          setIsCheckingAdmin(false);
          setAuthReady(true);
          try {
            await signOut(auth);
          } catch {
            // Best-effort cleanup for unauthorized sessions
          }
          return;
        }
        setIsAdmin(true);
        setIsCheckingAdmin(false);
        setAuthReady(true);
      });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      try {
        const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
        const allowed = await checkIsAdminUser(cred.user);
        if (!allowed) {
          await signOut(auth);
          setIsAdmin(false);
          setEmailVerified(false);
          return { ok: false, error: 'UNAUTHORIZED' };
        }
        setEmailVerified(Boolean(cred.user.emailVerified));
        setIsAdmin(true);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: mapFirebaseAuthError(err) };
      }
    },
    []
  );

  const changeAdminPassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<AuthActionResult> => {
      const currentUser = auth.currentUser;
      if (!currentUser || !currentUser.email) {
        return { ok: false, error: 'UNAUTHORIZED' };
      }
      try {
        const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
        await reauthenticateWithCredential(currentUser, credential);
        await updatePassword(currentUser, newPassword);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: mapFirebaseAuthError(err) };
      }
    },
    []
  );

  const sendAdminPasswordReset = useCallback(
    async (email: string, lang: 'ar' | 'en' = 'ar'): Promise<AuthActionResult> => {
      try {
        auth.languageCode = lang;
        await sendPasswordResetEmail(auth, email.trim());
        return { ok: true };
      } catch (err) {
        return { ok: false, error: mapFirebaseAuthError(err) };
      }
    },
    []
  );

  const sendAdminVerificationEmail = useCallback(
    async (lang: 'ar' | 'en' = 'ar'): Promise<AuthActionResult> => {
      const currentUser = auth.currentUser;
      if (!currentUser) return { ok: false, error: 'UNAUTHORIZED' };
      if (currentUser.emailVerified) {
        setEmailVerified(true);
        return { ok: false, error: 'EMAIL_ALREADY_VERIFIED' };
      }
      try {
        auth.languageCode = lang;
        await sendEmailVerification(currentUser);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: mapFirebaseAuthError(err) };
      }
    },
    []
  );

  const refreshAdminUser = useCallback(async (): Promise<boolean> => {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      setEmailVerified(false);
      setIsAdmin(false);
      return false;
    }
    try {
      await currentUser.reload();
      await currentUser.getIdToken(true);
      const verified = Boolean(auth.currentUser?.emailVerified);
      setEmailVerified(verified);
      setUser(auth.currentUser);
      const allowed = await checkIsAdminUser(auth.currentUser);
      setIsAdmin(allowed);
      return verified;
    } catch {
      return Boolean(auth.currentUser?.emailVerified);
    }
  }, []);

  const signOutAdmin = useCallback(async () => {
    await signOut(auth);
    setIsAdmin(false);
    setEmailVerified(false);
  }, []);

  const value = useMemo<FirebaseAuthContextValue>(
    () => ({
      user,
      emailVerified,
      authReady,
      isAdmin,
      isCheckingAdmin,
      signInWithEmail,
      changeAdminPassword,
      sendAdminPasswordReset,
      sendAdminVerificationEmail,
      refreshAdminUser,
      signOutAdmin,
    }),
    [
      user,
      emailVerified,
      authReady,
      isAdmin,
      isCheckingAdmin,
      signInWithEmail,
      changeAdminPassword,
      sendAdminPasswordReset,
      sendAdminVerificationEmail,
      refreshAdminUser,
      signOutAdmin,
    ]
  );

  return (
    <FirebaseAuthContext.Provider value={value}>
      {children}
    </FirebaseAuthContext.Provider>
  );
}

export function useFirebaseAuth(): FirebaseAuthContextValue {
  const ctx = useContext(FirebaseAuthContext);
  if (!ctx) {
    throw new Error('useFirebaseAuth must be used within FirebaseAuthProvider');
  }
  return ctx;
}
