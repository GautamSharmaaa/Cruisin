import type { StorefrontLinks } from '@cruisin/contracts/storefront-links';
import type { FooterAppearance } from '@cruisin/contracts/footer-appearance';
import type {StorefrontExperience} from '@cruisin/contracts/storefront-experience';
// Governed by .rules v1.0
export interface UserDto {
  id: string;
  _id?: string;
  name: string;
  email: string;
  phone?: string;
  role: 'customer' | 'admin' | 'superadmin' | 'manager' | 'viewer';
  status?: 'active' | 'suspended' | 'pending_verification' | 'deleted';
  isVerified: boolean;
  isActive: boolean;
  createdAt?: string;
  lastLogin?: string;
  addressCount?: number;
  orderCount?: number;
  totalSpend?: number;
  lastOrderAt?: string;
  lastOrderId?: string;
  lastOrderNumber?: string;
  lastOrderStatus?: string;
  lastPaymentStatus?: string;
  lastOrderTotal?: number;
  lastCouponCode?: string;
}

export interface ProductDto {
  id: string;
  _id?: string;
  title: string;
  slug: string;
  description?: string;
  shortDescription?: string;
  richDescription?: string;
  category?: string | CategoryDto;
  categoryIds?: Array<string | CategoryDto>;
  collections?: Array<string | CollectionDto>;
  collectionSlugs?: string[];
  images?: Array<{ url: string; alt: string; width: number; height: number }>;
  hoverImage?: { url: string; alt: string; width: number; height: number } | null;
  videoUrl?: string;
  mobileVideoUrl?: string;
  videoPosterImage?: string;
  imageAltText?: string;
  basePrice: number;
  comparePrice?: number;
  costPrice?: number;
  costBreakdown?: { manufacturing?: number; packaging?: number; marketing?: number; handling?: number; other?: number };
  gstPercent?: number;
  hsnCode?: string;
  tags?: string[];
  productCode?: string;
  pickupAddress?: string;
  lowStockThreshold?: number;
  lifetimeSales?: number;
  variants?: Array<{ _id?: string; id?: string; sku: string; size: string; color: string; colorHex: string; price: number; priceOverride?: number; stock: number; stockRevision?: number; enabled?: boolean; lowStockThreshold?: number; images?: Array<{ url: string; alt: string; width: number; height: number }> }>;
  gender?: 'men' | 'women' | 'unisex';
  status?: 'draft' | 'published' | 'archived';
  visibility?: 'visible' | 'hidden';
  isSale?: boolean;
  isActive: boolean;
  isArchived?: boolean;
  isFeatured: boolean;
  isBestseller?: boolean;
  isNewArrival?: boolean;
  isLatestDrop?: boolean;
  recommendedProducts?: Array<string | ProductDto>;
  completeTheFit?: {
    enabled?: boolean;
    strategy?: 'manual' | 'frequently_bought_together' | 'best_sellers';
    title?: string;
    eyebrow?: string;
    description?: string;
    bundleDiscount?: { enabled?: boolean; twoItemDiscount?: number; threeItemDiscount?: number };
  };
  materialCare?: string;
  fitDetails?: string;
  shippingReturns?: string;
  sizeGuide?: string;
  productHighlights?: string[];
  sortOrder?: number;
  ratings?: { avg: number; count: number };
  seo?: { metaTitle?: string; metaDesc?: string; ogImage?: string };
  weight?: number;
  dimensions?: { length?: number; width?: number; height?: number };
  packagingWeight?: number;
  defaultPackagePreset?: string;
  maximumQuantityPerPackage?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface CategoryDto {
  id: string;
  _id?: string;
  name: string;
  slug: string;
  path?: string;
  parent?: string | null;
  image?: string;
  description?: string;
  heroTitle?: string;
  heroSubtitle?: string;
  heroImage?: string;
  mobileHeroImage?: string;
  bannerImage?: string;
  mobileBannerImage?: string;
  thumbnailImage?: string;
  categoryCardImage?: string;
  categoryVideo?: string;
  mobileCategoryVideo?: string;
  backgroundVideo?: string;
  videoPosterImage?: string;
  imageAltText?: string;
  videoAutoplay?: boolean;
  videoMuted?: boolean;
  videoLoop?: boolean;
  isActive: boolean;
  isVisible?: boolean;
  isPublished?: boolean;
  isFeatured?: boolean;
  showInHeader?: boolean;
  showInMenu?: boolean;
  showInFilters?: boolean;
  showOnHomepage?: boolean;
  showOnCollectionPages?: boolean;
  showInFooter?: boolean;
  sortOrder: number;
  bannerTitle?: string;
  bannerSubtitle?: string;
  defaultSort?: string;
  defaultGridView?: 1 | 2 | 4;
  areFiltersVisible?: boolean;
  isAdvancedFilterEnabled?: boolean;
  isFlashlightEnabled?: boolean;
  seoTitle?: string;
  seoDescription?: string;
  ogImage?: string;
  canonicalSlug?: string;
  breadcrumb?: Array<{ name: string; slug: string }>;
  createdAt?: string;
}

export interface MegaMenuLinkDto {
  id?: string;
  _id?: string;
  columnId: string;
  label: string;
  href: string;
  linkedType: 'category' | 'subcategory' | 'collection' | 'product_listing' | 'static_page' | 'custom_url';
  linkedId?: string | null;
  sortOrder: number;
  isVisible: boolean;
  isHighlighted: boolean;
  showArrow?: boolean;
}

export interface MegaMenuColumnDto {
  id?: string;
  _id?: string;
  navItemId: string;
  title: string;
  sortOrder: number;
  isVisible: boolean;
  links: MegaMenuLinkDto[];
}

export interface NavigationItemDto {
  id?: string;
  _id?: string;
  label: string;
  slug: string;
  href: string;
  type: 'simple_link' | 'mega_menu' | 'collection_link' | 'category_link' | 'custom_url';
  menuLayoutType?: 'text-columns' | 'collection-grid' | 'custom-link';
  sortOrder: number;
  isVisible: boolean;
  isMegaMenuEnabled: boolean;
  isDefaultActive?: boolean;
  columns: MegaMenuColumnDto[];
  collectionCards?: MegaMenuCollectionCardDto[];
  promo?: MegaMenuPromoDto | null;
}

export interface CollectionDto {
  id?: string;
  _id?: string;
  title: string;
  slug: string;
  description?: string;
  heroTitle?: string;
  heroSubtitle?: string;
  heroImage?: string;
  mobileHeroImage?: string;
  cardImage?: string;
  thumbnailImage?: string;
  bannerImage?: string;
  mobileBannerImage?: string;
  mobileImage?: string;
  collectionVideo?: string;
  mobileCollectionVideo?: string;
  backgroundVideo?: string;
  videoPosterImage?: string;
  imageAltText?: string;
  isBannerVisible?: boolean;
  productIds?: Array<string | ProductDto>;
  categoryIds?: Array<string | CategoryDto>;
  tags?: string[];
  productSortOrder?: Record<string, unknown>;
  sortOrder: number;
  isVisible: boolean;
  isPublished?: boolean;
  isFeatured: boolean;
  showInMenu?: boolean;
  menuCardImage?: string;
  mobileMenuCardImage?: string;
  menuCardTitleOverride?: string;
  menuCardOrder?: number;
  defaultSort?: 'newest' | 'price-asc' | 'price-desc' | 'best-selling' | 'top-rated';
  defaultGridView?: 1 | 2 | 4;
  areFiltersVisible?: boolean;
  isAdvancedFilterEnabled?: boolean;
  isFlashlightEnabled?: boolean;
  seoTitle?: string;
  seoDescription?: string;
  ogImage?: string;
}

export interface MegaMenuCollectionCardDto {
  id?: string;
  _id?: string;
  navItemId: string;
  collectionId?: string | CollectionDto | null;
  titleOverride?: string;
  slugOverride?: string;
  imageOverride?: string;
  mobileImageOverride?: string;
  sortOrder: number;
  isVisible: boolean;
}

export interface MegaMenuPromoDto {
  id?: string;
  _id?: string;
  navItemId: string;
  eyebrow?: string;
  title?: string;
  subtitle?: string;
  image?: string;
  mobileImage?: string;
  buttonLabel?: string;
  buttonHref?: string;
  overlayOpacity?: number;
  showOnDesktop?: boolean;
  showOnMobile?: boolean;
  isVisible: boolean;
}

export interface TagDto {
  id?: string;
  _id?: string;
  name: string;
  slug: string;
  isVisible: boolean;
  sortOrder: number;
}

export interface PageSettingsDto {
  id?: string;
  _id?: string;
  pageType: string;
  pageSlug: string;
  title: string;
  subtitle?: string;
  heroImage?: string;
  mobileHeroImage?: string;
  heroVideo?: string;
  mobileHeroVideo?: string;
  bannerImage?: string;
  mobileBannerImage?: string;
  bannerVideo?: string;
  mobileBannerVideo?: string;
  videoPosterImage?: string;
  ctaText?: string;
  ctaLink?: string;
  isBannerVisible?: boolean;
  defaultSort?: 'newest' | 'price-asc' | 'price-desc' | 'best-selling' | 'top-rated';
  defaultGridView?: 1 | 2 | 4;
  areFiltersVisible?: boolean;
  isAdvancedFilterEnabled?: boolean;
  isFlashlightEnabled?: boolean;
  seoTitle?: string;
  seoDescription?: string;
  ogImage?: string;
  isPublished?: boolean;
  sectionVisibility?: Record<string, unknown>;
}

export interface SiteSettingsDto {
  storefrontExperience?:StorefrontExperience;
  footerAppearance?: FooterAppearance;
  storefrontLinks?: StorefrontLinks;
  cruisinRingFinish?: 'chrome' | 'color';
  cruisinRingColorLight?: string;
  cruisinRingColorDark?: string;
  id?: string;
  _id?: string;
  defaultGridView: 1 | 2 | 4;
  isFlashlightEnabled: boolean;
  isCollectionCarouselEnabled: boolean;
  isAdvancedFilterEnabled: boolean;
  isListingHeroMediaEnabled?: boolean;
  isStorefrontNavigationVisible: boolean;
  standardShippingRate: number;
  expressShippingRate: number;
  freeStandardShippingThreshold: number;
  standardShippingCompareAt: number;
  codCheckoutEnabled?: boolean;
  codFee?: number;
  globalFilterSettings?: Record<string, unknown>;
}

export interface CouponDto {
  id: string;
  _id?: string;
  code: string;
  type: 'percentage' | 'fixed' | 'freeShipping';
  value: number;
  minOrderValue?: number;
  maxDiscount?: number;
  usageLimit?: number;
  usedCount?: number;
  userUsageLimit?: number;
  applicableProducts?: Array<string | ProductDto>;
  applicableCategories?: Array<string | CategoryDto>;
  validFrom?: string;
  validUntil?: string;
  isActive: boolean;
}

export type PromotionPopupFrequency = 'once_per_session' | 'once_per_24_hours' | 'always';
export type PromotionExperienceStatus = 'live' | 'scheduled' | 'disabled' | 'expired' | 'linked_offer_inactive';

export interface PromotionExperienceConfigDto {
  enabled: boolean;
  promotionId?: string | null;
  campaignName: string;
  campaignKey: string;
  popupEnabled: boolean;
  bagMarqueeEnabled: boolean;
  checkoutStripEnabled: boolean;
  popupEyebrow: string;
  popupHeadline: string;
  popupDescription: string;
  popupPrimaryCta: string;
  popupSecondaryCta: string;
  marqueeAvailableText: string;
  marqueeAppliedText: string;
  checkoutAvailableText: string;
  checkoutAppliedText: string;
  popupDelayMs: number;
  popupFrequency: PromotionPopupFrequency;
  startsAt?: string | null;
  endsAt?: string | null;
}

export interface LinkedPromotionDto {
  id: string;
  code: string;
  type: CouponDto['type'];
  value: number;
  displayValue: string;
  discountLabel: string;
  isActive: boolean;
  validFrom: string;
  validUntil: string;
  usageLimit?: number | null;
  usedCount: number;
  userUsageLimit?: number | null;
  minOrderValue: number;
  maxDiscount?: number | null;
  applicableProductCount: number;
  applicableCategoryCount: number;
}

export interface AdminPromotionExperienceDto {
  config: PromotionExperienceConfigDto;
  linkedPromotion: LinkedPromotionDto | null;
  status: PromotionExperienceStatus;
  reason?: string;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export interface OrderDto {
  id: string;
  _id?: string;
  orderNumber?: string;
  user?: string;
  sessionId?: string;
  items?: Array<{ title: string; sku: string; size?: string; color?: string; quantity: number; price: number; unitCostBreakdown?: { manufacturing?: number; packaging?: number; marketing?: number; handling?: number; other?: number }; unitCostTotal?: number; image?: string; imageSource?: 'catalogue' }>;
  shippingAddress?: { fullName?: string; phone?: string; line1?: string; line2?: string; city?: string; state?: string; postalCode?: string; country?: string };
  billingAddress?: { fullName?: string; phone?: string; line1?: string; line2?: string; city?: string; state?: string; postalCode?: string; country?: string };
  paymentMethod?: 'razorpay' | 'stripe' | 'cod' | 'fastrr';
  paymentMode?: 'online' | 'cod' | 'partial';
  shippingMethod?: 'standard' | 'express';
  paymentProvider?: 'razorpay' | 'stripe' | 'cod' | 'manual' | 'fastrr';
  fastrrReview?: boolean;
  fastrrHostedDelivery?: boolean;
  paymentStatus: string;
  orderStatus: string;
  fulfillmentStatus?: string;
  logisticsQuoteId?: string;
  subtotal?: number;
  tax?: number;
  shipping?: number;
  discount?: number;
  couponDiscount?: number;
  bundleDiscount?: number;
  bundleDiscountLabel?: string;
  couponCode?: string;
  total: number;
  codFee?: number;
  amountPaid?: number;
  amountDue?: number;
  refundAmount?: number;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  refunds?: Array<{ providerRefundId?: string; amount: number; status: string; reason?: string; createdAt?: string }>;
  cancellation?: {
    requestedBy: 'customer' | 'admin';
    reasonCode: 'changed_mind' | 'wrong_item' | 'delivery_too_slow' | 'found_better_option' | 'other' | 'admin_cancelled';
    reason: string;
    details?: string;
    requestedAt: string;
    cancelledAt: string;
    refundStatus: 'not_required' | 'required' | 'pending' | 'partially_refunded' | 'refunded' | 'failed';
    refundAmount?: number;
  };
  createdAt?: string;
  trackingNumber?: string;
  timeline?: Array<{ status: string; timestamp: string; note?: string }>;
  isTestOrder?: boolean;
  isAnalyticsTestData?: boolean;
  archivedAt?: string;
  archivedBy?: string;
  archiveReason?: string;
}

export interface InvoiceAddressDto {
  fullName?: string;
  phone?: string;
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
}

export interface InvoiceItemDto {
  productId: string;
  productName: string;
  variant?: string;
  sku: string;
  productCode?: string;
  hsn?: string;
  quantity: number;
  unitPrice: number;
  mrp: number;
  discount: number;
  taxableValue: number;
  gstRate: number;
  cgstRate: number;
  cgstAmount: number;
  sgstRate: number;
  sgstAmount: number;
  igstRate: number;
  igstAmount: number;
  totalTax: number;
  lineTotal: number;
}

export interface InvoiceDto {
  _id: string;
  id?: string;
  invoiceNumber: string;
  orderId: string;
  orderNumber: string;
  invoiceDate: string;
  orderDate: string;
  financialYear: string;
  seller?: { legalName: string; tradeName: string; registeredAddress?: string; gstin?: string; state?: string; stateCode?: string; phone?: string; email?: string; footer?: string; authorizedSignatory?: string };
  customer: { name: string; email?: string; phone?: string; gstin?: string; state?: string };
  billingAddress?: InvoiceAddressDto;
  shippingAddress?: InvoiceAddressDto;
  placeOfSupply?: { state?: string; stateCode?: string };
  items?: InvoiceItemDto[];
  subtotal: number;
  productDiscount: number;
  couponDiscount: number;
  promotionDiscount: number;
  shippingCharge: number;
  codFee?: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalTax: number;
  grandTotal: number;
  paymentMethod: string;
  paymentStatus: string;
  orderStatus: string;
  currentPaymentStatus: string;
  currentOrderStatus: string;
  invoiceStatus: 'generated' | 'void';
  downloadStatus?: 'downloaded' | 'not_downloaded';
  downloadCount?: number;
  lastDownloadedAt?: string;
  lastDownloadedBy?: string;
  lastDownloadKind?: 'single' | 'bulk';
}

export interface InvoiceSettingsDto {
  legalName: string;
  tradeName: string;
  invoicePrefix: string;
  registeredAddress: string;
  gstin: string;
  state: string;
  stateCode: string;
  phone: string;
  email: string;
  footer: string;
  authorizedSignatory: string;
  signatureAssetUrl: string;
  bulkPdfLimit: number;
}

export interface InvoiceListDto {
  items: InvoiceDto[];
  total: number;
  page: number;
  limit: number;
  pages: number;
  summary: { totalInvoices: number; invoicesThisMonth: number; totalInvoicedValue: number; gstCollected: number };
}

export interface CmsSectionDto {
  id: string;
  _id?: string;
  pageId?: string;
  pageTarget?: string;
  type?: CmsSectionType;
  title: string;
  subtitle?: string;
  description?: string;
  cta?: { text: string; link: string };
  image?: string;
  mobileImage?: string;
  position: string;
  content?: Record<string, unknown>;
  styles?: Record<string, unknown>;
  products?: ProductDto[] | string[];
  categories?: CategoryDto[] | string[];
  isActive: boolean;
  active?: boolean;
  hideOnDesktop?: boolean;
  hideOnMobile?: boolean;
  status?: CmsStatus;
  sortOrder: number;
  startDate?: string;
  endDate?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type CmsSectionType = 'announcement_bar' | 'hero_campaign' | 'video_landing' | 'mobile_media_landing' | 'orbit_cards' | 'image_carousel' | 'product_carousel' | 'hot_drop' | 'trending_now' | 'discount_banner' | 'category_editorial_grid' | 'lookbook_story' | 'brand_story' | 'fullscreen_collection_landing' | 'popup_campaign' | 'newsletter' | 'social_proof' | 'marquee_strip' | 'shop_the_look' | 'featured_collection' | 'limited_drop_timer' | 'recently_viewed' | 'best_sellers';
export type CmsStatus = 'draft' | 'published' | 'archived';

export interface CmsPageDto {
  id?: string;
  _id?: string;
  slug: string;
  title: string;
  status: CmsStatus;
  seoTitle?: string;
  seoDescription?: string;
  publishedVersionId?: string;
  previewToken?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CmsVersionDto {
  id?: string;
  _id?: string;
  pageId: string;
  sectionsSnapshot: CmsSectionDto[];
  status: 'draft' | 'published' | 'restored';
  label?: string;
  createdAt?: string;
}

export interface CmsMediaDto {
  id?: string;
  _id?: string;
  url: string;
  type: 'image' | 'video';
  alt?: string;
  desktopUrl?: string;
  mobileUrl?: string;
  posterUrl?: string;
  cropFocus?: 'center' | 'top' | 'bottom' | 'left' | 'right';
  lazy?: boolean;
}

export interface AdminOverviewDto {
  revenue: number;
  orders: number;
  users: number;
  products: number;
  conversionRate: number;
}

export interface AdminAnalyticsPointDto {
  day: string;
  revenue: number;
  totalRevenue: number;
  orders: number;
  pendingCod: number;
  codOrders: number;
  prepaidOrders: number;
}

export interface AdminSalesTrendPointDto {
  period: string;
  pendingCod: number;
  paidValue: number;
  totalRevenue: number;
  unitsSold: number;
}

export interface AdminSalesTrendDto {
  granularity: 'hour' | 'day' | 'month';
  points: AdminSalesTrendPointDto[];
}

export interface AdminAnalyticsSummaryDto {
  range: {
    startDate: string;
    endDate: string;
    timezone: 'Asia/Kolkata';
    preset: string;
    analyticsTestBatchId?: string;
    includeTestOrders?: boolean;
  };
  generatedAt: string;
  salesTrend: AdminSalesTrendDto;
  summary: {
    totalOrders: number;
    paidOrders: number;
    todayOrders: number;
    codOrders: number;
    prepaidOrders: number;
    pendingOrders: number;
    processingOrders: number;
    shippedOrders: number;
    deliveredOrders: number;
    returnedOrders: number;
    rtoOrders: number;
    cancelledOrders: number;
    failedPaymentOrders: number;
    refundedOrders: number;
    codCollectedOrders: number;
    codPendingOrders: number;
    codCollectedRevenue: number;
    codPendingAmount: number;
    grossRevenue: number;
    netRevenue: number;
    discounts: number;
    tax: number;
    shipping: number;
    averageOrderValue: number;
    customers: number;
    newCustomers: number;
    returningCustomers: number;
    unitsSold: number;
    refunds: number;
  };
  comparison: {
    range: AdminAnalyticsSummaryDto['range'];
    summary: AdminAnalyticsSummaryDto['summary'];
    revenueByDay: Array<{ day: string; grossRevenue: number; netRevenue: number; totalRevenue: number; discounts: number; refunds: number; orders: number; paidOrders: number; pendingCod: number; codOrders: number; prepaidOrders: number }>;
    outstanding: { cod: number; partial: number; total: number };
  };
  revenueByDay: Array<{ day: string; grossRevenue: number; netRevenue: number; totalRevenue: number; discounts: number; refunds: number; orders: number; paidOrders: number; pendingCod: number; codOrders: number; prepaidOrders: number }>;
  topProducts: Array<{ productId: string; title: string; slug: string; image?: string; sku: string; quantity: number; revenue: number; orders: number }>;
  topCategories: Array<{ categoryId: string; name: string; quantity: number; revenue: number; orders: number }>;
  topCollections: Array<{ collectionId: string; title: string; quantity: number; revenue: number; orders: number }>;
  coupons: Array<{ code: string; orders: number; discount: number; revenue: number }>;
  ordersByStatus: Record<string, number>;
  paymentStatus: Record<string, number>;
  paymentModes: Record<string, number>;
  outstanding: { cod: number; partial: number; total: number };
  inventory: {
    lowStock: number;
    outOfStock: number;
    estimatedValue: number;
    products: Array<{ productId: string; title: string; slug: string; productCode: string; stock: number; threshold: number; status: 'low_stock' | 'out_of_stock' }>;
  };
  recentOrders: Array<{ orderId: string; orderNumber: string; customer: string; date: string; total: number; paymentMode: string; paymentStatus: string; orderStatus: string }>;
}

export interface ProfitabilityRowDto {
  orderId: string; orderNumber: string; date: string; productId: string; sku: string; product: string; size: string; color: string; quantity: number;
  sellingValue: number; paymentMode: string; paymentStatus: string; orderStatus: string; codState: 'not_cod' | 'pending' | 'collected';
  collectedRevenue: number; codFee: number; returnFee: number; exchangeFee: number; refund: number;
  manufacturingCost: number; packagingCost: number; marketingCost: number; handlingCost: number; otherCost: number; productCost: number;
  forwardFreight: number; reverseFreight: number; freightSource: 'billed' | 'estimated' | 'missing'; totalIncome: number; totalCost: number; netProfit: number; margin: number;
  missingCosts: boolean; hasReturn: boolean; hasExchange: boolean;
}

export interface ProfitabilityAnalyticsDto {
  range: { startDate: string; endDate: string; preset: string; timezone: 'Asia/Kolkata' };
  generatedAt: string; filenameLabel: string;
  summary: { orders: number; lines: number; collectedRevenue: number; pendingCod: number; codFees: number; returnFees: number; exchangeFees: number; productCosts: number; logisticsCosts: number; refunds: number; netProfit: number; missingCostLines: number };
  rows: ProfitabilityRowDto[];
}

export interface AdminStorefrontActivityDto {
  startDate: string;
  endDate: string;
  granularity: 'hour' | 'day' | 'month';
  visits: number;
  customersSignedIn: number;
  bagVisitors: number;
  mobileVisits: number;
  desktopVisits: number;
  series: Array<{ bucket: string; mobileVisits: number; desktopVisits: number; bagVisitors: number }>;
}
