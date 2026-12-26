import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import bramHeroSuiteImg from '../assets/images/bram_hero_suite_1798149774443.jpg';
import bramSuiteBedroomImg from '../assets/images/bram_suite_bedroom_1798149774382.jpg';
import bramLoungeCafeImg from '../assets/images/bram_lounge_cafe_1798149774922.jpg';
import bramRooftopPoolImg from '../assets/images/bram_indoor_pool_1798218723797.jpg';
import bramAptStudioImg from '../assets/images/bram_apt_studio_1798152742090.jpg';
import bramAptLivingCornerImg from '../assets/images/bram_apt_living_corner_1798152742017.jpg';
import bramAptKitchenImg from '../assets/images/bram_apt_kitchen_1798152742354.jpg';
import bramAptTwinBedroomImg from '../assets/images/bram_apt_twin_bedroom_1798152743146.jpg';
import bramAptFamilySalonImg from '../assets/images/bram_apt_family_salon_1798152743105.jpg';
import bramAptBathroomImg from '../assets/images/bram_apt_bathroom_1798152743746.jpg';
import {
  APARTMENTS_CONTENT,
  type ApartmentCategory,
  type ApartmentItem,
  type ApartmentLang,
  type ApartmentPhoto,
} from '../data/apartmentsContent';
import {
  type AdminApartmentRow,
  type UnitStatus,
} from '../data/adminMockData';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { useFirebaseAuth } from './FirebaseAuthContext';
import { commitChunkedSets, sanitizeFirestoreId, stripUndefined } from '../utils/firestoreSync';

export type ApartmentCategoryId = Exclude<ApartmentCategory, 'all'>;
export type CategoryBadgeTone = 'gold' | 'sky' | 'emerald' | 'violet' | 'rose' | 'stone';

export interface ManagedCategory {
  id: string;
  ar: string;
  en: string;
  tone: CategoryBadgeTone;
  defaultImage: string;
  defaultGallery: ApartmentPhoto[];
  isDefault?: boolean;
}

export interface LocalizedApartmentText {
  name: string;
  categoryLabel: string;
  shortSpec: string;
  secondarySpec: string;
  bedsLabel: string;
  kitchenLabel: string;
  description: string;
  imageAlt: string;
  features: string[];
}

export interface ManagedApartment {
  id: string;
  number: number;
  category: string;
  floor: number;
  areaSqm: number;
  guests: number;
  bedrooms: number;
  bathrooms: number;
  nightlyPrice: number;
  status: UnitStatus;
  enabled: boolean;
  notes: string;
  image: string;
  gallery: ApartmentPhoto[];
  customImages?: boolean;
  ar: LocalizedApartmentText;
  en: LocalizedApartmentText;
}

export interface ApartmentsKpiCounts {
  total: number;
  visible: number;
  hidden: number;
  available: number;
  occupied: number;
  reserved: number;
  cleaning: number;
  maintenance: number;
  occupancyPct: number;
  avgNightlyPrice: number;
}

export interface BulkAdjustOptions {
  scope: 'all' | string;
  mode: 'percent' | 'fixed';
  delta: number;
}

export type CloudActionFailureReason =
  | 'local_data_image'
  | 'image_url_too_long'
  | 'cloud_error'
  | 'not_admin';

export interface CloudActionResult {
  ok: boolean;
  reason?: CloudActionFailureReason;
  affectedNumbers?: number[];
}

export interface BulkAdjustResult extends CloudActionResult {
  count: number;
}

export const LOCAL_DATA_IMAGE_ERROR = 'LOCAL_DATA_IMAGE_NOT_UPLOADED';
export const IMAGE_URL_TOO_LONG_ERROR = 'IMAGE_URL_TOO_LONG';

export function isLocalDataImageUrl(src: unknown): boolean {
  return typeof src === 'string' && src.trim().toLowerCase().startsWith('data:image/');
}

export function getUnuploadedDataImageCount(
  image: string | undefined,
  gallery: ApartmentPhoto[] | undefined
): number {
  const seen = new Set<string>();
  if (image && isLocalDataImageUrl(image)) {
    seen.add(image.trim());
  }
  if (Array.isArray(gallery)) {
    for (const item of gallery) {
      if (isLocalDataImageUrl(item?.src)) {
        seen.add(item.src.trim());
      }
    }
  }
  return seen.size;
}

export function hasUnuploadedDataImages(
  apt: Pick<ManagedApartment, 'image' | 'gallery'>
): boolean {
  return getUnuploadedDataImageCount(apt.image, apt.gallery) > 0;
}

export function hasImageUrlTooLong(
  apt: Pick<ManagedApartment, 'image' | 'gallery'>,
  maxLen = 1000
): boolean {
  if (typeof apt.image === 'string' && apt.image.trim().length > maxLen) return true;
  if (Array.isArray(apt.gallery)) {
    for (const item of apt.gallery.slice(0, 16)) {
      if (typeof item?.src === 'string' && item.src.trim().length > maxLen) return true;
    }
  }
  return false;
}

function hasCategoryDataImages(
  cat: Pick<ManagedCategory, 'defaultImage' | 'defaultGallery'>
): boolean {
  if (isLocalDataImageUrl(cat.defaultImage)) return true;
  if (Array.isArray(cat.defaultGallery)) {
    for (const item of cat.defaultGallery) {
      if (isLocalDataImageUrl(item?.src)) return true;
    }
  }
  return false;
}

function classifyCloudError(err: unknown): CloudActionFailureReason {
  if (err instanceof Error) {
    if (err.message === LOCAL_DATA_IMAGE_ERROR) return 'local_data_image';
    if (err.message === IMAGE_URL_TOO_LONG_ERROR) return 'image_url_too_long';
  }
  return 'cloud_error';
}

export const CATEGORY_BADGE_TONES: Record<
  CategoryBadgeTone,
  { ar: string; en: string; badge: string; dot: string; swatch: string }
> = {
  gold: {
    ar: 'ذهبي',
    en: 'Gold',
    badge: 'border-[#C89119] bg-[#FBF3DC] text-[#6B4A06]',
    dot: 'bg-[#C89119]',
    swatch: 'bg-[#E6BF5A] border-[#A27008]',
  },
  sky: {
    ar: 'سماوي',
    en: 'Sky',
    badge: 'border-[#7BA3C9] bg-[#EEF5FB] text-[#1E4B73]',
    dot: 'bg-[#2C6BA0]',
    swatch: 'bg-[#7BA3C9] border-[#2C6BA0]',
  },
  emerald: {
    ar: 'زمردي',
    en: 'Emerald',
    badge: 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]',
    dot: 'bg-[#2F8046]',
    swatch: 'bg-[#79BE8C] border-[#2F8046]',
  },
  violet: {
    ar: 'ليلكي',
    en: 'Violet',
    badge: 'border-[#B6A7D6] bg-[#F4F0FA] text-[#4E3A7A]',
    dot: 'bg-[#7559AE]',
    swatch: 'bg-[#B6A7D6] border-[#7559AE]',
  },
  rose: {
    ar: 'وردي',
    en: 'Rose',
    badge: 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]',
    dot: 'bg-[#B93A46]',
    swatch: 'bg-[#DA8A91] border-[#B93A46]',
  },
  stone: {
    ar: 'حجري',
    en: 'Stone',
    badge: 'border-[#C6C0B4] bg-[#F2EFE7] text-[#4E4F54]',
    dot: 'bg-[#8A8376]',
    swatch: 'bg-[#C6C0B4] border-[#757066]',
  },
};

export interface BramLibraryPhoto {
  id: string;
  src: string;
  labelAr: string;
  labelEn: string;
}

export const BRAM_IMAGE_LIBRARY: BramLibraryPhoto[] = [
  { id: 'lib-studio', src: bramAptStudioImg, labelAr: 'استوديو فندقي', labelEn: 'Hotel Studio' },
  { id: 'lib-hero', src: bramHeroSuiteImg, labelAr: 'جناح رئيسي فاخر', labelEn: 'Executive Suite' },
  { id: 'lib-bedroom', src: bramSuiteBedroomImg, labelAr: 'غرفة نوم رئيسية', labelEn: 'Master Bedroom' },
  { id: 'lib-twin', src: bramAptTwinBedroomImg, labelAr: 'غرفة أسرّة مزدوجة', labelEn: 'Twin Bedroom' },
  { id: 'lib-living', src: bramAptLivingCornerImg, labelAr: 'صالة معيشة أنيقة', labelEn: 'Living Corner' },
  { id: 'lib-family', src: bramAptFamilySalonImg, labelAr: 'مجلس عائلي واسع', labelEn: 'Family Salon' },
  { id: 'lib-kitchen', src: bramAptKitchenImg, labelAr: 'مطبخ مجهز بالكامل', labelEn: 'Equipped Kitchen' },
  { id: 'lib-bath', src: bramAptBathroomImg, labelAr: 'دورة مياه رخامية', labelEn: 'Marble Bathroom' },
  { id: 'lib-lounge', src: bramLoungeCafeImg, labelAr: 'لاونج ومقهى برام', labelEn: 'Bram Lounge Cafe' },
  { id: 'lib-pool', src: bramRooftopPoolImg, labelAr: 'المسبح الداخلي', labelEn: 'Indoor Pool' },
];

export const DEFAULT_CATEGORIES: ManagedCategory[] = [
  {
    id: 'studio',
    ar: 'استوديو',
    en: 'Studio',
    tone: 'gold',
    defaultImage: bramAptStudioImg,
    defaultGallery: [
      { src: bramAptStudioImg, alt: 'استوديو فندقي في برام' },
      { src: bramAptKitchenImg, alt: 'مطبخ مجهز داخل شقق برام الفندقية' },
      { src: bramAptBathroomImg, alt: 'دورة مياه رخامية بتجهيزات نحاسية' },
    ],
    isDefault: true,
  },
  {
    id: 'one-br',
    ar: 'غرفة وصالة',
    en: '1 Bedroom',
    tone: 'sky',
    defaultImage: bramAptLivingCornerImg,
    defaultGallery: [
      { src: bramAptLivingCornerImg, alt: 'صالة معيشة في شقة غرفة وصالة ببرام' },
      { src: bramSuiteBedroomImg, alt: 'غرفة نوم فندقية هادئة في برام' },
      { src: bramAptBathroomImg, alt: 'دورة مياه رخامية بتجهيزات نحاسية' },
    ],
    isDefault: true,
  },
  {
    id: 'two-br',
    ar: 'غرفتان وصالة',
    en: '2 Bedrooms',
    tone: 'emerald',
    defaultImage: bramAptTwinBedroomImg,
    defaultGallery: [
      { src: bramAptTwinBedroomImg, alt: 'غرفة نوم واسعة في شقة غرفتين وصالة ببرام' },
      { src: bramAptKitchenImg, alt: 'مطبخ مجهز داخل شقق برام الفندقية' },
      { src: bramAptBathroomImg, alt: 'دورة مياه رخامية بتجهيزات نحاسية' },
    ],
    isDefault: true,
  },
  {
    id: 'family',
    ar: 'عائلية',
    en: 'Family',
    tone: 'violet',
    defaultImage: bramAptFamilySalonImg,
    defaultGallery: [
      { src: bramAptFamilySalonImg, alt: 'مجلس عائلي رحب في شقق برام' },
      { src: bramSuiteBedroomImg, alt: 'غرفة نوم رئيسية فاخرة في برام' },
      { src: bramAptKitchenImg, alt: 'مطبخ عائلي مجهز في برام' },
    ],
    isDefault: true,
  },
];

/* Legacy alias kept for safe backwards references */
export const APARTMENT_CATEGORY_META: Record<
  string,
  { ar: string; en: string; badge: string; defaultImage: string; defaultGallery: ApartmentPhoto[] }
> = Object.fromEntries(
  DEFAULT_CATEGORIES.map((c) => [
    c.id,
    {
      ar: c.ar,
      en: c.en,
      badge: CATEGORY_BADGE_TONES[c.tone].badge,
      defaultImage: c.defaultImage,
      defaultGallery: c.defaultGallery,
    },
  ])
);

/* Soft, elegant Bram palettes — strictly NO black backgrounds inside sections */
export const APARTMENT_STATUS_META: Record<
  UnitStatus,
  { ar: string; en: string; badge: string; select: string; dot: string }
> = {
  available: {
    ar: 'متاحة',
    en: 'Available',
    badge: 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]',
    select: 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]',
    dot: 'bg-[#2F8046]',
  },
  occupied: {
    ar: 'مقيمة',
    en: 'Occupied',
    badge: 'border-[#C89119] bg-[#FBF3DC] text-[#6B4A06]',
    select: 'border-[#C89119] bg-[#FBF3DC] text-[#6B4A06]',
    dot: 'bg-[#C89119]',
  },
  reserved: {
    ar: 'محجوزة',
    en: 'Reserved',
    badge: 'border-[#7BA3C9] bg-[#EEF5FB] text-[#1E4B73]',
    select: 'border-[#7BA3C9] bg-[#EEF5FB] text-[#1E4B73]',
    dot: 'bg-[#2C6BA0]',
  },
  cleaning: {
    ar: 'تنظيف',
    en: 'Cleaning',
    badge: 'border-[#C6C0B4] bg-[#F2EFE7] text-[#4E4F54]',
    select: 'border-[#C6C0B4] bg-[#F2EFE7] text-[#4E4F54]',
    dot: 'bg-[#8A8376]',
  },
  maintenance: {
    ar: 'صيانة',
    en: 'Maintenance',
    badge: 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]',
    select: 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]',
    dot: 'bg-[#B93A46]',
  },
};

const STORAGE_KEY = 'bram_managed_apartments_v1';
const CATEGORIES_STORAGE_KEY = 'bram_managed_categories_v1';

function isPersistentUserSrc(src: unknown): src is string {
  return (
    typeof src === 'string' &&
    (src.startsWith('data:image/') || src.startsWith('https://') || src.startsWith('http://'))
  );
}

function hydrateCategories(): ManagedCategory[] {
  if (typeof window === 'undefined') return DEFAULT_CATEGORIES;
  try {
    const raw = window.localStorage.getItem(CATEGORIES_STORAGE_KEY);
    if (!raw) return DEFAULT_CATEGORIES;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_CATEGORIES;
    const defaultById = new Map(DEFAULT_CATEGORIES.map((d) => [d.id, d]));
    const cleaned = parsed
      .filter((c): c is Partial<ManagedCategory> & { id: string } => Boolean(c && typeof c.id === 'string' && c.id.trim().length > 0))
      .map((c): ManagedCategory => {
        const fallback = defaultById.get(c.id);
        const tone: CategoryBadgeTone =
          c.tone && c.tone in CATEGORY_BADGE_TONES ? c.tone : fallback?.tone ?? 'gold';
        const defaultImage = isPersistentUserSrc(c.defaultImage)
          ? c.defaultImage
          : fallback?.defaultImage ?? bramAptStudioImg;
        const defaultGallery =
          Array.isArray(c.defaultGallery) && c.defaultGallery.length > 0
            ? c.defaultGallery.filter((g) => g && typeof g.src === 'string' && g.src.length > 0)
            : fallback?.defaultGallery ?? [{ src: defaultImage, alt: c.ar || c.en || 'شقة برام' }];
        return {
          id: c.id.trim(),
          ar: typeof c.ar === 'string' && c.ar.trim() ? c.ar.trim() : fallback?.ar ?? c.id,
          en: typeof c.en === 'string' && c.en.trim() ? c.en.trim() : fallback?.en ?? c.id,
          tone,
          defaultImage,
          defaultGallery,
          isDefault: Boolean(fallback),
        };
      });
    return cleaned.length > 0 ? cleaned : DEFAULT_CATEGORIES;
  } catch {
    return DEFAULT_CATEGORIES;
  }
}

function buildSeedApartments(): ManagedApartment[] {
  const enById = new Map(APARTMENTS_CONTENT.en.items.map((item) => [item.id, item]));
  const catById = new Map(DEFAULT_CATEGORIES.map((c) => [c.id, c]));

  return APARTMENTS_CONTENT.ar.items.map((arItem, idx) => {
    const enItem = enById.get(arItem.id) ?? APARTMENTS_CONTENT.en.items[idx] ?? arItem;
    const meta = catById.get(arItem.category) ?? DEFAULT_CATEGORIES[0];
    return {
      id: arItem.id,
      number: arItem.number,
      category: arItem.category,
      floor: arItem.floor,
      areaSqm: arItem.areaSqm,
      guests: arItem.guests,
      bedrooms: arItem.bedrooms,
      bathrooms: arItem.bathrooms,
      nightlyPrice: arItem.nightlyPrice,
      status: 'available',
      enabled: true,
      notes: '',
      image: arItem.image || meta.defaultImage,
      gallery: arItem.gallery?.length ? arItem.gallery : meta.defaultGallery,
      customImages: false,
      ar: {
        name: arItem.name,
        categoryLabel: arItem.categoryLabel,
        shortSpec: arItem.shortSpec,
        secondarySpec: arItem.secondarySpec,
        bedsLabel: arItem.bedsLabel,
        kitchenLabel: arItem.kitchenLabel,
        description: arItem.description,
        imageAlt: arItem.imageAlt,
        features: [...arItem.features],
      },
      en: {
        name: enItem.name,
        categoryLabel: enItem.categoryLabel,
        shortSpec: enItem.shortSpec,
        secondarySpec: enItem.secondarySpec,
        bedsLabel: enItem.bedsLabel,
        kitchenLabel: enItem.kitchenLabel,
        description: enItem.description,
        imageAlt: enItem.imageAlt,
        features: [...enItem.features],
      },
    };
  });
}

function hydrateApartments(): ManagedApartment[] {
  const seed = buildSeedApartments();
  if (typeof window === 'undefined') return seed;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return seed;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return seed;
    const seedById = new Map(seed.map((s) => [s.id, s]));
    const libSrcSet = new Set(BRAM_IMAGE_LIBRARY.map((p) => p.src));

    return parsed
      .filter(
        (item): item is ManagedApartment =>
          Boolean(item && typeof item.id === 'string' && typeof item.number === 'number')
      )
      .map((item) => {
        const fallback = seedById.get(item.id);
        const cat =
          typeof item.category === 'string' && item.category.trim().length > 0
            ? item.category.trim()
            : fallback?.category ?? 'studio';
        const catMeta = DEFAULT_CATEGORIES.find((c) => c.id === cat) ?? DEFAULT_CATEGORIES[0];

        const keepCustom = Boolean(item.customImages);
        const resolvedImage =
          keepCustom && typeof item.image === 'string' && item.image.length > 0
            ? item.image
            : isPersistentUserSrc(item.image) || libSrcSet.has(item.image)
              ? item.image
              : fallback?.image || catMeta.defaultImage;

        const hasValidSavedGallery =
          Array.isArray(item.gallery) &&
          item.gallery.length > 0 &&
          item.gallery.every((g) => g && typeof g.src === 'string' && g.src.length > 0);

        const resolvedGallery =
          keepCustom && hasValidSavedGallery
            ? item.gallery
            : hasValidSavedGallery &&
                item.gallery.some((g) => isPersistentUserSrc(g.src))
              ? item.gallery
              : fallback?.gallery?.length
                ? fallback.gallery
                : catMeta.defaultGallery;

        return {
          ...item,
          category: cat,
          enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
          notes: typeof item.notes === 'string' ? item.notes : '',
          image: resolvedImage,
          gallery: resolvedGallery,
          customImages: keepCustom,
          ar: {
            ...(fallback?.ar ?? item.ar),
            ...item.ar,
            features: Array.isArray(item.ar?.features)
              ? item.ar.features
              : fallback?.ar.features ?? [],
          },
          en: {
            ...(fallback?.en ?? item.en),
            ...item.en,
            features: Array.isArray(item.en?.features)
              ? item.en.features
              : fallback?.en.features ?? [],
          },
        };
      });
  } catch {
    return seed;
  }
}

function toLocalizedItem(
  apt: ManagedApartment,
  lang: ApartmentLang,
  categoriesMap: Map<string, ManagedCategory>
): ApartmentItem {
  const txt = apt[lang];
  const meta = categoriesMap.get(apt.category) ?? DEFAULT_CATEGORIES[0];
  const coverSrc = apt.image || apt.gallery?.[0]?.src || meta.defaultImage;
  const normalizedGallery: ApartmentPhoto[] =
    apt.gallery && apt.gallery.length > 0
      ? apt.gallery
      : [{ src: coverSrc, alt: txt.imageAlt || txt.name }];

  return {
    id: apt.id,
    number: apt.number,
    name: txt.name || (lang === 'ar' ? `الشقة ${apt.number}` : `Apartment ${apt.number}`),
    category: apt.category,
    categoryLabel: meta[lang] || txt.categoryLabel,
    shortSpec:
      txt.shortSpec ||
      (lang === 'ar'
        ? `${apt.guests} ضيوف · ${apt.areaSqm} م²`
        : `${apt.guests} guests · ${apt.areaSqm} sqm`),
    secondarySpec: txt.secondarySpec || `${txt.bedsLabel} · ${txt.kitchenLabel}`.trim(),
    areaSqm: apt.areaSqm,
    floor: apt.floor,
    guests: apt.guests,
    bedrooms: apt.bedrooms,
    bathrooms: apt.bathrooms,
    bedsLabel: txt.bedsLabel,
    kitchenLabel: txt.kitchenLabel,
    nightlyPrice: apt.nightlyPrice,
    description: txt.description,
    image: coverSrc,
    imageAlt: txt.imageAlt || txt.name,
    gallery: normalizedGallery,
    features: txt.features,
  };
}

function assertCloudImageUrlSafe(src: unknown): string {
  const clean = typeof src === 'string' ? src.trim() : '';
  if (!clean) return '';
  if (isLocalDataImageUrl(clean)) {
    throw new Error(LOCAL_DATA_IMAGE_ERROR);
  }
  if (clean.length > 1000) {
    throw new Error(IMAGE_URL_TOO_LONG_ERROR);
  }
  return clean;
}

function assertCategoriesCloudSafe(categories: ManagedCategory[]): void {
  for (const cat of categories) {
    assertCloudImageUrlSafe(cat.defaultImage);
    if (Array.isArray(cat.defaultGallery)) {
      for (const item of cat.defaultGallery) {
        assertCloudImageUrlSafe(item?.src);
      }
    }
  }
}

function serializeApartmentForCloud(apt: ManagedApartment): Record<string, unknown> {
  const safeId = sanitizeFirestoreId(apt.id, `apt-${apt.number}`);
  const safeCover = assertCloudImageUrlSafe(apt.image);
  const safeGallery = (apt.gallery || []).slice(0, 16).map((g) => ({
    src: assertCloudImageUrlSafe(g.src),
    alt: (g.alt || '').slice(0, 240),
  }));
  return stripUndefined({
    id: safeId,
    number: Math.max(1, Math.min(9999, Math.round(apt.number))),
    category: (apt.category || 'studio').trim().slice(0, 80),
    floor: Math.max(-2, Math.min(200, Math.round(apt.floor))),
    areaSqm: Math.max(1, Math.min(5000, Number(apt.areaSqm) || 30)),
    guests: Math.max(1, Math.min(100, Math.round(apt.guests))),
    bedrooms: Math.max(0, Math.min(50, Math.round(apt.bedrooms))),
    bathrooms: Math.max(0, Math.min(50, Math.round(apt.bathrooms))),
    nightlyPrice: Math.max(1, Math.min(1000000, Math.round(apt.nightlyPrice))),
    status: apt.status,
    enabled: Boolean(apt.enabled),
    notes: (apt.notes || '').slice(0, 1000),
    image: safeCover,
    gallery: safeGallery,
    customImages: Boolean(apt.customImages),
    ar: {
      name: apt.ar.name,
      categoryLabel: apt.ar.categoryLabel,
      shortSpec: apt.ar.shortSpec,
      secondarySpec: apt.ar.secondarySpec,
      bedsLabel: apt.ar.bedsLabel,
      kitchenLabel: apt.ar.kitchenLabel,
      description: apt.ar.description,
      imageAlt: apt.ar.imageAlt,
      features: apt.ar.features,
    },
    en: {
      name: apt.en.name,
      categoryLabel: apt.en.categoryLabel,
      shortSpec: apt.en.shortSpec,
      secondarySpec: apt.en.secondarySpec,
      bedsLabel: apt.en.bedsLabel,
      kitchenLabel: apt.en.kitchenLabel,
      description: apt.en.description,
      imageAlt: apt.en.imageAlt,
      features: apt.en.features,
    },
    updatedAt: serverTimestamp(),
  });
}

function normalizeCloudCategoryList(parsed: unknown): ManagedCategory[] | null {
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const defaultById = new Map(DEFAULT_CATEGORIES.map((d) => [d.id, d]));
  const cleaned = parsed
    .filter((c): c is Partial<ManagedCategory> & { id: string } =>
      Boolean(c && typeof c.id === 'string' && c.id.trim().length > 0)
    )
    .slice(0, 30)
    .map((c): ManagedCategory => {
      const fallback = defaultById.get(c.id);
      const tone: CategoryBadgeTone =
        c.tone && c.tone in CATEGORY_BADGE_TONES ? c.tone : fallback?.tone ?? 'gold';
      const defaultImage =
        typeof c.defaultImage === 'string' && c.defaultImage.length > 0
          ? c.defaultImage
          : fallback?.defaultImage ?? bramAptStudioImg;
      const defaultGallery =
        Array.isArray(c.defaultGallery) && c.defaultGallery.length > 0
          ? c.defaultGallery.filter((g) => g && typeof g.src === 'string' && g.src.length > 0)
          : fallback?.defaultGallery ?? [{ src: defaultImage, alt: c.ar || c.en || 'شقة برام' }];
      return {
        id: c.id.trim(),
        ar: typeof c.ar === 'string' && c.ar.trim() ? c.ar.trim() : fallback?.ar ?? c.id,
        en: typeof c.en === 'string' && c.en.trim() ? c.en.trim() : fallback?.en ?? c.id,
        tone,
        defaultImage,
        defaultGallery,
        isDefault: Boolean(fallback),
      };
    });
  return cleaned.length > 0 ? cleaned : null;
}

interface ApartmentsContextValue {
  apartments: ManagedApartment[];
  categories: ManagedCategory[];
  adminRows: AdminApartmentRow[];
  kpiCounts: ApartmentsKpiCounts;
  hasCloudApartments: boolean;
  hasCloudCategories: boolean;
  isApartmentsCloudReady: boolean;
  apartmentsSyncError: boolean;
  categoriesSyncError: boolean;
  retryApartmentsSync: () => void;
  getCategoryMeta: (categoryId: string) => {
    id: string;
    ar: string;
    en: string;
    tone: CategoryBadgeTone;
    badge: string;
    dot: string;
    defaultImage: string;
    defaultGallery: ApartmentPhoto[];
  };
  getLocalizedApartments: (lang: ApartmentLang, options?: { onlyEnabled?: boolean }) => ApartmentItem[];
  saveApartment: (saved: ManagedApartment) => Promise<CloudActionResult>;
  deleteApartment: (id: string) => Promise<CloudActionResult>;
  updateApartmentStatus: (id: string, status: UnitStatus) => Promise<CloudActionResult>;
  toggleApartmentEnabled: (id: string) => Promise<CloudActionResult>;
  bulkAdjustPrices: (options: BulkAdjustOptions) => Promise<BulkAdjustResult>;
  resetApartments: () => Promise<CloudActionResult>;
  saveCategory: (cat: ManagedCategory) => Promise<CloudActionResult>;
  deleteCategory: (id: string, fallbackCategoryId: string) => Promise<CloudActionResult>;
  resetCategories: () => Promise<CloudActionResult>;
  seedApartmentsToCloud: () => Promise<void>;
}

const ApartmentsContext = createContext<ApartmentsContextValue | null>(null);

export function ApartmentsProvider({ children }: { children: ReactNode }) {
  const { isAdmin } = useFirebaseAuth();
  const [apartments, setApartments] = useState<ManagedApartment[]>(hydrateApartments);
  const [categories, setCategories] = useState<ManagedCategory[]>(hydrateCategories);
  const [hasCloudApartments, setHasCloudApartments] = useState(false);
  const [hasCloudCategories, setHasCloudCategories] = useState(false);
  const [apartmentsCloudReady, setApartmentsCloudReady] = useState(false);
  const [categoriesCloudReady, setCategoriesCloudReady] = useState(false);
  const [apartmentsSyncError, setApartmentsSyncError] = useState(false);
  const [categoriesSyncError, setCategoriesSyncError] = useState(false);
  const [syncAttempt, setSyncAttempt] = useState(0);
  const apartmentsRef = useRef(apartments);
  const categoriesRef = useRef(categories);

  useEffect(() => {
    apartmentsRef.current = apartments;
  }, [apartments]);

  useEffect(() => {
    categoriesRef.current = categories;
  }, [categories]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(apartments));
    } catch {
      // ignore quota errors gracefully
    }
  }, [apartments]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CATEGORIES_STORAGE_KEY, JSON.stringify(categories));
    } catch {
      // ignore quota errors gracefully
    }
  }, [categories]);

  // Real-time public read subscriptions
  useEffect(() => {
    setApartmentsSyncError(false);
    setCategoriesSyncError(false);

    const unsubApts = onSnapshot(
      query(collection(db, 'apartments'), limit(200)),
      (snap) => {
        setApartmentsSyncError(false);
        setApartmentsCloudReady(true);
        if (snap.empty) {
          setHasCloudApartments(false);
          return;
        }
        setHasCloudApartments(true);
        const docs = snap.docs
          .map((d): ManagedApartment | null => {
            const raw = d.data() as Record<string, unknown>;
            if (typeof raw.number !== 'number') return null;
            return {
              id: typeof raw.id === 'string' && raw.id ? raw.id : d.id,
              number: raw.number,
              category: typeof raw.category === 'string' ? raw.category : 'studio',
              floor: typeof raw.floor === 'number' ? raw.floor : 1,
              areaSqm: typeof raw.areaSqm === 'number' ? raw.areaSqm : 30,
              guests: typeof raw.guests === 'number' ? raw.guests : 2,
              bedrooms: typeof raw.bedrooms === 'number' ? raw.bedrooms : 1,
              bathrooms: typeof raw.bathrooms === 'number' ? raw.bathrooms : 1,
              nightlyPrice: typeof raw.nightlyPrice === 'number' ? raw.nightlyPrice : 250,
              status: (raw.status as UnitStatus) || 'available',
              enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
              notes: typeof raw.notes === 'string' ? raw.notes : '',
              image: typeof raw.image === 'string' ? raw.image : '',
              gallery: Array.isArray(raw.gallery) ? (raw.gallery as ApartmentPhoto[]) : [],
              customImages: Boolean(raw.customImages),
              ar: raw.ar as LocalizedApartmentText,
              en: raw.en as LocalizedApartmentText,
            };
          })
          .filter((a): a is ManagedApartment => a !== null);
        if (docs.length > 0) {
          setApartments(docs);
        }
      },
      (err) => {
        setApartmentsSyncError(true);
        setApartmentsCloudReady(true);
        try {
          handleFirestoreError(err, OperationType.LIST, 'apartments');
        } catch {
          // Logged with FirestoreErrorInfo
        }
      }
    );

    const unsubCats = onSnapshot(
      doc(db, 'site_config', 'categories'),
      (snap) => {
        setCategoriesSyncError(false);
        setCategoriesCloudReady(true);
        if (!snap.exists()) {
          setHasCloudCategories(false);
          return;
        }
        const normalized = normalizeCloudCategoryList(snap.data().items);
        if (!normalized) {
          setHasCloudCategories(false);
          return;
        }
        setHasCloudCategories(true);
        setCategories(normalized);
      },
      (err) => {
        setCategoriesSyncError(true);
        setCategoriesCloudReady(true);
        try {
          handleFirestoreError(err, OperationType.GET, 'site_config/categories');
        } catch {
          // Logged with FirestoreErrorInfo
        }
      }
    );

    return () => {
      unsubApts();
      unsubCats();
    };
  }, [syncAttempt]);

  const retryApartmentsSync = useCallback(() => {
    setApartmentsCloudReady(false);
    setCategoriesCloudReady(false);
    setApartmentsSyncError(false);
    setCategoriesSyncError(false);
    setSyncAttempt((prev) => prev + 1);
  }, []);

  const pushCategoriesDoc = useCallback(
    async (nextCategories: ManagedCategory[]) => {
      if (!isAdmin) {
        throw new Error('NOT_ADMIN');
      }
      assertCategoriesCloudSafe(nextCategories);
      try {
        await setDoc(doc(db, 'site_config', 'categories'), {
          items: stripUndefined(nextCategories.slice(0, 30)),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'site_config/categories');
      }
    },
    [isAdmin]
  );

  const pushSingleApartment = useCallback(
    async (apt: ManagedApartment) => {
      if (!isAdmin) {
        throw new Error('NOT_ADMIN');
      }
      const safeId = sanitizeFirestoreId(apt.id, `apt-${apt.number}`);
      const payload = serializeApartmentForCloud(apt);
      try {
        await setDoc(doc(db, 'apartments', safeId), payload);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `apartments/${safeId}`);
      }
    },
    [isAdmin]
  );

  const categoriesMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories]
  );

  const getCategoryMeta = useCallback(
    (categoryId: string) => {
      const found = categoriesMap.get(categoryId) ?? categories[0] ?? DEFAULT_CATEGORIES[0];
      const toneMeta = CATEGORY_BADGE_TONES[found.tone] ?? CATEGORY_BADGE_TONES.gold;
      return {
        id: found.id,
        ar: found.ar,
        en: found.en,
        tone: found.tone,
        badge: toneMeta.badge,
        dot: toneMeta.dot,
        defaultImage: found.defaultImage,
        defaultGallery: found.defaultGallery,
      };
    },
    [categoriesMap, categories]
  );

  const sortedApartments = useMemo(
    () => [...apartments].sort((a, b) => a.number - b.number),
    [apartments]
  );

  const adminRows = useMemo<AdminApartmentRow[]>(
    () =>
      sortedApartments.map((apt) => {
        const meta = getCategoryMeta(apt.category);
        return {
          id: apt.id,
          number: apt.number,
          nameAr: apt.ar.name,
          nameEn: apt.en.name,
          categoryAr: meta.ar,
          categoryEn: meta.en,
          floor: apt.floor,
          areaSqm: apt.areaSqm,
          guests: apt.guests,
          nightlyPrice: apt.nightlyPrice,
          status: apt.status,
          housekeeper: '',
        };
      }),
    [sortedApartments, getCategoryMeta]
  );

  const kpiCounts = useMemo<ApartmentsKpiCounts>(() => {
    const total = sortedApartments.length;
    const visible = sortedApartments.filter((a) => a.enabled).length;
    const hidden = total - visible;
    const available = sortedApartments.filter((a) => a.status === 'available').length;
    const occupied = sortedApartments.filter((a) => a.status === 'occupied').length;
    const reserved = sortedApartments.filter((a) => a.status === 'reserved').length;
    const cleaning = sortedApartments.filter((a) => a.status === 'cleaning').length;
    const maintenance = sortedApartments.filter((a) => a.status === 'maintenance').length;
    const occupancyPct = total > 0 ? Math.round(((occupied + reserved) / total) * 100) : 0;
    const avgNightlyPrice =
      total > 0
        ? Math.round(sortedApartments.reduce((sum, a) => sum + a.nightlyPrice, 0) / total)
        : 0;
    return {
      total,
      visible,
      hidden,
      available,
      occupied,
      reserved,
      cleaning,
      maintenance,
      occupancyPct,
      avgNightlyPrice,
    };
  }, [sortedApartments]);

  const getLocalizedApartments = useCallback(
    (lang: ApartmentLang, options?: { onlyEnabled?: boolean }): ApartmentItem[] => {
      const list = options?.onlyEnabled
        ? sortedApartments.filter((a) => a.enabled === true)
        : sortedApartments;
      return list.map((apt) => toLocalizedItem(apt, lang, categoriesMap));
    },
    [sortedApartments, categoriesMap]
  );

  const saveApartment = useCallback(
    async (saved: ManagedApartment): Promise<CloudActionResult> => {
      const meta = getCategoryMeta(saved.category);
      const cover = saved.image || saved.gallery?.[0]?.src || meta.defaultImage;
      const gallery =
        saved.gallery && saved.gallery.length > 0
          ? saved.gallery
          : [{ src: cover, alt: saved.ar.name || `الشقة ${saved.number}` }];

      const normalized: ManagedApartment = {
        ...saved,
        image: cover,
        gallery,
        customImages: true,
        ar: {
          ...saved.ar,
          categoryLabel: meta.ar,
          shortSpec: `${saved.guests} ضيوف · ${saved.areaSqm} م²`,
          secondarySpec: [saved.ar.bedsLabel, saved.ar.kitchenLabel].filter(Boolean).join(' · '),
          imageAlt: saved.ar.imageAlt || saved.ar.name,
        },
        en: {
          ...saved.en,
          categoryLabel: meta.en,
          shortSpec: `${saved.guests} guests · ${saved.areaSqm} sqm`,
          secondarySpec: [saved.en.bedsLabel, saved.en.kitchenLabel].filter(Boolean).join(' · '),
          imageAlt: saved.en.imageAlt || saved.en.name,
        },
      };

      if (hasUnuploadedDataImages(normalized)) {
        return {
          ok: false,
          reason: 'local_data_image',
          affectedNumbers: [normalized.number],
        };
      }
      if (hasImageUrlTooLong(normalized)) {
        return {
          ok: false,
          reason: 'image_url_too_long',
          affectedNumbers: [normalized.number],
        };
      }
      if (!isAdmin) {
        return { ok: false, reason: 'not_admin' };
      }

      const prevList = apartmentsRef.current;
      const idx = prevList.findIndex((a) => a.id === normalized.id);
      const nextList =
        idx >= 0
          ? prevList.map((a, i) => (i === idx ? normalized : a))
          : [...prevList, normalized];
      setApartments(nextList);

      try {
        await pushSingleApartment(normalized);
        return { ok: true };
      } catch (err) {
        setApartments(prevList);
        return {
          ok: false,
          reason: classifyCloudError(err),
          affectedNumbers: [normalized.number],
        };
      }
    },
    [getCategoryMeta, isAdmin, pushSingleApartment]
  );

  const deleteApartment = useCallback(
    async (id: string): Promise<CloudActionResult> => {
      if (!isAdmin) {
        return { ok: false, reason: 'not_admin' };
      }
      const prevList = apartmentsRef.current;
      setApartments(prevList.filter((a) => a.id !== id));
      const safeId = sanitizeFirestoreId(id);
      try {
        await deleteDoc(doc(db, 'apartments', safeId));
        return { ok: true };
      } catch (err) {
        setApartments(prevList);
        try {
          handleFirestoreError(err, OperationType.DELETE, `apartments/${safeId}`);
        } catch {
          // Logged with FirestoreErrorInfo
        }
        return { ok: false, reason: 'cloud_error' };
      }
    },
    [isAdmin]
  );

  const updateApartmentStatus = useCallback(
    async (id: string, status: UnitStatus): Promise<CloudActionResult> => {
      if (!isAdmin) {
        return { ok: false, reason: 'not_admin' };
      }
      const prevList = apartmentsRef.current;
      setApartments(prevList.map((a) => (a.id === id ? { ...a, status } : a)));
      if (!hasCloudApartments) {
        return { ok: true };
      }
      const safeId = sanitizeFirestoreId(id);
      try {
        await updateDoc(doc(db, 'apartments', safeId), {
          status,
          updatedAt: serverTimestamp(),
        });
        return { ok: true };
      } catch (err) {
        setApartments(prevList);
        try {
          handleFirestoreError(err, OperationType.UPDATE, `apartments/${safeId}`);
        } catch {
          // Logged with FirestoreErrorInfo
        }
        return { ok: false, reason: 'cloud_error' };
      }
    },
    [isAdmin, hasCloudApartments]
  );

  const toggleApartmentEnabled = useCallback(
    async (id: string): Promise<CloudActionResult> => {
      if (!isAdmin) {
        return { ok: false, reason: 'not_admin' };
      }
      const prevList = apartmentsRef.current;
      const current = prevList.find((a) => a.id === id);
      if (!current) {
        return { ok: false, reason: 'cloud_error' };
      }
      const nextEnabled = !current.enabled;
      setApartments(prevList.map((a) => (a.id === id ? { ...a, enabled: nextEnabled } : a)));
      if (!hasCloudApartments) {
        return { ok: true };
      }
      const safeId = sanitizeFirestoreId(id);
      try {
        await updateDoc(doc(db, 'apartments', safeId), {
          enabled: nextEnabled,
          updatedAt: serverTimestamp(),
        });
        return { ok: true };
      } catch (err) {
        setApartments(prevList);
        try {
          handleFirestoreError(err, OperationType.UPDATE, `apartments/${safeId}`);
        } catch {
          // Logged with FirestoreErrorInfo
        }
        return { ok: false, reason: 'cloud_error' };
      }
    },
    [isAdmin, hasCloudApartments]
  );

  const bulkAdjustPrices = useCallback(
    async (options: BulkAdjustOptions): Promise<BulkAdjustResult> => {
      if (!isAdmin) {
        return { ok: false, count: 0, reason: 'not_admin' };
      }
      const prevList = apartmentsRef.current;
      const changed: ManagedApartment[] = [];
      const nextList = prevList.map((a) => {
        if (options.scope !== 'all' && a.category !== options.scope) return a;
        const nextPrice =
          options.mode === 'percent'
            ? Math.round(a.nightlyPrice * (1 + options.delta / 100))
            : Math.round(a.nightlyPrice + options.delta);
        const updated: ManagedApartment = {
          ...a,
          nightlyPrice: Math.max(50, nextPrice),
        };
        changed.push(updated);
        return updated;
      });

      if (changed.length === 0) {
        return { ok: true, count: 0 };
      }

      if (hasCloudApartments) {
        const localImageNumbers = changed
          .filter((apt) => hasUnuploadedDataImages(apt))
          .map((apt) => apt.number);
        if (localImageNumbers.length > 0) {
          return {
            ok: false,
            count: 0,
            reason: 'local_data_image',
            affectedNumbers: localImageNumbers,
          };
        }
      }

      let entries: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];
      if (hasCloudApartments) {
        try {
          entries = changed.map((apt) => ({
            ref: doc(db, 'apartments', sanitizeFirestoreId(apt.id, `apt-${apt.number}`)),
            data: serializeApartmentForCloud(apt),
          }));
        } catch (err) {
          return { ok: false, count: 0, reason: classifyCloudError(err) };
        }
      }

      setApartments(nextList);

      if (hasCloudApartments) {
        try {
          await commitChunkedSets(entries);
        } catch (err) {
          setApartments(prevList);
          try {
            handleFirestoreError(err, OperationType.WRITE, 'apartments');
          } catch {
            // Logged with FirestoreErrorInfo
          }
          return { ok: false, count: 0, reason: classifyCloudError(err) };
        }
      }
      return { ok: true, count: changed.length };
    },
    [isAdmin, hasCloudApartments]
  );

  const resetApartments = useCallback(async (): Promise<CloudActionResult> => {
    if (!isAdmin) {
      return { ok: false, reason: 'not_admin' };
    }
    const prevList = apartmentsRef.current;
    const seed = buildSeedApartments();
    let entries: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];
    if (hasCloudApartments) {
      try {
        entries = seed.map((apt) => ({
          ref: doc(db, 'apartments', sanitizeFirestoreId(apt.id, `apt-${apt.number}`)),
          data: serializeApartmentForCloud(apt),
        }));
      } catch (err) {
        return { ok: false, reason: classifyCloudError(err) };
      }
    }

    setApartments(seed);

    if (hasCloudApartments) {
      try {
        await commitChunkedSets(entries);
      } catch (err) {
        setApartments(prevList);
        try {
          handleFirestoreError(err, OperationType.WRITE, 'apartments');
        } catch {
          // Logged with FirestoreErrorInfo
        }
        return { ok: false, reason: classifyCloudError(err) };
      }
    }
    return { ok: true };
  }, [isAdmin, hasCloudApartments]);

  const saveCategory = useCallback(
    async (cat: ManagedCategory): Promise<CloudActionResult> => {
      if (!isAdmin) {
        return { ok: false, reason: 'not_admin' };
      }
      const clean: ManagedCategory = {
        ...cat,
        id: cat.id.trim(),
        ar: cat.ar.trim(),
        en: cat.en.trim() || cat.ar.trim(),
      };
      if (hasCategoryDataImages(clean)) {
        return { ok: false, reason: 'local_data_image' };
      }

      const prevCats = categoriesRef.current;
      const prevApts = apartmentsRef.current;
      const idx = prevCats.findIndex((c) => c.id === clean.id);
      const nextCats =
        idx >= 0 ? prevCats.map((c, i) => (i === idx ? clean : c)) : [...prevCats, clean];

      const affected: ManagedApartment[] = [];
      const nextApts = prevApts.map((a) => {
        if (a.category !== clean.id) return a;
        const updated: ManagedApartment = {
          ...a,
          ar: { ...a.ar, categoryLabel: clean.ar },
          en: { ...a.en, categoryLabel: clean.en },
        };
        affected.push(updated);
        return updated;
      });

      if (hasCloudApartments && affected.length > 0) {
        const localImageNumbers = affected
          .filter((apt) => hasUnuploadedDataImages(apt))
          .map((apt) => apt.number);
        if (localImageNumbers.length > 0) {
          return {
            ok: false,
            reason: 'local_data_image',
            affectedNumbers: localImageNumbers,
          };
        }
      }

      let aptEntries: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];
      if (hasCloudApartments && affected.length > 0) {
        try {
          aptEntries = affected.map((apt) => ({
            ref: doc(db, 'apartments', sanitizeFirestoreId(apt.id, `apt-${apt.number}`)),
            data: serializeApartmentForCloud(apt),
          }));
        } catch (err) {
          return { ok: false, reason: classifyCloudError(err) };
        }
      }

      setCategories(nextCats);
      if (affected.length > 0) setApartments(nextApts);

      try {
        await pushCategoriesDoc(nextCats);
        if (aptEntries.length > 0) {
          await commitChunkedSets(aptEntries);
        }
        return { ok: true };
      } catch (err) {
        setCategories(prevCats);
        if (affected.length > 0) setApartments(prevApts);
        try {
          handleFirestoreError(err, OperationType.WRITE, 'site_config/categories');
        } catch {
          // Logged with FirestoreErrorInfo
        }
        return { ok: false, reason: classifyCloudError(err) };
      }
    },
    [isAdmin, hasCloudApartments, pushCategoriesDoc]
  );

  const deleteCategory = useCallback(
    async (id: string, fallbackCategoryId: string): Promise<CloudActionResult> => {
      if (!isAdmin) {
        return { ok: false, reason: 'not_admin' };
      }
      const prevCats = categoriesRef.current;
      if (prevCats.length <= 1) {
        return { ok: false, reason: 'cloud_error' };
      }
      const prevApts = apartmentsRef.current;
      const nextCats = prevCats.filter((c) => c.id !== id);
      const fallback = prevCats.find((c) => c.id === fallbackCategoryId);

      const affected: ManagedApartment[] = [];
      const nextApts = fallback
        ? prevApts.map((a) => {
            if (a.category !== id) return a;
            const updated: ManagedApartment = {
              ...a,
              category: fallback.id,
              ar: { ...a.ar, categoryLabel: fallback.ar },
              en: { ...a.en, categoryLabel: fallback.en },
            };
            affected.push(updated);
            return updated;
          })
        : prevApts;

      if (hasCloudApartments && affected.length > 0) {
        const localImageNumbers = affected
          .filter((apt) => hasUnuploadedDataImages(apt))
          .map((apt) => apt.number);
        if (localImageNumbers.length > 0) {
          return {
            ok: false,
            reason: 'local_data_image',
            affectedNumbers: localImageNumbers,
          };
        }
      }

      let aptEntries: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];
      if (hasCloudApartments && affected.length > 0) {
        try {
          aptEntries = affected.map((apt) => ({
            ref: doc(db, 'apartments', sanitizeFirestoreId(apt.id, `apt-${apt.number}`)),
            data: serializeApartmentForCloud(apt),
          }));
        } catch (err) {
          return { ok: false, reason: classifyCloudError(err) };
        }
      }

      setCategories(nextCats);
      if (affected.length > 0) setApartments(nextApts);

      try {
        await pushCategoriesDoc(nextCats);
        if (aptEntries.length > 0) {
          await commitChunkedSets(aptEntries);
        }
        return { ok: true };
      } catch (err) {
        setCategories(prevCats);
        if (affected.length > 0) setApartments(prevApts);
        try {
          handleFirestoreError(err, OperationType.WRITE, 'site_config/categories');
        } catch {
          // Logged with FirestoreErrorInfo
        }
        return { ok: false, reason: classifyCloudError(err) };
      }
    },
    [isAdmin, hasCloudApartments, pushCategoriesDoc]
  );

  const resetCategories = useCallback(async (): Promise<CloudActionResult> => {
    if (!isAdmin) {
      return { ok: false, reason: 'not_admin' };
    }
    const prevCats = categoriesRef.current;
    setCategories(DEFAULT_CATEGORIES);
    try {
      await pushCategoriesDoc(DEFAULT_CATEGORIES);
      return { ok: true };
    } catch (err) {
      setCategories(prevCats);
      return { ok: false, reason: classifyCloudError(err) };
    }
  }, [isAdmin, pushCategoriesDoc]);

  const seedApartmentsToCloud = useCallback(async () => {
    if (!isAdmin) return;
    assertCategoriesCloudSafe(categoriesRef.current);
    const entries = apartmentsRef.current.map((apt) => ({
      ref: doc(db, 'apartments', sanitizeFirestoreId(apt.id, `apt-${apt.number}`)),
      data: serializeApartmentForCloud(apt),
    }));
    await pushCategoriesDoc(categoriesRef.current);
    try {
      await commitChunkedSets(entries);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'apartments');
    }
  }, [isAdmin, pushCategoriesDoc]);

  const value = useMemo<ApartmentsContextValue>(
    () => ({
      apartments: sortedApartments,
      categories,
      adminRows,
      kpiCounts,
      hasCloudApartments,
      hasCloudCategories,
      isApartmentsCloudReady: apartmentsCloudReady && categoriesCloudReady,
      apartmentsSyncError,
      categoriesSyncError,
      retryApartmentsSync,
      getCategoryMeta,
      getLocalizedApartments,
      saveApartment,
      deleteApartment,
      updateApartmentStatus,
      toggleApartmentEnabled,
      bulkAdjustPrices,
      resetApartments,
      saveCategory,
      deleteCategory,
      resetCategories,
      seedApartmentsToCloud,
    }),
    [
      sortedApartments,
      categories,
      adminRows,
      kpiCounts,
      hasCloudApartments,
      hasCloudCategories,
      apartmentsCloudReady,
      categoriesCloudReady,
      apartmentsSyncError,
      categoriesSyncError,
      retryApartmentsSync,
      getCategoryMeta,
      getLocalizedApartments,
      saveApartment,
      deleteApartment,
      updateApartmentStatus,
      toggleApartmentEnabled,
      bulkAdjustPrices,
      resetApartments,
      saveCategory,
      deleteCategory,
      resetCategories,
      seedApartmentsToCloud,
    ]
  );

  return <ApartmentsContext.Provider value={value}>{children}</ApartmentsContext.Provider>;
}

export function useApartments(): ApartmentsContextValue {
  const ctx = useContext(ApartmentsContext);
  if (!ctx) {
    throw new Error('useApartments must be used within an ApartmentsProvider');
  }
  return ctx;
}
