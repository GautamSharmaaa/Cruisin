// Governed by .rules v1.0
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { AdminAnalyticsPointDto, AdminAnalyticsSummaryDto, AdminOverviewDto, AdminStorefrontActivityDto, AdminPromotionExperienceDto, CategoryDto, CmsMediaDto, CmsPageDto, CmsSectionDto, CmsVersionDto, CollectionDto, CouponDto, InvoiceDto, InvoiceListDto, InvoiceSettingsDto, NavigationItemDto, OrderDto, PageSettingsDto, ProductDto, ProfitabilityAnalyticsDto, SiteSettingsDto, TagDto, UserDto } from '@/types/dto.types';

interface ApiEnvelope<TData> {
  success: boolean;
  data: TData;
  message: string;
  error?: string[];
}

interface PaginatedResult<TItem> {
  items: TItem[];
  total: number;
  page: number;
  pages: number;
}

export interface AdminProductFilters {
  q?: string;
  category?: string;
  status?: 'all' | 'visible' | 'hidden' | 'draft' | 'archived';
  stock?: 'all' | 'in-stock' | 'low-stock' | 'out-of-stock';
  featured?: 'all' | 'yes' | 'no';
  bestseller?: 'all' | 'yes' | 'no';
  newArrival?: 'all' | 'yes' | 'no';
  needsFix?: 'all' | 'yes';
  createdFrom?: string;
  updatedFrom?: string;
  pickupAddress?: string;
  sort?: 'updated' | 'newest' | 'oldest' | 'price-asc' | 'price-desc' | 'stock-asc' | 'stock-desc' | 'sales-desc' | 'title-asc';
  page?: number;
  limit?: number;
}

export const useAdminOverview = () => useQuery({ queryKey: ['admin', 'overview'], queryFn: async (): Promise<AdminOverviewDto> => { const response = await api.get<ApiEnvelope<AdminOverviewDto>>('/admin/overview'); return response.data.data; } });
export const useAdminMe = (enabled = true) => useQuery({ queryKey: ['admin', 'me'], queryFn: async (): Promise<UserDto> => { const response = await api.get<ApiEnvelope<UserDto>>('/auth/me'); return response.data.data; }, enabled, retry: false });
export const useAdminAnalytics = (days: number) => useQuery({ queryKey: ['admin', 'analytics', days], queryFn: async (): Promise<AdminAnalyticsPointDto[]> => { const response = await api.get<ApiEnvelope<AdminAnalyticsPointDto[]>>('/admin/analytics', { params: { days } }); return response.data.data; } });
export const useAdminAnalyticsSummary = (params: { preset?: string; startDate?: string; endDate?: string; analyticsTestBatchId?: string; includeTestOrders?: boolean }, retainPrevious = false, refreshInterval = 60_000) => useQuery({ placeholderData: retainPrevious ? previous => previous : undefined, queryKey: ['admin', 'analytics', 'summary', params], queryFn: async (): Promise<AdminAnalyticsSummaryDto> => { const response = await api.get<ApiEnvelope<AdminAnalyticsSummaryDto>>('/admin/analytics/summary', { params }); return response.data.data; }, staleTime: 30_000, refetchInterval: refreshInterval, refetchOnWindowFocus: true });
export function useAdminStorefrontActivity(params: { preset?: string; startDate?: string; endDate?: string }, retainPrevious = false, refreshInterval = 60_000) {
  return useQuery({
    queryKey: ['admin', 'analytics', 'storefront', params],
    placeholderData: retainPrevious ? previous => previous : undefined,
    queryFn: async () => (await api.get<ApiEnvelope<AdminStorefrontActivityDto>>('/admin/analytics/storefront', { params })).data.data,
    staleTime: 30_000,
    refetchInterval: refreshInterval
  });
}
export const useProfitabilityAnalytics = (params: Record<string, string | boolean | undefined>) => useQuery({ queryKey: ['admin', 'analytics', 'profitability', params], queryFn: async (): Promise<ProfitabilityAnalyticsDto> => { const response = await api.get<ApiEnvelope<ProfitabilityAnalyticsDto>>('/admin/analytics/profitability', { params }); return response.data.data; }, staleTime: 30_000, refetchInterval: 60_000, refetchOnWindowFocus: true });
export const useAdminProducts = (filters: AdminProductFilters = {}) => useQuery({ queryKey: ['admin', 'products', filters], queryFn: async (): Promise<PaginatedResult<ProductDto>> => { const response = await api.get<ApiEnvelope<PaginatedResult<ProductDto>>>('/products/admin/catalogue', { params: filters }); return response.data.data; } });
export const useAdminProduct = (id: string) => useQuery({ queryKey: ['admin', 'products', id], queryFn: async (): Promise<ProductDto> => { const response = await api.get<ApiEnvelope<ProductDto>>('/products/admin/' + id); return response.data.data; }, enabled: id.length > 0 });
export const useAdminOrders = (view: 'active' | 'archived' | 'all' | 'unfinished' = 'active') => useQuery({ queryKey: ['admin', 'orders', 'list', view], queryFn: async (): Promise<OrderDto[]> => { const response = await api.get<ApiEnvelope<OrderDto[]>>('/admin/orders', { params: { view } }); return response.data.data; }, refetchInterval: 60_000, refetchOnWindowFocus: true });
export const useAdminOrder = (id: string) => useQuery({ queryKey: ['admin', 'orders', id], queryFn: async (): Promise<OrderDto> => { const response = await api.get<ApiEnvelope<OrderDto>>('/admin/orders/' + id); return response.data.data; }, enabled: id.length > 0 });
export interface AdminInvoiceFilters { page?: number; limit?: number; search?: string; startDate?: string; endDate?: string; orderStartDate?: string; orderEndDate?: string; paymentMethod?: string; paymentStatus?: string; orderStatus?: string; invoiceStatus?: string; state?: string; minAmount?: number; maxAmount?: number; sort?: string; }
export const useAdminInvoices = (filters: AdminInvoiceFilters) => useQuery({ queryKey: ['admin', 'invoices', filters], queryFn: async (): Promise<InvoiceListDto> => { const response = await api.get<ApiEnvelope<InvoiceListDto>>('/admin/invoices', { params: filters }); return response.data.data; }, placeholderData: (previous) => previous });
export const useAdminInvoice = (id: string) => useQuery({ queryKey: ['admin', 'invoices', id], queryFn: async (): Promise<InvoiceDto> => { const response = await api.get<ApiEnvelope<InvoiceDto>>('/admin/invoices/' + id); return response.data.data; }, enabled: id.length > 0 });
export const useInvoiceSettings = () => useQuery({ queryKey: ['admin', 'invoices', 'settings'], queryFn: async (): Promise<InvoiceSettingsDto> => { const response = await api.get<ApiEnvelope<InvoiceSettingsDto>>('/admin/invoices/settings'); return response.data.data; } });
export const useAdminCategories = () => useQuery({ queryKey: ['admin', 'categories'], queryFn: async (): Promise<CategoryDto[]> => { const response = await api.get<ApiEnvelope<CategoryDto[]>>('/admin/categories'); return response.data.data; } });
export const useAdminNavigation = () => useQuery({ queryKey: ['admin', 'navigation'], queryFn: async (): Promise<NavigationItemDto[]> => { const response = await api.get<ApiEnvelope<NavigationItemDto[]>>('/admin/navigation'); return response.data.data; } });
export const useAdminCollections = () => useQuery({ queryKey: ['admin', 'collections'], queryFn: async (): Promise<CollectionDto[]> => { const response = await api.get<ApiEnvelope<CollectionDto[]>>('/admin/collections'); return response.data.data; } });
export const useAdminTags = () => useQuery({ queryKey: ['admin', 'tags'], queryFn: async (): Promise<TagDto[]> => { const response = await api.get<ApiEnvelope<TagDto[]>>('/admin/tags'); return response.data.data; } });
export const useAdminPageSettings = () => useQuery({ queryKey: ['admin', 'page-settings'], queryFn: async (): Promise<PageSettingsDto[]> => { const response = await api.get<ApiEnvelope<PaginatedResult<PageSettingsDto>>>('/admin/page-settings', { params: { limit: 100 } }); return response.data.data.items; } });
export const useAdminSiteSettings = () => useQuery({ queryKey: ['admin', 'site-settings'], queryFn: async (): Promise<SiteSettingsDto> => { const response = await api.get<ApiEnvelope<SiteSettingsDto>>('/admin/site-settings'); return response.data.data; } });
export const useAdminCoupons = () => useQuery({ queryKey: ['admin', 'coupons'], queryFn: async (): Promise<CouponDto[]> => { const response = await api.get<ApiEnvelope<CouponDto[]>>('/admin/coupons'); return response.data.data; } });
export const useAdminPromotionExperience = () => useQuery({ queryKey: ['admin', 'promotion-experience'], queryFn: async (): Promise<AdminPromotionExperienceDto> => { const response = await api.get<ApiEnvelope<AdminPromotionExperienceDto>>('/admin/promotion-experience'); return response.data.data; }, staleTime: 0, refetchOnWindowFocus: true });
export const useAdminUsers = (enabled = true) => useQuery({
  queryKey: ['admin', 'users'],
  queryFn: async (): Promise<UserDto[]> => {
    const first = await api.get<ApiEnvelope<PaginatedResult<UserDto>>>('/admin/users', { params: { limit: 100, page: 1 } });
    const { items, pages } = first.data.data;
    if (pages <= 1) return items;
    const remaining = await Promise.all(Array.from({ length: pages - 1 }, (_, index) => api.get<ApiEnvelope<PaginatedResult<UserDto>>>('/admin/users', { params: { limit: 100, page: index + 2 } })));
    return [...items, ...remaining.flatMap((response) => response.data.data.items)];
  },
  enabled
});
export const useAdminBanners = () => useQuery({ queryKey: ['admin', 'banners'], queryFn: async (): Promise<CmsSectionDto[]> => { const response = await api.get<ApiEnvelope<CmsSectionDto[]>>('/cms/banners'); return response.data.data; } });
export const useCmsPages = () => useQuery({ queryKey: ['admin', 'cms', 'pages'], queryFn: async (): Promise<CmsPageDto[]> => { const response = await api.get<ApiEnvelope<CmsPageDto[]>>('/cms/pages'); return response.data.data; } });
export const useCmsPageSections = (pageId?: string) => useQuery({ queryKey: ['admin', 'cms', 'sections', pageId], queryFn: async (): Promise<CmsSectionDto[]> => { const response = await api.get<ApiEnvelope<CmsSectionDto[]>>('/cms/pages/' + pageId + '/sections'); return response.data.data; }, enabled: Boolean(pageId) });
export const useCmsVersions = (pageId?: string) => useQuery({ queryKey: ['admin', 'cms', 'versions', pageId], queryFn: async (): Promise<CmsVersionDto[]> => { const response = await api.get<ApiEnvelope<CmsVersionDto[]>>('/cms/pages/' + pageId + '/versions'); return response.data.data; }, enabled: Boolean(pageId) });
export const useCmsMedia = () => useQuery({ queryKey: ['admin', 'cms', 'media'], queryFn: async (): Promise<CmsMediaDto[]> => { const response = await api.get<ApiEnvelope<CmsMediaDto[]>>('/cms/media'); return response.data.data; } });
