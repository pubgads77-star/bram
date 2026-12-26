import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, Eye, EyeOff, Lock, Mail, ShieldAlert, X } from 'lucide-react';
import { getAuthErrorMessage, useFirebaseAuth } from '../../context/FirebaseAuthContext';
import { BOOTSTRAP_ADMIN_EMAIL } from '../../firebase';

export interface AdminAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAuthenticated: () => void;
}

export function AdminAuthModal({
  isOpen,
  onClose,
  onAuthenticated,
}: AdminAuthModalProps) {
  const { user, isAdmin, isCheckingAdmin, signInWithEmail, sendAdminPasswordReset } =
    useFirebaseAuth();

  const [email, setEmail] = useState(BOOTSTRAP_ADMIN_EMAIL);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resetSentMsg, setResetSentMsg] = useState<string | null>(null);
  const [isSendingReset, setIsSendingReset] = useState(false);
  const [isShaking, setIsShaking] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);

  const passwordInputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  const onAuthRef = useRef(onAuthenticated);
  const isVerifyingRef = useRef(false);
  const isSubmittingRef = useRef(false);
  const progressIntervalRef = useRef<number | null>(null);
  const completeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    onAuthRef.current = onAuthenticated;
  }, [onAuthenticated]);

  useEffect(() => {
    isVerifyingRef.current = isVerifying;
  }, [isVerifying]);

  useEffect(() => {
    isSubmittingRef.current = isSubmitting;
  }, [isSubmitting]);

  useEffect(() => {
    if (!isOpen) return;
    setEmail(BOOTSTRAP_ADMIN_EMAIL);
    setPassword('');
    setShowPassword(false);
    setErrorMsg(null);
    setResetSentMsg(null);
    setIsSubmitting(false);
    setIsVerifying(false);
    setLoadProgress(0);

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      passwordInputRef.current?.focus();
    }, 90);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isVerifyingRef.current && !isSubmittingRef.current) {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      if (progressIntervalRef.current !== null) {
        window.clearInterval(progressIntervalRef.current);
        progressIntervalRef.current = null;
      }
      if (completeTimerRef.current !== null) {
        window.clearTimeout(completeTimerRef.current);
        completeTimerRef.current = null;
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !user || !isAdmin || isCheckingAdmin || isVerifying || isSubmitting) return;
    onAuthRef.current();
  }, [isOpen, user, isAdmin, isCheckingAdmin, isVerifying, isSubmitting]);

  if (!isOpen) return null;

  function triggerShake() {
    setIsShaking(false);
    window.requestAnimationFrame(() => setIsShaking(true));
    window.setTimeout(() => setIsShaking(false), 400);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (isSubmitting || isVerifying || isCheckingAdmin) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('يرجى إدخال بريد إلكتروني صحيح.');
      triggerShake();
      return;
    }
    if (!password) {
      setErrorMsg('يرجى إدخال كلمة المرور.');
      triggerShake();
      passwordInputRef.current?.focus();
      return;
    }

    // Immediately switch to the "يرجى الانتظار..." screen while Firebase verifies in background
    setErrorMsg(null);
    setResetSentMsg(null);
    setIsSubmitting(true);
    setIsVerifying(true);
    setLoadProgress(14);

    if (progressIntervalRef.current !== null) {
      window.clearInterval(progressIntervalRef.current);
    }
    let current = 14;
    progressIntervalRef.current = window.setInterval(() => {
      // Smoothly climb toward 82% while waiting for Firebase response
      if (current < 82) {
        current = Math.min(82, current + Math.max(4, Math.round((82 - current) * 0.22)));
        setLoadProgress(current);
      }
    }, 180);

    const result = await signInWithEmail(trimmedEmail, password);

    if (progressIntervalRef.current !== null) {
      window.clearInterval(progressIntervalRef.current);
      progressIntervalRef.current = null;
    }
    setIsSubmitting(false);

    if (result.ok) {
      setLoadProgress(100);
      completeTimerRef.current = window.setTimeout(() => {
        onAuthRef.current();
      }, 420);
      return;
    }

    // Auth failed -> return cleanly to form with shake and error message
    setIsVerifying(false);
    setLoadProgress(0);
    triggerShake();
    setErrorMsg(getAuthErrorMessage(result.error, 'ar', 'login'));
    if (
      result.error === 'INVALID_CREDENTIALS' ||
      result.error === 'WRONG_PASSWORD' ||
      result.error === 'USER_NOT_FOUND'
    ) {
      setPassword('');
    }
  }

  async function handleForgotPassword() {
    if (isSendingReset || isSubmitting || isVerifying) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('أدخل بريد الإدارة أولاً لإرسال رابط إعادة تعيين كلمة المرور.');
      triggerShake();
      return;
    }
    setErrorMsg(null);
    setResetSentMsg(null);
    setIsSendingReset(true);
    const result = await sendAdminPasswordReset(trimmedEmail, 'ar');
    setIsSendingReset(false);
    if (result.ok) {
      setResetSentMsg(
        'إذا كان البريد مسجلاً في Firebase، فقد تم إرسال رابط إعادة تعيين كلمة المرور إلى بريدك الإلكتروني (تفقد البريد الوارد ومجلد الرسائل غير المرغوب فيها).'
      );
    } else {
      setErrorMsg(getAuthErrorMessage(result.error, 'ar', 'reset'));
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bram-admin-auth-title"
      dir="rtl"
      className="fixed inset-0 z-[160] flex items-center justify-center bg-[#141518]/65 p-4 backdrop-blur-2xl"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isVerifying && !isSubmitting) onClose();
      }}
    >
      <div
        className={`bram-admin-modal-enter relative w-full max-w-[430px] overflow-hidden rounded-3xl border-2 border-[#C89119]/65 bg-white shadow-[0_32px_80px_-20px_rgba(0,0,0,0.55)] ${
          isShaking ? 'bram-admin-shake' : ''
        }`}
        style={{ fontFamily: '"Cairo", system-ui, -apple-system, sans-serif' }}
      >
        {/* Top metallic bar */}
        <div
          aria-hidden="true"
          className="h-1.5 w-full bg-[linear-gradient(90deg,#A27008_0%,#E6BF5A_50%,#3A3B3F_100%)]"
        />

        {!isVerifying && (
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="absolute top-4 left-4 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[#D7D1C5] bg-[#FAF9F6] text-[#3A3B3F] transition-colors hover:border-[#8F6309] hover:text-[#8F6309]"
          >
            <X className="h-4.5 w-4.5" strokeWidth={2.4} />
          </button>
        )}

        <div className="px-6 pt-8 pb-7 text-center sm:px-8 sm:pt-9 sm:pb-8">
          <div className="mx-auto inline-flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-[#C89119] bg-[linear-gradient(180deg,#FBF3DC_0%,#F2DFAA_100%)] text-[#8F6309] shadow-[0_10px_24px_-12px_rgba(166,114,10,0.45)]">
            <Lock className="h-7 w-7" strokeWidth={2.2} />
          </div>

          {!isVerifying ? (
            <>
              <h2
                id="bram-admin-auth-title"
                className="mt-4 text-[22px] font-extrabold text-[#232427] sm:text-[24px]"
              >
                لوحة الإدارة
              </h2>
              <p className="mt-1.5 text-[13.5px] font-medium leading-relaxed text-[#55565C]">
                سجّل الدخول ببريد الإدارة وكلمة المرور للوصول إلى نظام إدارة برام للشقق الفندقية
              </p>

              <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4 text-start">
                <div>
                  <label
                    htmlFor="bram-admin-email"
                    className="mb-1.5 block text-[13px] font-bold text-[#232427]"
                  >
                    البريد الإلكتروني
                  </label>
                  <div className="relative">
                    <Mail
                      className="pointer-events-none absolute top-1/2 right-3.5 h-4.5 w-4.5 -translate-y-1/2 text-[#8F6309]"
                      strokeWidth={2.1}
                    />
                    <input
                      id="bram-admin-email"
                      type="email"
                      dir="ltr"
                      autoComplete="username"
                      value={email}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                        if (resetSentMsg) setResetSentMsg(null);
                      }}
                      placeholder="name@example.com"
                      className="h-[50px] w-full rounded-2xl border-2 border-[#C6C0B4] bg-[#FAF9F6] pr-11 pl-4 text-left text-[14.5px] font-bold text-[#232427] placeholder:text-[#8E8B83] focus:border-[#8F6309] focus:bg-white focus:outline-none disabled:opacity-60"
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="bram-admin-password"
                      className="text-[13px] font-bold text-[#232427]"
                    >
                      كلمة المرور
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleForgotPassword()}
                      disabled={isSendingReset || isSubmitting}
                      className="cursor-pointer text-[12px] font-bold text-[#8F6309] hover:underline disabled:opacity-50"
                    >
                      {isSendingReset ? 'جاري الإرسال...' : 'نسيت كلمة المرور؟'}
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      ref={passwordInputRef}
                      id="bram-admin-password"
                      type={showPassword ? 'text' : 'password'}
                      dir={password ? 'ltr' : 'rtl'}
                      autoComplete="current-password"
                      value={password}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="أدخل كلمة المرور"
                      className={`h-[50px] w-full rounded-2xl border-2 bg-[#FAF9F6] pr-4 pl-12 text-[#232427] placeholder:text-[14px] placeholder:font-semibold placeholder:tracking-normal placeholder:text-[#8E8B83] focus:bg-white focus:outline-none disabled:opacity-60 ${
                        password
                          ? showPassword
                            ? 'text-left text-[15.5px] font-bold tracking-[0.04em]'
                            : 'text-left text-[18px] font-extrabold tracking-[0.2em]'
                          : 'text-right text-[14px] font-semibold'
                      } ${
                        errorMsg
                          ? 'border-[#C93B47] focus:border-[#C93B47]'
                          : 'border-[#C6C0B4] focus:border-[#8F6309]'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                      className="absolute top-1/2 left-3 inline-flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-[#55565C] hover:bg-[#EAE5D9]"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4.5 w-4.5" strokeWidth={2.2} />
                      ) : (
                        <Eye className="h-4.5 w-4.5" strokeWidth={2.2} />
                      )}
                    </button>
                  </div>
                </div>

                {errorMsg && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-xl border border-[#DF9AA0] bg-[#FDF0F1] px-3.5 py-2.5 text-[12.5px] font-bold leading-relaxed text-[#8F212B]"
                  >
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2.3} />
                    <span>{errorMsg}</span>
                  </div>
                )}

                {resetSentMsg && (
                  <div
                    role="status"
                    className="flex items-start gap-2 rounded-xl border border-[#79BE8C] bg-[#EBF7EE] px-3.5 py-2.5 text-[12.5px] font-bold leading-relaxed text-[#165528]"
                  >
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2.3} />
                    <span>{resetSentMsg}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isSubmitting || isCheckingAdmin}
                  className="mt-1 inline-flex min-h-[52px] w-full cursor-pointer items-center justify-center rounded-full border-2 border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] px-6 py-2.5 text-[15px] font-extrabold text-[#1B1B1D] shadow-[0_8px_20px_-10px_rgba(166,114,10,0.48)] transition-transform duration-150 hover:-translate-y-0.5 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {isSubmitting || isCheckingAdmin
                    ? 'جاري التحقق...'
                    : 'دخول إلى لوحة الإدارة'}
                </button>
              </form>

              <p className="mt-4 text-[11.5px] font-semibold text-[#7A7B82]">
                برام للشقق الفندقية · واجهة إدارية محمية عبر Firebase
              </p>
            </>
          ) : (
            <div className="mt-5 flex flex-col items-center py-4">
              <h2
                id="bram-admin-auth-title"
                className="text-[21px] font-extrabold text-[#232427]"
              >
                يرجى الانتظار
                <span className="alsadara-loader-dots inline-flex w-6 justify-start ps-1 text-[#BD7F01]">
                  <span>.</span>
                  <span>.</span>
                  <span>.</span>
                </span>
              </h2>
              <p className="mt-1.5 text-[13.5px] font-medium text-[#55565C]">
                جاري التحقق وتجهيز لوحة الإدارة
              </p>

              <div className="mt-6 w-full rounded-full border-2 border-[#C89119]/55 bg-white p-[3px] shadow-[inset_0_2px_4px_rgba(35,36,39,0.08)]">
                <div className="relative h-[9px] w-full overflow-hidden rounded-full bg-[#ECE7DC]">
                  <div
                    className="alsadara-loader-bar relative ms-auto h-full overflow-hidden rounded-full transition-[width] duration-200 ease-out"
                    style={{ width: `${loadProgress}%` }}
                  >
                    <span className="alsadara-loader-shimmer absolute inset-0" />
                  </div>
                </div>
              </div>

              <span
                dir="ltr"
                className="mt-3 text-[12px] font-extrabold tracking-[0.14em] text-[#8F6309] tabular-nums"
              >
                {loadProgress}%
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default AdminAuthModal;
