import type { AdminReservation, FinancialPeriod } from '../data/adminMockData';
import type { ManagedApartment, ManagedCategory } from '../context/ApartmentsContext';

const MS_PER_DAY = 86_400_000;

const AR_MONTHS_SHORT = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

const EN_MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const AR_DAYS_SHORT = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const EN_DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function getLocalTodayIso(now = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function formatUtcDayToIso(dayIndex: number): string {
  const dt = new Date(dayIndex * MS_PER_DAY);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function parseIsoToUtcDay(iso: string): number {
  if (!iso || typeof iso !== 'string') return NaN;
  const parts = iso.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return NaN;
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / MS_PER_DAY);
}

/**
 * Returns number of nights of [checkIn, checkOut) falling inside inclusive calendar window [rangeFrom, rangeTo].
 */
export function getOverlapNights(
  checkIn: string,
  checkOut: string,
  rangeFrom: string,
  rangeTo: string
): number {
  const aStart = parseIsoToUtcDay(checkIn);
  const aEnd = parseIsoToUtcDay(checkOut);
  const rStart = parseIsoToUtcDay(rangeFrom);
  const rEndExclusive = parseIsoToUtcDay(rangeTo) + 1;
  if ([aStart, aEnd, rStart, rEndExclusive].some(Number.isNaN)) return 0;
  return Math.max(0, Math.min(aEnd, rEndExclusive) - Math.max(aStart, rStart));
}

function getEffectiveNights(r: AdminReservation): number {
  if (r.nights > 0 && Number.isFinite(r.nights)) return r.nights;
  const start = parseIsoToUtcDay(r.checkIn);
  const end = parseIsoToUtcDay(r.checkOut);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.max(0, end - start);
}

function getAllocatedRevenue(r: AdminReservation, overlapNights: number): number {
  const totalNights = getEffectiveNights(r);
  if (totalNights <= 0 || overlapNights <= 0) return 0;
  const safeTotal = Number.isFinite(r.total) && r.total > 0 ? r.total : 0;
  if (overlapNights >= totalNights) return Math.round(safeTotal);
  return Math.round((safeTotal / totalNights) * overlapNights);
}

function isRevenueCountable(r: AdminReservation): boolean {
  return r.status !== 'cancelled' && r.payment !== 'refunded';
}

export interface LiveFinancialPoint {
  key: string;
  labelAr: string;
  labelEn: string;
  revenue: number;
  collected: number;
  awaiting: number;
  bookings: number;
  occupancy: number;
}

export interface LiveFinancialSeries {
  deltaPct: number | null;
  deltaLabelAr: string;
  deltaLabelEn: string;
  hasAnyData: boolean;
  points: LiveFinancialPoint[];
}

function computeBucketMetrics(
  reservations: AdminReservation[],
  totalUnits: number,
  fromIso: string,
  toIso: string
): { revenue: number; collected: number; awaiting: number; bookings: number; occupancy: number } {
  const rangeStart = parseIsoToUtcDay(fromIso);
  const rangeEnd = parseIsoToUtcDay(toIso);
  const bucketDays = Math.max(1, rangeEnd - rangeStart + 1);
  const capacityUnitNights = Math.max(0, totalUnits) * bucketDays;

  let revenue = 0;
  let collected = 0;
  let awaiting = 0;
  let bookings = 0;
  let soldUnitNights = 0;

  for (const r of reservations) {
    if (!isRevenueCountable(r)) continue;
    const overlap = getOverlapNights(r.checkIn, r.checkOut, fromIso, toIso);
    if (overlap <= 0) continue;

    const units = Math.max(1, Math.round(r.apartmentsCount || 1));
    const allocated = getAllocatedRevenue(r, overlap);
    revenue += allocated;
    soldUnitNights += overlap * units;

    if (r.payment === 'paid') {
      collected += allocated;
    } else if (r.payment === 'awaiting' || r.payment === 'partial') {
      awaiting += allocated;
    }

    if (r.checkIn >= fromIso && r.checkIn <= toIso) {
      bookings += 1;
    }
  }

  const occupancy =
    capacityUnitNights > 0
      ? Math.min(100, Math.round((soldUnitNights / capacityUnitNights) * 100))
      : 0;

  return {
    revenue: Math.round(revenue),
    collected: Math.round(collected),
    awaiting: Math.round(awaiting),
    bookings,
    occupancy,
  };
}

function formatDeltaLabel(
  currentTotal: number,
  prevTotal: number,
  period: FinancialPeriod
): { deltaPct: number | null; deltaLabelAr: string; deltaLabelEn: string } {
  if (currentTotal === 0 && prevTotal === 0) {
    return {
      deltaPct: null,
      deltaLabelAr: 'لا توجد إيرادات مقارنة بعد',
      deltaLabelEn: 'No comparison data yet',
    };
  }
  if (prevTotal === 0) {
    return {
      deltaPct: null,
      deltaLabelAr: 'بداية تسجيل الإيرادات',
      deltaLabelEn: 'First recorded period',
    };
  }
  const pct = Math.round(((currentTotal - prevTotal) / prevTotal) * 1000) / 10;
  const sign = pct > 0 ? '+' : '';
  const unitAr =
    period === 'week'
      ? 'عن الأسبوع السابق'
      : period === 'month'
        ? 'عن الشهر السابق'
        : 'عن الربع السابق';
  const unitEn =
    period === 'week'
      ? 'vs prev week'
      : period === 'month'
        ? 'vs prev month'
        : 'vs prev quarter';
  return {
    deltaPct: pct,
    deltaLabelAr: `${sign}${pct}% ${unitAr}`,
    deltaLabelEn: `${sign}${pct}% ${unitEn}`,
  };
}

export function getFinancialSeriesDateRange(
  period: FinancialPeriod,
  referenceDate = new Date()
): { from: string; to: string } {
  if (period === 'week') {
    const todayDay = Math.floor(
      Date.UTC(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate()) /
        MS_PER_DAY
    );
    return {
      from: formatUtcDayToIso(todayDay - 13),
      to: formatUtcDayToIso(todayDay),
    };
  }
  if (period === 'month') {
    const baseYear = referenceDate.getFullYear();
    const baseMonth = referenceDate.getMonth();
    const start = new Date(Date.UTC(baseYear, baseMonth - 5, 1));
    const endLastDay = new Date(Date.UTC(baseYear, baseMonth + 1, 0)).getUTCDate();
    return {
      from: `${start.getUTCFullYear()}-${pad2(start.getUTCMonth() + 1)}-01`,
      to: `${baseYear}-${pad2(baseMonth + 1)}-${pad2(endLastDay)}`,
    };
  }
  const curQ = Math.floor(referenceDate.getMonth() / 3);
  const curY = referenceDate.getFullYear();
  const startTotalQ = curY * 4 + curQ - 3;
  const startYear = Math.floor(startTotalQ / 4);
  const startQIdx = ((startTotalQ % 4) + 4) % 4;
  const endMonth = curQ * 3 + 2;
  const endLastDay = new Date(Date.UTC(curY, endMonth + 1, 0)).getUTCDate();
  return {
    from: `${startYear}-${pad2(startQIdx * 3 + 1)}-01`,
    to: `${curY}-${pad2(endMonth + 1)}-${pad2(endLastDay)}`,
  };
}

export function buildLiveFinancialSeries(
  reservations: AdminReservation[],
  totalUnits: number,
  period: FinancialPeriod,
  referenceDate = new Date()
): LiveFinancialSeries {
  const safeUnits = Math.max(0, totalUnits);
  const points: LiveFinancialPoint[] = [];

  if (period === 'week') {
    const todayDay = Math.floor(
      Date.UTC(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate()) /
        MS_PER_DAY
    );
    for (let offset = 6; offset >= 0; offset -= 1) {
      const dayIdx = todayDay - offset;
      const iso = formatUtcDayToIso(dayIdx);
      const dt = new Date(dayIdx * MS_PER_DAY);
      const dow = dt.getUTCDay();
      const metrics = computeBucketMetrics(reservations, safeUnits, iso, iso);
      points.push({
        key: iso,
        labelAr: `${AR_DAYS_SHORT[dow]} ${dt.getUTCDate()}`,
        labelEn: `${EN_DAYS_SHORT[dow]} ${dt.getUTCDate()}`,
        ...metrics,
      });
    }

    const currentSum = points.reduce((sum, p) => sum + p.revenue, 0);
    const prevStart = formatUtcDayToIso(todayDay - 13);
    const prevEnd = formatUtcDayToIso(todayDay - 7);
    const prevSum = computeBucketMetrics(reservations, safeUnits, prevStart, prevEnd).revenue;

    return {
      ...formatDeltaLabel(currentSum, prevSum, 'week'),
      hasAnyData: points.some((p) => p.revenue > 0 || p.bookings > 0),
      points,
    };
  }

  if (period === 'month') {
    const baseYear = referenceDate.getFullYear();
    const baseMonth = referenceDate.getMonth();
    for (let offset = 5; offset >= 0; offset -= 1) {
      const d = new Date(Date.UTC(baseYear, baseMonth - offset, 1));
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth();
      const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      const fromIso = `${y}-${pad2(m + 1)}-01`;
      const toIso = `${y}-${pad2(m + 1)}-${pad2(lastDay)}`;
      const metrics = computeBucketMetrics(reservations, safeUnits, fromIso, toIso);
      points.push({
        key: `${y}-${pad2(m + 1)}`,
        labelAr: AR_MONTHS_SHORT[m],
        labelEn: `${EN_MONTHS_SHORT[m]} ${String(y).slice(-2)}`,
        ...metrics,
      });
    }

    const lastPt = points[points.length - 1];
    const prevPt = points[points.length - 2];
    return {
      ...formatDeltaLabel(lastPt?.revenue ?? 0, prevPt?.revenue ?? 0, 'month'),
      hasAnyData: points.some((p) => p.revenue > 0 || p.bookings > 0),
      points,
    };
  }

  // Yearly view: last 4 quarters ending at current quarter
  const curQ = Math.floor(referenceDate.getMonth() / 3);
  const curY = referenceDate.getFullYear();
  for (let offset = 3; offset >= 0; offset -= 1) {
    const totalQ = curY * 4 + curQ - offset;
    const qYear = Math.floor(totalQ / 4);
    const qIdx = ((totalQ % 4) + 4) % 4;
    const startMonth = qIdx * 3;
    const endMonth = startMonth + 2;
    const lastDay = new Date(Date.UTC(qYear, endMonth + 1, 0)).getUTCDate();
    const fromIso = `${qYear}-${pad2(startMonth + 1)}-01`;
    const toIso = `${qYear}-${pad2(endMonth + 1)}-${pad2(lastDay)}`;
    const metrics = computeBucketMetrics(reservations, safeUnits, fromIso, toIso);
    points.push({
      key: `q${qIdx + 1}-${qYear}`,
      labelAr: `ربع ${qIdx + 1} · ${String(qYear).slice(-2)}`,
      labelEn: `Q${qIdx + 1} ${String(qYear).slice(-2)}`,
      ...metrics,
    });
  }

  const lastQ = points[points.length - 1];
  const prevQ = points[points.length - 2];
  return {
    ...formatDeltaLabel(lastQ?.revenue ?? 0, prevQ?.revenue ?? 0, 'year'),
    hasAnyData: points.some((p) => p.revenue > 0 || p.bookings > 0),
    points,
  };
}

export interface DashboardCategoryMetric {
  id: string;
  nameAr: string;
  nameEn: string;
  units: number;
  occupancyPct: number;
  revenue: number;
  avgRate: number;
  bookingsCount: number;
}

export interface DashboardSourceMetric {
  nameAr: string;
  nameEn: string;
  revenue: number;
  bookings: number;
  pct: number;
}

export interface LiveDashboardSummary {
  rangeDays: number;
  periodRevenue: number;
  collectedRevenue: number;
  partialRevenue: number;
  awaitingRevenue: number;
  refundedAmount: number;
  collectionRatePct: number;
  roomNightsSold: number;
  adr: number;
  revPar: number;
  avgStayNights: number;
  todayArrivals: number;
  todayDepartures: number;
  pendingTransfers: number;
  periodBookingsCount: number;
  confirmedCount: number;
  checkedOutCount: number;
  inHouseCount: number;
  pendingCount: number;
  cancelledCount: number;
  cancellationRate: string;
  categoryMetrics: DashboardCategoryMetric[];
  sourceMetrics: DashboardSourceMetric[];
}

export function computeDashboardSummary(
  reservations: AdminReservation[],
  apartments: ManagedApartment[],
  categories: ManagedCategory[],
  rangeFrom: string,
  rangeTo: string,
  todayIso = getLocalTodayIso()
): LiveDashboardSummary {
  const startDay = parseIsoToUtcDay(rangeFrom);
  const endDay = parseIsoToUtcDay(rangeTo);
  const rangeDays =
    Number.isNaN(startDay) || Number.isNaN(endDay) ? 1 : Math.max(1, endDay - startDay + 1);
  const totalUnits = apartments.length;
  const capacityUnitNights = Math.max(0, totalUnits) * rangeDays;

  const aptToCategory = new Map<number, string>();
  const unitsByCategory = new Map<string, number>();
  for (const cat of categories) {
    unitsByCategory.set(cat.id, 0);
  }
  for (const apt of apartments) {
    aptToCategory.set(apt.number, apt.category);
    unitsByCategory.set(apt.category, (unitsByCategory.get(apt.category) ?? 0) + 1);
  }

  let periodRevenue = 0;
  let collectedRevenue = 0;
  let partialRevenue = 0;
  let awaitingRevenue = 0;
  let refundedAmount = 0;
  let roomNightsSold = 0;
  let activeBookingsInRange = 0;
  let stayNightsSum = 0;

  let confirmedCount = 0;
  let checkedOutCount = 0;
  let inHouseCount = 0;
  let pendingCount = 0;
  let cancelledCount = 0;
  let periodBookingsCount = 0;

  let todayArrivals = 0;
  let todayDepartures = 0;
  let pendingTransfers = 0;

  const catRevenueMap = new Map<string, number>();
  const catNightsMap = new Map<string, number>();
  const catBookingsMap = new Map<string, number>();
  const sourceMap = new Map<string, { nameAr: string; nameEn: string; revenue: number; bookings: number }>();

  for (const r of reservations) {
    if (r.status !== 'cancelled') {
      if (r.checkIn === todayIso) todayArrivals += 1;
      if (r.checkOut === todayIso) todayDepartures += 1;
      if (r.payment === 'awaiting' || r.payment === 'partial') pendingTransfers += 1;
    }

    const overlap = getOverlapNights(r.checkIn, r.checkOut, rangeFrom, rangeTo);
    const checkInInside = r.checkIn >= rangeFrom && r.checkIn <= rangeTo;
    if (overlap <= 0 && !checkInInside) continue;

    periodBookingsCount += 1;
    if (r.status === 'confirmed') confirmedCount += 1;
    else if (r.status === 'checked_out') checkedOutCount += 1;
    else if (r.status === 'checked_in') inHouseCount += 1;
    else if (r.status === 'pending') pendingCount += 1;
    else if (r.status === 'cancelled') cancelledCount += 1;

    if (r.payment === 'refunded') {
      refundedAmount += Number.isFinite(r.total) && r.total > 0 ? Math.round(r.total) : 0;
    }

    if (!isRevenueCountable(r) || overlap <= 0) continue;

    const units = Math.max(1, Math.round(r.apartmentsCount || 1));
    const allocated = getAllocatedRevenue(r, overlap);
    const soldNights = overlap * units;

    periodRevenue += allocated;
    roomNightsSold += soldNights;
    activeBookingsInRange += 1;
    stayNightsSum += getEffectiveNights(r);

    if (r.payment === 'paid') collectedRevenue += allocated;
    else if (r.payment === 'partial') partialRevenue += allocated;
    else if (r.payment === 'awaiting') awaitingRevenue += allocated;

    const rawAptNums =
      Array.isArray(r.aptNumbers) && r.aptNumbers.length > 0
        ? Array.from(new Set(r.aptNumbers.filter((n) => Number.isFinite(n) && n > 0)))
        : [r.aptNumber];
    const aptNums = rawAptNums.length > 0 ? rawAptNums : [r.aptNumber];
    const shareRevenue = allocated / aptNums.length;
    const shareNights = soldNights / aptNums.length;
    const seenCatIds = new Set<string>();
    for (const aptNum of aptNums) {
      const catId = aptToCategory.get(aptNum) ?? categories[0]?.id ?? 'other';
      catRevenueMap.set(catId, (catRevenueMap.get(catId) ?? 0) + shareRevenue);
      catNightsMap.set(catId, (catNightsMap.get(catId) ?? 0) + shareNights);
      if (!seenCatIds.has(catId)) {
        seenCatIds.add(catId);
        catBookingsMap.set(catId, (catBookingsMap.get(catId) ?? 0) + 1);
      }
    }

    const srcKey = (r.sourceEn || r.source || 'Direct Website').trim();
    const prevSrc = sourceMap.get(srcKey) ?? {
      nameAr: (r.source || srcKey).trim(),
      nameEn: (r.sourceEn || srcKey).trim(),
      revenue: 0,
      bookings: 0,
    };
    prevSrc.revenue += allocated;
    prevSrc.bookings += 1;
    sourceMap.set(srcKey, prevSrc);
  }

  const adr = roomNightsSold > 0 ? Math.round(periodRevenue / roomNightsSold) : 0;
  const revPar = capacityUnitNights > 0 ? Math.round(periodRevenue / capacityUnitNights) : 0;
  const avgStayNights =
    activeBookingsInRange > 0
      ? Math.round((stayNightsSum / activeBookingsInRange) * 10) / 10
      : 0;
  const collectionRatePct =
    periodRevenue > 0 ? Math.round((collectedRevenue / periodRevenue) * 100) : 0;
  const cancellationRate =
    periodBookingsCount > 0 ? ((cancelledCount / periodBookingsCount) * 100).toFixed(1) : '0.0';

  const categoryMetrics: DashboardCategoryMetric[] = categories.map((cat) => {
    const units = unitsByCategory.get(cat.id) ?? 0;
    const rev = Math.round(catRevenueMap.get(cat.id) ?? 0);
    const nights = catNightsMap.get(cat.id) ?? 0;
    const cap = units * rangeDays;
    return {
      id: cat.id,
      nameAr: cat.ar,
      nameEn: cat.en,
      units,
      occupancyPct: cap > 0 ? Math.min(100, Math.round((nights / cap) * 100)) : 0,
      revenue: rev,
      avgRate: nights > 0 ? Math.round(rev / nights) : 0,
      bookingsCount: catBookingsMap.get(cat.id) ?? 0,
    };
  });

  const sourceMetrics: DashboardSourceMetric[] = Array.from(sourceMap.values())
    .sort((a, b) => b.revenue - a.revenue)
    .map((s) => ({
      ...s,
      revenue: Math.round(s.revenue),
      pct: periodRevenue > 0 ? Math.round((s.revenue / periodRevenue) * 100) : 0,
    }));

  return {
    rangeDays,
    periodRevenue: Math.round(periodRevenue),
    collectedRevenue: Math.round(collectedRevenue),
    partialRevenue: Math.round(partialRevenue),
    awaitingRevenue: Math.round(awaitingRevenue),
    refundedAmount: Math.round(refundedAmount),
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
  };
}
