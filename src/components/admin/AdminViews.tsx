import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  BedDouble,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  Eye,
  EyeOff,
  KeyRound,
  Landmark,
  Mail,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Wallet,
  Wrench,
} from 'lucide-react';
import { useApartments } from '../../context/ApartmentsContext';
import {
  getAuthErrorMessage,
  useFirebaseAuth,
} from '../../context/FirebaseAuthContext';
import {
  type AdminLang,
  type AdminReservation,
  type AdminSectionId,
  type FinancialPeriod,
  type PaymentStatus,
  type ReservationStatus,
} from '../../data/adminMockData';
import {
  computeDashboardSummary,
  getFinancialSeriesDateRange,
} from '../../utils/adminAnalytics';
import {
  ChannelBreakdownBars,
  OccupancyDonutChart,
  RevenueAreaChart,
} from './AdminCharts';
import { AdminBookingCalendarView } from './AdminBookingCalendarView';
import {
  AdminContentManagerView,
  type ContentFocusTarget,
  type ContentPreviewTarget,
} from './AdminContentManagerView';
import { AdminReservationsView } from './AdminReservationsView';
import { AdminOffersView } from './AdminOffersView';
import { AdminApartmentsView } from './AdminApartmentsView';
import { AdminPeriodPricingView } from './AdminPeriodPricingView';
import { AdminServicesView } from './AdminServicesView';
import {
  addDaysIso,
  fetchReservationsForRange,
  mergeReservationsSources,
  type ReservationMutationResult,
} from '../../utils/firestoreSync';
import {
  ReportDateRangePicker,
  type DateRangeValue,
} from './ReportDateRangePicker';

export interface AdminViewsProps {
  section: AdminSectionId;
  lang: AdminLang;
  reservations: AdminReservation[];
  totalReservationsCount?: number | null;
  hasMoreReservations?: boolean;
  isLoadingMoreReservations?: boolean;
  onLoadMoreReservations?: () => Promise<void>;
  onLoadAllReservations?: () => Promise<void>;
  availabilityAptMap?: Record<string, number[]>;
  reservationsSyncError?: string | null;
  focusContentSection?: ContentFocusTarget | null;
  onSelectSection: (id: AdminSectionId) => void;
  onPreviewSite?: (target: ContentPreviewTarget) => void;
  onUpdateReservationStatus: (
    ref: string,
    status: ReservationStatus
  ) => Promise<ReservationMutationResult>;
  onUpdateReservationPayment: (
    ref: string,
    payment: PaymentStatus
  ) => Promise<ReservationMutationResult>;
  onSaveReservation: (
    saved: AdminReservation,
    mode?: 'create' | 'edit'
  ) => Promise<ReservationMutationResult>;
  onDeleteReservation: (ref: string) => Promise<ReservationMutationResult>;
  onSignOut?: () => void;
}

/** Exact Bram architectural palette tokens matching HomePage, CarsPage, and BookingPage */
const OUTER_BOX =
  'rounded-2xl border-2 border-[#C6C0B4] bg-[#FAF9F6] p-4 sm:rounded-3xl sm:p-6';
const INNER_CARD = 'rounded-2xl border-2 border-[#C6C0B4] bg-white';

function SectionBlockHeader({
  kicker,
  title,
  subtitle,
  action,
}: {
  kicker: string;
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-end">
      <div>
        <p className="text-[12.5px] font-bold tracking-wide text-[#8F6309]">{kicker}</p>
        <h3 className="mt-0.5 text-[18px] font-bold text-[#232427] sm:text-[21px]">{title}</h3>
        {subtitle && (
          <p className="mt-1 text-[13px] font-medium leading-relaxed text-[#55565C]">{subtitle}</p>
        )}
      </div>
      {action}
    </div>
  );
}

const MIN_STRONG_PASSWORD_LENGTH = 8;

function AdminAccessSecurityView({
  lang,
}: {
  lang: AdminLang;
}) {
  const isAr = lang === 'ar';
  const {
    user,
    emailVerified,
    changeAdminPassword,
    sendAdminVerificationEmail,
    refreshAdminUser,
  } = useFirebaseAuth();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isSendingVerify, setIsSendingVerify] = useState(false);
  const [isRefreshingVerify, setIsRefreshingVerify] = useState(false);

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    if (isSaving) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!currentPassword || !newPassword || !confirmPassword) {
      setErrorMsg(
        isAr ? 'يرجى تعبئة جميع الحقول المطلوبة.' : 'Please fill in all required fields.'
      );
      return;
    }
    if (newPassword.length < MIN_STRONG_PASSWORD_LENGTH) {
      setErrorMsg(
        isAr
          ? `يجب أن لا تقل كلمة المرور الجديدة عن ${MIN_STRONG_PASSWORD_LENGTH} خانات.`
          : `New password must be at least ${MIN_STRONG_PASSWORD_LENGTH} characters.`
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg(
        isAr
          ? 'تأكيد كلمة المرور الجديدة غير مطابق.'
          : 'New password confirmation does not match.'
      );
      return;
    }
    if (newPassword === currentPassword) {
      setErrorMsg(
        isAr
          ? 'كلمة المرور الجديدة مطابقة لكلمة المرور الحالية.'
          : 'New password must be different from the current password.'
      );
      return;
    }

    setIsSaving(true);
    const result = await changeAdminPassword(currentPassword, newPassword);
    setIsSaving(false);

    if (result.ok) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMsg(
        isAr
          ? 'تم تحديث كلمة المرور المشفّرة في Firebase بنجاح.'
          : 'Your Firebase password has been updated securely.'
      );
      return;
    }

    setErrorMsg(getAuthErrorMessage(result.error, lang, 'passwordChange'));
  }

  async function handleSendVerification() {
    if (isSendingVerify) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsSendingVerify(true);
    const res = await sendAdminVerificationEmail(lang);
    setIsSendingVerify(false);
    if (res.ok) {
      setSuccessMsg(
        isAr
          ? 'تم إرسال رابط توثيق البريد الإلكتروني. افتح بريدك (وتفقد الرسائل غير المرغوب فيها) ثم اضغط «تحديث الحالة» بعد التأكيد.'
          : 'Verification email sent. Check your inbox/spam, then click "Refresh Status" after confirming.'
      );
    } else if (res.error === 'EMAIL_ALREADY_VERIFIED') {
      setSuccessMsg(getAuthErrorMessage(res.error, lang, 'verify'));
    } else {
      setErrorMsg(getAuthErrorMessage(res.error, lang, 'verify'));
    }
  }

  async function handleRefreshVerification() {
    if (isRefreshingVerify) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsRefreshingVerify(true);
    const verified = await refreshAdminUser();
    setIsRefreshingVerify(false);
    if (verified) {
      setSuccessMsg(
        isAr
          ? 'تم تأكيد وتوثيق البريد الإلكتروني بنجاح.'
          : 'Your email address is now verified.'
      );
    } else {
      setErrorMsg(
        isAr
          ? 'لم يُؤكَّد البريد بعد. اضغط على رابط التوثيق داخل بريدك الإلكتروني ثم أعد الضغط على «تحديث الحالة».'
          : 'Email is not verified yet. Click the link in your inbox, then refresh again.'
      );
    }
  }

  const fields = [
    {
      id: 'bram-sec-current',
      label: isAr ? 'كلمة المرور الحالية' : 'Current Password',
      placeholder: isAr ? 'أدخل كلمة المرور الحالية' : 'Enter current password',
      value: currentPassword,
      setValue: setCurrentPassword,
      visible: showCurrent,
      toggle: () => setShowCurrent((p) => !p),
      autoComplete: 'current-password',
    },
    {
      id: 'bram-sec-new',
      label: isAr ? 'كلمة المرور الجديدة' : 'New Password',
      placeholder: isAr ? '8 خانات على الأقل (حروف وأرقام ورموز)' : 'At least 8 chars (mixed)',
      value: newPassword,
      setValue: setNewPassword,
      visible: showNew,
      toggle: () => setShowNew((p) => !p),
      autoComplete: 'new-password',
    },
    {
      id: 'bram-sec-confirm',
      label: isAr ? 'تأكيد كلمة المرور الجديدة' : 'Confirm New Password',
      placeholder: isAr ? 'أعد إدخال كلمة المرور الجديدة' : 'Re-enter new password',
      value: confirmPassword,
      setValue: setConfirmPassword,
      visible: showConfirm,
      toggle: () => setShowConfirm((p) => !p),
      autoComplete: 'new-password',
    },
  ];

  return (
    <div className={OUTER_BOX}>
      <div
        className={`${INNER_CARD} mx-auto w-full max-w-[560px] overflow-hidden shadow-[0_18px_40px_-28px_rgba(35,36,39,0.28)] sm:rounded-3xl`}
      >
        <div
          aria-hidden="true"
          className="h-1.5 w-full bg-[linear-gradient(90deg,#A27008_0%,#E6BF5A_50%,#3A3B3F_100%)]"
        />

        <div className="px-4 py-6 sm:px-8 sm:py-8">
          <div className="text-center">
            <div className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-2xl border-2 border-[#C89119] bg-[linear-gradient(180deg,#FBF3DC_0%,#F2DFAA_100%)] text-[#8F6309] shadow-[0_10px_24px_-12px_rgba(166,114,10,0.45)] sm:h-16 sm:w-16">
              <KeyRound className="h-6 w-6 sm:h-7 sm:w-7" strokeWidth={2.2} />
            </div>

            <h2 className="mt-4 text-[19px] font-extrabold text-[#232427] sm:text-[22px]">
              {isAr ? 'كلمة مرور وأمان لوحة الإدارة' : 'Admin Password & Security'}
            </h2>
            <p className="mx-auto mt-1.5 max-w-[440px] text-[12.5px] font-medium leading-relaxed text-[#55565C] sm:text-[13.5px]">
              {isAr
                ? 'غيّر كلمة المرور الخاصة بتسجيل الدخول بأمان مباشرة عبر Firebase.'
                : 'Change your login password securely via Firebase Authentication.'}
            </p>
            <span
              aria-hidden="true"
              className="mx-auto mt-3.5 block h-[2px] w-16 rounded-full bg-gradient-to-r from-transparent via-[#BD7F01] to-transparent"
            />
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 border-[#E4E0D7] bg-[#FAF9F6] px-4 py-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-[#8F6309]">
                {isAr ? 'حساب الإدارة المسجّل' : 'Signed-in Admin Account'}
              </p>
              <p dir="ltr" className="truncate text-[14px] font-extrabold text-[#232427]">
                {user?.email || '—'}
              </p>
            </div>
            {emailVerified ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-[#79BE8C] bg-[#EBF7EE] px-2.5 py-1 text-[11px] font-extrabold text-[#165528]">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>{isAr ? 'بريد موثّق' : 'Verified'}</span>
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleSendVerification()}
                  disabled={isSendingVerify || isRefreshingVerify}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#C89119] bg-[#FBF3DC] px-3 py-1 text-[11px] font-extrabold text-[#8F6309] hover:bg-[#F4E3B1] disabled:opacity-55"
                >
                  <Mail className="h-3.5 w-3.5" />
                  <span>
                    {isSendingVerify
                      ? isAr
                        ? 'جاري الإرسال...'
                        : 'Sending...'
                      : isAr
                        ? 'توثيق البريد'
                        : 'Verify Email'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRefreshVerification()}
                  disabled={isRefreshingVerify || isSendingVerify}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#C6C0B4] bg-white px-2.5 py-1 text-[11px] font-extrabold text-[#3A3B3F] hover:border-[#8F6309] hover:text-[#8F6309] disabled:opacity-55"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${isRefreshingVerify ? 'animate-spin' : ''}`}
                    strokeWidth={2.4}
                  />
                  <span>{isAr ? 'تحديث الحالة' : 'Refresh'}</span>
                </button>
              </div>
            )}
          </div>

          <form onSubmit={(e) => void handleChangePassword(e)} noValidate className="mt-5 space-y-4">
            {fields.map((field) => (
              <div key={field.id}>
                <label
                  htmlFor={field.id}
                  className="mb-1.5 block text-[12.5px] font-bold text-[#232427] sm:text-[13px]"
                >
                  {field.label}
                </label>
                <div className="relative">
                  <input
                    id={field.id}
                    type={field.visible ? 'text' : 'password'}
                    dir={field.value ? 'ltr' : isAr ? 'rtl' : 'ltr'}
                    value={field.value}
                    disabled={isSaving}
                    onChange={(e) => {
                      field.setValue(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                      if (successMsg) setSuccessMsg(null);
                    }}
                    placeholder={field.placeholder}
                    autoComplete={field.autoComplete}
                    className={`h-[48px] w-full rounded-2xl border-2 border-[#C6C0B4] bg-[#FAF9F6] text-[#232427] placeholder:text-[13px] placeholder:font-semibold placeholder:tracking-normal placeholder:text-[#8E8B83] focus:border-[#8F6309] focus:bg-white focus:outline-none disabled:opacity-60 sm:h-[52px] ${
                      isAr ? 'pr-4 pl-12 text-right' : 'pl-4 pr-12 text-left'
                    } ${
                      field.value
                        ? field.visible
                          ? 'text-[15px] font-bold tracking-[0.04em]'
                          : 'text-[17px] font-extrabold tracking-[0.18em]'
                        : 'text-[14px] font-semibold'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={field.toggle}
                    aria-label={
                      field.visible
                        ? isAr
                          ? 'إخفاء كلمة المرور'
                          : 'Hide password'
                        : isAr
                          ? 'إظهار كلمة المرور'
                          : 'Show password'
                    }
                    className="absolute top-1/2 end-3 inline-flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-[#55565C] hover:bg-[#EAE5D9]"
                  >
                    {field.visible ? (
                      <EyeOff className="h-4.5 w-4.5" strokeWidth={2.2} />
                    ) : (
                      <Eye className="h-4.5 w-4.5" strokeWidth={2.2} />
                    )}
                  </button>
                </div>
              </div>
            ))}

            {errorMsg && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-[#DF9AA0] bg-[#FDF0F1] px-3.5 py-2.5 text-[12.5px] font-bold leading-relaxed text-[#8F212B]"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2.3} />
                <span>{errorMsg}</span>
              </div>
            )}

            {successMsg && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-[#79BE8C] bg-[#EBF7EE] px-3.5 py-2.5 text-[12.5px] font-bold leading-relaxed text-[#165528]"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2.3} />
                <span>{successMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center rounded-full border-2 border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] px-6 py-2.5 text-[14.5px] font-extrabold text-[#1B1B1D] shadow-[0_8px_20px_-10px_rgba(166,114,10,0.48)] transition-transform duration-150 hover:-translate-y-0.5 active:scale-[0.985] disabled:opacity-55 sm:min-h-[52px]"
            >
              {isSaving
                ? isAr
                  ? 'جاري التحديث...'
                  : 'Updating...'
                : isAr
                  ? 'حفظ كلمة المرور الجديدة'
                  : 'Save New Password'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export function AdminViews({
  section,
  lang,
  reservations,
  totalReservationsCount = null,
  hasMoreReservations = false,
  isLoadingMoreReservations = false,
  onLoadMoreReservations,
  onLoadAllReservations,
  availabilityAptMap,
  reservationsSyncError,
  focusContentSection,
  onSelectSection,
  onPreviewSite,
  onUpdateReservationStatus,
  onUpdateReservationPayment,
  onSaveReservation,
  onDeleteReservation,
  onSignOut,
}: AdminViewsProps) {
  const isAr = lang === 'ar';
  const { authReady, isAdmin } = useFirebaseAuth();
  const {
    apartments,
    categories,
    kpiCounts: liveAptKpi,
  } = useApartments();
  const [dateRange, setDateRange] = useState<DateRangeValue>(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const lastDay = String(new Date(y, now.getMonth() + 1, 0).getDate()).padStart(2, '0');
    return { from: `${y}-${m}-01`, to: `${y}-${m}-${lastDay}`, presetKey: 'this_month' };
  });

  const [chartPeriod, setChartPeriod] = useState<FinancialPeriod>('month');

  // When Firestore holds >200 reservations, fetch the complete overlapping dataset
  // covering the selected report range, today's arrivals/departures, and the active
  // RevenueAreaChart window — without loading the whole collection.
  const [dashboardRangeExtra, setDashboardRangeExtra] = useState<AdminReservation[]>([]);
  const dashboardRangeReqRef = useRef(0);

  const dashboardFetchBounds = useMemo(() => {
    const now = new Date();
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const chartRange = getFinancialSeriesDateRange(chartPeriod, now);
    const from = [dateRange.from, chartRange.from, todayIso].sort()[0];
    const to = [dateRange.to, chartRange.to, todayIso].sort()[2];
    return { from, to };
  }, [dateRange.from, dateRange.to, chartPeriod]);

  useEffect(() => {
    if (section !== 'dashboard' || !authReady || !isAdmin || !hasMoreReservations) {
      setDashboardRangeExtra([]);
      return;
    }
    let cancelled = false;
    const reqId = dashboardRangeReqRef.current + 1;
    dashboardRangeReqRef.current = reqId;
    const endExclusive = addDaysIso(dashboardFetchBounds.to, 1);

    void fetchReservationsForRange(dashboardFetchBounds.from, endExclusive, { availabilityAptMap })
      .then((res) => {
        if (cancelled || dashboardRangeReqRef.current !== reqId) return;
        setDashboardRangeExtra(res.reservations);
      })
      .catch(() => {
        // Non-fatal: keep live reservations if range fetch temporarily fails
      });

    return () => {
      cancelled = true;
    };
  }, [section, authReady, isAdmin, hasMoreReservations, dashboardFetchBounds.from, dashboardFetchBounds.to, availabilityAptMap]);

  const dashboardReservations = useMemo(
    () =>
      hasMoreReservations && dashboardRangeExtra.length > 0
        ? mergeReservationsSources(reservations, dashboardRangeExtra)
        : reservations,
    [hasMoreReservations, dashboardRangeExtra, reservations]
  );

  const summary = useMemo(
    () =>
      computeDashboardSummary(
        dashboardReservations,
        apartments,
        categories,
        dateRange.from,
        dateRange.to
      ),
    [dashboardReservations, apartments, categories, dateRange.from, dateRange.to]
  );

  const attentionApartments = useMemo(
    () =>
      apartments
        .filter((a) => a.status === 'maintenance' || a.status === 'cleaning')
        .sort((a, b) => a.number - b.number),
    [apartments]
  );

  // 1. DASHBOARD — 100% Real-Time Firestore Metrics (Zero Mock Numbers)
  if (section === 'dashboard') {
    const {
      rangeDays,
      periodRevenue,
      collectedRevenue,
      partialRevenue,
      awaitingRevenue,
      refundedAmount,
      collectionRatePct,
      roomNightsSold,
      adr,
      revPar,
      avgStayNights,
      todayArrivals,
      todayDepartures,
      pendingTransfers,
      periodBookingsCount,
      confirmedCount,
      checkedOutCount,
      inHouseCount,
      pendingCount,
      cancelledCount,
      cancellationRate,
      categoryMetrics,
      sourceMetrics,
    } = summary;

    const kpis = [
      {
        num: '01',
        label: isAr ? 'إجمالي الشقق الفندقية' : 'Total Apartments',
        value: String(liveAptKpi.total),
        sub: isAr
          ? `${liveAptKpi.visible} معروضة · ${liveAptKpi.hidden} مخفية`
          : `${liveAptKpi.visible} visible · ${liveAptKpi.hidden} hidden`,
        icon: Building2,
      },
      {
        num: '02',
        label: isAr ? 'نسبة الإشغال العام' : 'Occupancy Rate',
        value: `${liveAptKpi.occupancyPct}%`,
        sub: isAr
          ? `${liveAptKpi.occupied} مقيمة · ${liveAptKpi.reserved} محجوزة`
          : `${liveAptKpi.occupied} occupied · ${liveAptKpi.reserved} reserved`,
        icon: TrendingUp,
      },
      {
        num: '03',
        label: isAr ? 'إيرادات الفترة المحددة' : 'Period Revenue',
        value: `${periodRevenue.toLocaleString()} ${isAr ? 'ر.س' : 'SAR'}`,
        sub:
          periodBookingsCount > 0
            ? isAr
              ? `${periodBookingsCount} حجز خلال ${rangeDays} يوم`
              : `${periodBookingsCount} bookings in ${rangeDays} days`
            : isAr
              ? `لا توجد حجوزات خلال ${rangeDays} يوم`
              : `No bookings in ${rangeDays} days`,
        icon: CreditCard,
      },
      {
        num: '04',
        label: isAr ? 'الشقق الجاهزة للتسكين' : 'Available Now',
        value: String(liveAptKpi.available),
        sub: isAr
          ? `${liveAptKpi.cleaning} تنظيف · ${liveAptKpi.maintenance} صيانة`
          : `${liveAptKpi.cleaning} cleaning · ${liveAptKpi.maintenance} maint.`,
        icon: BedDouble,
      },
    ];

    const paymentBreakdown = [
      {
        ar: 'مدفوع بالكامل (محصّل)',
        en: 'Fully Paid (Collected)',
        val: collectedRevenue,
        pct: periodRevenue > 0 ? Math.round((collectedRevenue / periodRevenue) * 100) : 0,
        color: '#2F8046',
      },
      {
        ar: 'مدفوع جزئياً',
        en: 'Partially Paid',
        val: partialRevenue,
        pct: periodRevenue > 0 ? Math.round((partialRevenue / periodRevenue) * 100) : 0,
        color: '#C89119',
      },
      {
        ar: 'بانتظار التحويل البنكي',
        en: 'Awaiting Bank Transfer',
        val: awaitingRevenue,
        pct: periodRevenue > 0 ? Math.round((awaitingRevenue / periodRevenue) * 100) : 0,
        color: '#B93A46',
      },
    ];

    const readinessPct =
      liveAptKpi.total > 0
        ? Math.round((liveAptKpi.available / liveAptKpi.total) * 100)
        : 0;

    return (
      <div className="space-y-5 sm:space-y-6">
        {/* Report Date Range Filter Bar at Top of Dashboard */}
        <ReportDateRangePicker
          value={dateRange}
          onChange={setDateRange}
          lang={lang}
        />

        {/* 1. Core KPI Showcase */}
        <div className={OUTER_BOX}>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-4 xl:grid-cols-4">
            {kpis.map((k) => {
              const Icon = k.icon;
              return (
                <div
                  key={k.num}
                  className={`${INNER_CARD} flex flex-col justify-between p-3.5 sm:p-5`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[11.5px] font-bold text-[#9E731A] tabular-nums sm:text-[13px]">
                      {k.num}
                    </span>
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border-2 border-[#C89119]/45 bg-[#FBF3DC] text-[#8F6309] sm:h-10 sm:w-10">
                      <Icon className="h-4 w-4 sm:h-5 sm:w-5" strokeWidth={2.2} />
                    </span>
                  </div>
                  <div className="mt-2.5 sm:mt-3">
                    <p className="text-[11.5px] font-semibold leading-snug text-[#5D5E64] sm:text-[12.5px]">
                      {k.label}
                    </p>
                    <p className="mt-1 text-[17px] font-extrabold leading-tight tracking-tight text-[#232427] tabular-nums sm:text-[24px]">
                      {k.value}
                    </p>
                    <p className="mt-1.5 border-t border-[#EAE5DC] pt-1.5 text-[10.5px] font-medium leading-snug text-[#55565C] sm:pt-2 sm:text-[12px]">
                      {k.sub}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 2. Today Operations Strip — 100% Live from Reservations */}
        <div className={OUTER_BOX}>
          <SectionBlockHeader
            kicker={isAr ? 'متابعة اليوم' : "Today's Desk"}
            title={isAr ? 'حركة الوصول والمغادرة والتحويلات' : 'Arrivals, Departures & Transfers'}
            action={
              <button
                type="button"
                onClick={() => onSelectSection('reservations')}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border-2 border-[#C6C0B4] bg-white px-4 py-1.5 text-[12px] font-bold text-[#232427] transition-colors hover:border-[#8F6309] hover:text-[#8F6309]"
              >
                <span>{isAr ? 'عرض كل الحجوزات' : 'View Reservations'}</span>
              </button>
            }
          />
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3.5 md:grid-cols-3">
            {[
              {
                label: isAr ? 'وصول اليوم' : "Today's Arrivals",
                val: String(todayArrivals),
                note:
                  todayArrivals > 0
                    ? isAr
                      ? 'حجز مجدول دخوله اليوم'
                      : 'Scheduled check-ins today'
                    : isAr
                      ? 'لا توجد حالات وصول اليوم'
                      : 'No arrivals today',
                icon: ArrowDownLeft,
              },
              {
                label: isAr ? 'مغادرة اليوم' : "Today's Departures",
                val: String(todayDepartures),
                note:
                  todayDepartures > 0
                    ? isAr
                      ? 'حجز مجدول خروجه اليوم'
                      : 'Scheduled check-outs today'
                    : isAr
                      ? 'لا توجد حالات مغادرة اليوم'
                      : 'No departures today',
                icon: ArrowUpRight,
              },
              {
                label: isAr ? 'تحويلات بانتظار المراجعة' : 'Pending Transfers',
                val: String(pendingTransfers),
                note:
                  pendingTransfers > 0
                    ? isAr
                      ? 'حجز غير مسدّد بالكامل'
                      : 'Unpaid / partial bookings'
                    : isAr
                      ? 'لا توجد تحويلات معلّقة'
                      : 'No pending transfers',
                icon: Landmark,
              },
            ].map((item, idx) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.label}
                  className={`${INNER_CARD} flex items-center justify-between gap-2.5 p-3.5 sm:p-5 ${
                    idx === 2 ? 'col-span-2 md:col-span-1' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-[11.5px] font-bold leading-snug text-[#5D5E64] sm:text-[12.5px]">
                      {item.label}
                    </p>
                    <p className="mt-1 text-[23px] font-extrabold leading-none text-[#232427] tabular-nums sm:text-[28px]">
                      {item.val}
                    </p>
                    <p className="mt-1.5 text-[10.5px] font-medium text-[#64656B] sm:text-[11.5px]">
                      {item.note}
                    </p>
                  </div>
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border-2 border-[#A87B1F] bg-[#414145] text-[#EBC35F] sm:h-12 sm:w-12">
                    <Icon className="h-4.5 w-4.5 sm:h-5 sm:w-5" strokeWidth={2.2} />
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* 3. Live Interactive Financial Performance */}
        <div className={OUTER_BOX}>
          <div className={`${INNER_CARD} p-4 sm:p-6`}>
            <SectionBlockHeader
              kicker={isAr ? 'الأداء المالي التفاعلي' : 'Interactive Financial Performance'}
              title={isAr ? 'مؤشرات الإيرادات والتحصيل والإشغال' : 'Revenue, Collection & Occupancy'}
              subtitle={
                isAr
                  ? 'جميع القيم محسوبة مباشرة من حجوزات Firestore الحقيقية وحالة الشقق الحالية.'
                  : 'All values are calculated live from real Firestore reservations and current units.'
              }
            />
            <RevenueAreaChart
              lang={lang}
              reservations={dashboardReservations}
              totalUnits={liveAptKpi.total}
              onPeriodChange={setChartPeriod}
            />
          </div>
        </div>

        {/* 4. Key Hospitality Performance Metrics (Live ADR / RevPAR / Avg Stay / Collection Rate) */}
        <div className={OUTER_BOX}>
          <SectionBlockHeader
            kicker={isAr ? 'مؤشرات الأداء الفندقي' : 'Hospitality Benchmarks'}
            title={isAr ? 'متوسط الأسعار والعائد ونسبة التحصيل' : 'ADR, RevPAR & Collection Rate'}
          />
          <div className="grid grid-cols-2 gap-2.5 sm:gap-4 xl:grid-cols-4">
            {[
              {
                label: isAr ? 'متوسط سعر الليلة (ADR)' : 'Avg Daily Rate (ADR)',
                val: `${adr.toLocaleString()} ${isAr ? 'ر.س' : 'SAR'}`,
                sub: isAr
                  ? `${roomNightsSold.toLocaleString()} ليلة محجوزة فعلياً`
                  : `${roomNightsSold.toLocaleString()} booked unit nights`,
              },
              {
                label: isAr ? 'عائد الشقة المتاحة (RevPAR)' : 'RevPAR',
                val: `${revPar.toLocaleString()} ${isAr ? 'ر.س' : 'SAR'}`,
                sub: isAr
                  ? `إجمالي الإيراد ÷ ${liveAptKpi.total} شقة × ${rangeDays} يوم`
                  : `Revenue ÷ ${liveAptKpi.total} units × ${rangeDays} days`,
              },
              {
                label: isAr ? 'متوسط مدة الإقامة' : 'Avg Length of Stay',
                val:
                  avgStayNights > 0
                    ? isAr
                      ? `${avgStayNights} ليلة`
                      : `${avgStayNights} nights`
                    : isAr
                      ? 'لا توجد بيانات'
                      : 'No data',
                sub: isAr ? 'من الحجوزات النشطة بالفترة' : 'From active period bookings',
              },
              {
                label: isAr ? 'نسبة التحصيل الفعلي' : 'Collection Rate',
                val: `${collectionRatePct}%`,
                sub: `${collectedRevenue.toLocaleString()} ${isAr ? 'ر.س مدفوع' : 'SAR paid'}`,
              },
            ].map((m) => (
              <div key={m.label} className={`${INNER_CARD} p-3.5 sm:p-5`}>
                <p className="text-[11px] font-bold leading-snug text-[#8F6309] sm:text-[12px]">
                  {m.label}
                </p>
                <p className="mt-1.5 text-[18px] font-extrabold leading-tight text-[#232427] tabular-nums sm:text-[23px]">
                  {m.val}
                </p>
                <p className="mt-1.5 border-t border-[#EAE5DC] pt-1.5 text-[10.5px] font-medium text-[#5D5E64] sm:text-[11.5px]">
                  {m.sub}
                </p>
              </div>
            ))}
          </div>
        </div>

        {/* 5. Live Occupancy Donut & Payment/Source Breakdown + Expenses Notice */}
        <div className={OUTER_BOX}>
          <SectionBlockHeader
            kicker={isAr ? 'التقارير المالية والتشغيلية' : 'Financial & Occupancy Reports'}
            title={isAr ? 'توزيع الإشغال وتقرير التحصيل ومصادر الحجز' : 'Occupancy, Collection & Booking Sources'}
            subtitle={
              isAr
                ? `ملخص فعلي للفترة من ${dateRange.from} إلى ${dateRange.to} (${rangeDays} يوم)`
                : `Live summary for ${dateRange.from} to ${dateRange.to} (${rangeDays} days)`
            }
          />
          <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12">
            {/* Overall Occupancy Donut — Live */}
            <div className={`${INNER_CARD} flex flex-col justify-between p-4 sm:p-5 lg:col-span-5`}>
              <div className="mb-3 text-center">
                <p className="text-[12px] font-bold text-[#8F6309]">
                  {isAr ? 'توزيع الوحدات الحي' : 'Live Unit Distribution'}
                </p>
                <h3 className="mt-0.5 text-[17px] font-bold text-[#232427]">
                  {isAr ? 'معدل الإشغال العام' : 'Overall Occupancy'}
                </h3>
                <p className="mt-1 text-[11.5px] font-medium text-[#64656B]">
                  {isAr ? 'اضغط على أي حالة لاستعراض نسبتها الفعلية' : 'Tap any status slice to inspect'}
                </p>
              </div>
              <OccupancyDonutChart kpiCounts={liveAptKpi} lang={lang} />
            </div>

            {/* Live Collection & Booking Sources Report */}
            <div className={`${INNER_CARD} flex flex-col justify-between p-4 sm:p-5 lg:col-span-7`}>
              <div>
                <div className="mb-4 flex items-center gap-2">
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#C89119]/60 bg-[#FBF3DC] text-[#8F6309]">
                    <Wallet className="h-4.5 w-4.5" strokeWidth={2.2} />
                  </span>
                  <div>
                    <h3 className="text-[14.5px] font-extrabold text-[#232427]">
                      {isAr ? 'تقرير الإيرادات والتحصيل ومصادر الحجز' : 'Revenue, Collection & Sources'}
                    </h3>
                    <p className="text-[11.5px] font-semibold text-[#64656B]">
                      {isAr ? 'مبني بالكامل على حالات الدفع الحقيقية في Firestore' : 'Built strictly from live Firestore payment statuses'}
                    </p>
                  </div>
                </div>

                {/* Payment Status Breakdown */}
                <p className="mb-2 text-[12px] font-extrabold text-[#165528]">
                  {isAr ? 'حالة تحصيل إيرادات الفترة' : 'Period Collection Status'}
                </p>
                <div className="space-y-2.5">
                  {paymentBreakdown.map((src) => (
                    <div key={src.en}>
                      <div className="mb-1 flex items-center justify-between gap-2 text-[12px] font-bold">
                        <span className="text-[#232427]">{isAr ? src.ar : src.en}</span>
                        <span className="text-[#8F6309] tabular-nums">
                          {src.val.toLocaleString()} {isAr ? 'ر.س' : 'SAR'} ({src.pct}%)
                        </span>
                      </div>
                      <div className="h-[8px] w-full overflow-hidden rounded-full border border-[#D4CEC2] bg-[#ECE7DC]">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${src.pct}%`, backgroundColor: src.color }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Booking Sources Breakdown */}
                <p className="mt-5 mb-2 text-[12px] font-extrabold text-[#232427]">
                  {isAr ? 'توزيع الإيراد حسب مصدر الحجز' : 'Revenue by Booking Source'}
                </p>
                <ChannelBreakdownBars lang={lang} channels={sourceMetrics} />
              </div>

              {/* Live Revenue / Collected / Refunded Summary */}
              <div className="mt-4">
                <div className="grid grid-cols-3 gap-2 rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] p-3 text-center">
                  <div>
                    <p className="text-[10.5px] font-bold text-[#5C4005]">
                      {isAr ? 'إجمالي الإيراد' : 'Total Revenue'}
                    </p>
                    <p className="mt-0.5 text-[13px] font-extrabold text-[#232427] tabular-nums sm:text-[14.5px]">
                      {periodRevenue.toLocaleString()}
                    </p>
                  </div>
                  <div className="border-x border-[#C89119]/40 px-1">
                    <p className="text-[10.5px] font-bold text-[#165528]">
                      {isAr ? 'المحصّل' : 'Collected'}
                    </p>
                    <p className="mt-0.5 text-[13px] font-extrabold text-[#165528] tabular-nums sm:text-[14.5px]">
                      {collectedRevenue.toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10.5px] font-bold text-[#8F212B]">
                      {isAr ? 'المسترد' : 'Refunded'}
                    </p>
                    <p className="mt-0.5 text-[13px] font-extrabold text-[#8F212B] tabular-nums sm:text-[14.5px]">
                      {refundedAmount.toLocaleString()}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Live Category Performance Report */}
            <div className={`${INNER_CARD} flex flex-col justify-between p-4 sm:p-5 lg:col-span-12`}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[14px] font-extrabold text-[#232427]">
                  {isAr
                    ? `تقرير أداء فئات الشقق (${liveAptKpi.total} وحدة)`
                    : `Apartment Category Report (${liveAptKpi.total} Units)`}
                </p>
                <span className="rounded-full border border-[#C89119]/55 bg-[#FBF3DC] px-2.5 py-0.5 text-[11px] font-extrabold text-[#8F6309]">
                  {isAr ? `${rangeDays} يوم` : `${rangeDays} days`}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
                {categoryMetrics.map((cat) => (
                  <div
                    key={cat.id}
                    className="rounded-2xl border border-[#DDD7CB] bg-[#FAF9F6] p-3.5 transition-colors hover:border-[#C89119]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[13.5px] font-extrabold text-[#232427]">
                          {isAr ? cat.nameAr : cat.nameEn}
                        </p>
                        <p className="text-[11px] font-semibold text-[#64656B]">
                          {cat.units} {isAr ? 'وحدة' : 'units'} ·{' '}
                          {cat.avgRate > 0
                            ? isAr
                              ? `متوسط ${cat.avgRate.toLocaleString()} ر.س`
                              : `Avg ${cat.avgRate.toLocaleString()} SAR`
                            : isAr
                              ? 'لا توجد ليالٍ مباعة'
                              : 'No nights sold'}
                        </p>
                      </div>
                      <span className="rounded-full border border-[#79BE8C] bg-[#EBF7EE] px-2 py-0.5 text-[11px] font-extrabold text-[#165528] tabular-nums">
                        {cat.occupancyPct}%
                      </span>
                    </div>

                    <div className="mt-2.5 h-[8px] w-full overflow-hidden rounded-full border border-[#D4CEC2] bg-[#ECE7DC]">
                      <div
                        className="h-full rounded-full bg-[linear-gradient(90deg,#946303_0%,#C89119_55%,#E6BF5A_100%)] transition-all duration-300"
                        style={{ width: `${cat.occupancyPct}%` }}
                      />
                    </div>

                    <div className="mt-2 flex items-center justify-between text-[11.5px] font-bold">
                      <span className="text-[#5D5E64]">
                        {isAr ? 'إيراد الفئة' : 'Category Revenue'}
                      </span>
                      <span className="font-extrabold text-[#8F6309] tabular-nums">
                        {cat.revenue.toLocaleString()} {isAr ? 'ر.س' : 'SAR'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* 6. Live Operational Reports: Booking Status & Housekeeping Readiness */}
        <div className={OUTER_BOX}>
          <SectionBlockHeader
            kicker={isAr ? 'تقارير مكملة فعلية' : 'Live Operational Reports'}
            title={isAr ? 'حالات الحجز والجاهزية' : 'Booking Status & Readiness'}
          />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* A. Booking Status & Cancellations Report */}
            <div className={`${INNER_CARD} p-4 sm:p-5`}>
              <div className="mb-3.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#A87B1F] bg-[#414145] text-[#EBC35F]">
                    <ClipboardCheck className="h-4.5 w-4.5" strokeWidth={2.2} />
                  </span>
                  <h3 className="text-[14px] font-extrabold text-[#232427]">
                    {isAr ? 'تقرير حالات الحجز والإلغاءات' : 'Booking Status & Cancellations'}
                  </h3>
                </div>
                <span className="rounded-full border border-[#DA8A91] bg-[#FDEAEB] px-2.5 py-0.5 text-[10.5px] font-extrabold text-[#8F212B] tabular-nums">
                  {isAr ? `إلغاء ${cancellationRate}%` : `${cancellationRate}% cancel`}
                </span>
              </div>
              <div className="space-y-2 text-[12.5px] font-bold">
                {[
                  { ar: 'حجوزات مؤكدة', en: 'Confirmed', count: confirmedCount, tone: 'text-[#165528] bg-[#EBF7EE] border-[#79BE8C]' },
                  { ar: 'إقامات مكتملة (مغادر)', en: 'Checked Out', count: checkedOutCount, tone: 'text-[#4E4F54] bg-[#FAF9F6] border-[#C6C0B4]' },
                  { ar: 'نزلاء مقيمون حالياً', en: 'In-House', count: inHouseCount, tone: 'text-[#EBC35F] bg-[#414145] border-[#A87B1F]' },
                  { ar: 'بانتظار التحويل البنكي', en: 'Pending Payment', count: pendingCount, tone: 'text-[#8F6309] bg-[#FBF3DC] border-[#C89119]' },
                  { ar: 'حجوزات ملغاة', en: 'Cancelled', count: cancelledCount, tone: 'text-[#8F212B] bg-[#FDEAEB] border-[#DA8A91]' },
                ].map((row) => (
                  <div
                    key={row.en}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[#EAE5DC] bg-[#FCFBF8] px-3 py-2"
                  >
                    <span className="text-[#3A3B3F]">{isAr ? row.ar : row.en}</span>
                    <span className={`min-w-[42px] rounded-full border px-2 py-0.5 text-center text-[11.5px] font-extrabold tabular-nums ${row.tone}`}>
                      {row.count}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* B. Live Housekeeping & Maintenance Readiness Report */}
            <div className={`${INNER_CARD} p-4 sm:p-5`}>
              <div className="mb-3.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#C89119]/60 bg-[#FBF3DC] text-[#8F6309]">
                    <Wrench className="h-4.5 w-4.5" strokeWidth={2.2} />
                  </span>
                  <h3 className="text-[14px] font-extrabold text-[#232427]">
                    {isAr ? 'تقرير جاهزية الشقق والصيانة' : 'Housekeeping & Maintenance'}
                  </h3>
                </div>
                <span
                  title={isAr ? 'نسبة الشقق الجاهزة للتسكين حالياً من إجمالي الشقق' : 'Percentage of apartments currently ready for check-in'}
                  className="shrink-0 rounded-full border border-[#79BE8C] bg-[#EBF7EE] px-2.5 py-0.5 text-[10.5px] font-extrabold text-[#165528] tabular-nums"
                >
                  {isAr ? `${readinessPct}% جاهزة` : `${readinessPct}% ready`}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-center">
                {[
                  { ar: 'جاهزة للتسكين', en: 'Ready', val: liveAptKpi.available, cls: 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]' },
                  { ar: 'قيد التنظيف', en: 'Cleaning', val: liveAptKpi.cleaning, cls: 'border-[#C6C0B4] bg-[#F2EFE7] text-[#4E4F54]' },
                  { ar: 'تحت الصيانة', en: 'Maintenance', val: liveAptKpi.maintenance, cls: 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]' },
                  { ar: 'مقيمة حالياً', en: 'Occupied', val: liveAptKpi.occupied, cls: 'border-[#C89119] bg-[#FBF3DC] text-[#8F6309]' },
                ].map((box) => (
                  <div key={box.en} className={`rounded-2xl border-2 p-3 ${box.cls}`}>
                    <p className="text-[22px] font-extrabold leading-none tabular-nums">{box.val}</p>
                    <p className="mt-1.5 text-[11px] font-bold">{isAr ? box.ar : box.en}</p>
                  </div>
                ))}
              </div>

              <div className="mt-3.5 rounded-xl border border-[#DDD7CB] bg-[#FAF9F6] p-3 text-[12px]">
                <div className="mb-2 flex items-center justify-between gap-2 font-bold">
                  <span className="text-[#3A3B3F]">
                    {isAr ? 'شقق تحتاج متابعة حالياً' : 'Units Needing Attention'}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSelectSection('apartments')}
                    className="cursor-pointer text-[11.5px] font-extrabold text-[#8F6309] hover:underline"
                  >
                    {isAr ? 'إدارة الشقق' : 'Manage Units'}
                  </button>
                </div>

                {attentionApartments.length === 0 ? (
                  <p className="font-semibold text-[#165528]">
                    {isAr
                      ? 'جميع الشقق جاهزة أو مؤجرة — لا توجد شقق تحت التنظيف أو الصيانة حالياً.'
                      : 'All apartments are ready or occupied — none currently in cleaning or maintenance.'}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {attentionApartments.slice(0, 12).map((apt) => (
                      <span
                        key={apt.id}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold ${
                          apt.status === 'maintenance'
                            ? 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]'
                            : 'border-[#C6C0B4] bg-white text-[#4E4F54]'
                        }`}
                      >
                        <span>
                          {isAr ? `شقة ${apt.number}` : `Apt ${apt.number}`}
                        </span>
                        <span className="opacity-75">
                          · {apt.status === 'maintenance' ? (isAr ? 'صيانة' : 'Maint') : isAr ? 'تنظيف' : 'Clean'}
                        </span>
                      </span>
                    ))}
                    {attentionApartments.length > 12 && (
                      <span className="rounded-full border border-[#C6C0B4] bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#5D5E64]">
                        +{attentionApartments.length - 12}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 2. RESERVATIONS — Fully Responsive & Editable
  if (section === 'reservations') {
    return (
      <AdminReservationsView
        reservations={reservations}
        totalReservationsCount={totalReservationsCount}
        hasMoreReservations={hasMoreReservations}
        isLoadingMoreReservations={isLoadingMoreReservations}
        onLoadMoreReservations={onLoadMoreReservations}
        onLoadAllReservations={onLoadAllReservations}
        reservationsSyncError={reservationsSyncError}
        lang={lang}
        onUpdateStatus={onUpdateReservationStatus}
        onUpdatePayment={onUpdateReservationPayment}
        onSaveReservation={onSaveReservation}
        onDeleteReservation={onDeleteReservation}
      />
    );
  }

  // 3. BOOKING CALENDAR — Bug-free Monthly Bram Calendar
  if (section === 'calendar') {
    return (
      <AdminBookingCalendarView
        availabilityAptMap={availabilityAptMap}
        reservations={reservations}
        lang={lang}
        onUpdateStatus={onUpdateReservationStatus}
        onUpdatePayment={onUpdateReservationPayment}
        onSaveReservation={onSaveReservation}
      />
    );
  }

  // 4. APARTMENTS — Full Live CRUD & Site Sync Manager
  if (section === 'apartments') {
    return <AdminApartmentsView lang={lang} />;
  }

  // 5. PERIOD PRICING & CLOSURES (Live synced with BookingPage & AdminBookingCalendarView)
  if (section === 'pricing') {
    return <AdminPeriodPricingView lang={lang} />;
  }

  // 9. OFFERS (Live CRUD, target scoping & checkout sync)
  if (section === 'offers') {
    return <AdminOffersView lang={lang} reservations={reservations} />;
  }

  // 10. SERVICES & FACILITIES (Unified live manager for cards, photos, highlights & page texts)
  if (section === 'services') {
    return <AdminServicesView lang={lang} />;
  }

  // 13. WEBSITE CONTENT — Full Live CMS Editor
  if (section === 'content') {
    return (
      <AdminContentManagerView
        lang={lang}
        onPreviewSite={onPreviewSite}
        focusSection={focusContentSection}
      />
    );
  }

  // 14. MANAGEMENT — Admin Panel Login Access & Security Only
  if (section === 'management') {
    return <AdminAccessSecurityView lang={lang} />;
  }

  return null;
}
