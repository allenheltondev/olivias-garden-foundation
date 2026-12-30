export interface StoreProduct {
  id: string;
  slug: string;
  name: string;
  short_description: string | null;
  description: string | null;
  status: 'draft' | 'active' | 'archived';
  kind: 'donation' | 'merchandise' | 'ticket' | 'sponsorship' | 'other';
  fulfillment_type: 'none' | 'digital' | 'shipping' | 'pickup';
  is_public: boolean;
  is_featured: boolean;
  currency: string;
  unit_amount_cents: number;
  statement_descriptor: string | null;
  nonprofit_program: string | null;
  impact_summary: string | null;
  image_url: string | null;
  legacy_image_url: string | null;
  image_urls: string[];
  images: StoreProductImage[];
  metadata: Record<string, unknown>;
  variations: ProductVariation[];
  stripe_product_id: string;
  stripe_price_id: string;
  created_at: string;
  updated_at: string;
}

export interface ProductVariation {
  name: string;
  values: string[];
}

export interface StoreProductImage {
  id: string;
  product_id: string | null;
  status: 'uploaded' | 'processing' | 'ready' | 'failed';
  url: string | null;
  thumbnail_url: string | null;
  width: number | null;
  height: number | null;
  byte_size: number | null;
  sort_order: number;
  alt_text: string | null;
  variation_match: Record<string, string>;
  processing_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface OkraSubmission {
  id: string;
  contributor_name: string | null;
  contributor_email: string | null;
  story_text: string | null;
  raw_location_text: string | null;
  privacy_mode: string;
  display_lat: number | null;
  display_lng: number | null;
  status: string;
  created_at: string;
  photos: string[];
  photo_details?: {
    id: string;
    url: string;
    review_status: string;
    edit_action: 'add' | 'remove' | null;
  }[];
  review_kind?: 'submission' | 'edit';
  edit_id?: string | null;
  current_contributor_name?: string | null;
  current_story_text?: string | null;
  current_raw_location_text?: string | null;
  current_privacy_mode?: string | null;
  current_display_lat?: number | null;
  current_display_lng?: number | null;
}

export interface SeedRequestAddress {
  line1?: string;
  line2?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
}

export interface SeedRequestQueueItem {
  id: string;
  name: string | null;
  email: string | null;
  fulfillmentMethod: 'mail' | 'in_person' | null;
  mailingAddress?: SeedRequestAddress;
  mailingAddressSource?: 'submitted' | 'matched';
  batchTier?: string;
  duplicateOf?: string;
  shippingAddress: SeedRequestAddress | null;
  /**
   * Where an in-person exchange happened, set by an admin so it can get an
   * obscured map pin. Private: only its city and region are ever published.
   */
  pinAddress?: SeedRequestAddress | null;
  visitDetails: {
    approximateDate?: string;
    notes?: string;
  } | null;
  message: string | null;
  createdAt: string | null;
  requestStatus: SeedRequestStatus;
  handledAt?: string | null;
  cancelledAt?: string | null;
  reviewNotes?: string | null;
  /** The requester opted in to their first name appearing on their map pin. */
  showOnMap?: boolean;
  /**
   * What public pin this request may have, decided by the API from what the
   * requester was told: 'named', 'anonymous', or 'none'.
   */
  pinVisibility?: SeedRequestPinVisibility;
  /**
   * Public "seeds sent" pin: an object when one is on the map, null when
   * there is none, undefined when the server couldn't check.
   */
  mapPin?: SeedRequestMapPin | null;
  /** How the requester said they heard about the project. */
  heardAboutUs?: string | null;
  /** Whether the mailing address was found; null until checked and for in-person requests. */
  addressCheck?: SeedRequestAddressCheck | null;
  /** Result of a later address audit (such as NCOA), which overrides the check above. */
  addressQuality?: { status: 'verified' | 'suspect' | 'bad'; source: string; date: string } | null;
  /** The bulk mail batch it is set aside for, or was mailed in. */
  bulkMailBatchId?: string | null;
  /** Where the request came from; null for requests made before this was recorded. */
  source?: SeedRequestSource | null;
  /** When it joined the optional waitlist (#455), if it did. */
  waitlistedAt?: string | null;
  releasedFromWaitlistAt?: string | null;
  /** 1-based place in line; only on the waitlist endpoint. */
  waitlistPosition?: number;
  /** Mailing cost estimate kept when it was marked done, and the actual cost if recorded. */
  estimatedCostCents?: number | null;
  actualCostCents?: number | null;
}

export interface SeedRequestAddressCheck {
  status: 'verified' | 'uncertain' | 'mismatch' | 'street_not_found' | 'not_found';
  issues: Array<
    | 'house_number'
    | 'street_name'
    | 'postal_code'
    | 'region'
    | 'city'
    | 'not_address_level'
    | 'street_partial'
    | 'interpolated'
    | 'low_score'
    | 'unconfirmed'
    | 'unit_missing'
    | 'unit_unconfirmed'
    | 'vacant'
    | 'no_stat'
    | 'undeliverable'
  >;
  provider?: 'usps';
  placeType?: string | null;
  matchedAddress?: string | null;
  matchedPostalCode?: string | null;
  matchScore?: number;
  checkedAt: string;
}

export interface SeedRequestSource {
  ipHash?: string;
  ipNetwork?: string;
  ipCountry?: string;
  userAgent?: string;
  referrer?: string;
  landingPage?: string;
  submittedFrom?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  firstSeenAt?: string;
}

export type SeedRequestStatus = 'open' | 'handled' | 'cancelled' | 'waitlisted';

export type SeedRequestPinVisibility = 'named' | 'anonymous' | 'none';

export interface SeedRequestMapPin {
  locality: string | null;
  country: string | null;
}

export interface AdminStats {
  userCount: number | null;
  seedMailTiers?: Record<string, number> | null;
  openSeedRequestCount: number | null;
  pendingOkraCount: number | null;
}

export interface UpsertStoreProductRequest {
  slug: string;
  name: string;
  short_description: string | null;
  description: string | null;
  status: StoreProduct['status'];
  kind: StoreProduct['kind'];
  fulfillment_type: StoreProduct['fulfillment_type'];
  is_public: boolean;
  is_featured: boolean;
  currency: string;
  unit_amount_cents: number;
  image_url: string | null;
  images?: Array<{
    id: string;
    sort_order?: number;
    alt_text?: string | null;
    variation_match?: Record<string, string>;
  }>;
  metadata: Record<string, unknown>;
  variations?: ProductVariation[];
}

export interface StoreProductImageUploadIntent {
  imageId: string;
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  s3Key: string;
  expiresInSeconds: number;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

export function getAdminApiBaseUrl(): string {
  const baseUrl = import.meta.env.VITE_ADMIN_API_URL;
  if (!baseUrl) {
    throw new Error('Missing VITE_ADMIN_API_URL for admin app.');
  }
  // Production deploys set this to `https://api.<domain>/admin` (the
  // shared-API base-path mapping). Every call site appends `/admin/...`,
  // so strip a trailing `/admin` here to avoid `/admin/admin/...` URLs.
  // In dev (raw invoke URL ends in `/api`) the strip is a no-op.
  return trimTrailingSlash(baseUrl).replace(/\/admin$/, '');
}

function getOkraAdminApiBaseUrl(): string {
  const baseUrl = import.meta.env.VITE_OKRA_ADMIN_API_URL;
  if (!baseUrl) {
    throw new Error('Missing VITE_OKRA_ADMIN_API_URL for admin app.');
  }
  return trimTrailingSlash(baseUrl);
}

function getGrnApiBaseUrl(): string {
  const baseUrl = import.meta.env.VITE_GRN_API_URL;
  if (!baseUrl) {
    throw new Error('Missing VITE_GRN_API_URL for admin app.');
  }
  return trimTrailingSlash(baseUrl);
}

function getStoreApiBaseUrl(): string {
  const baseUrl = import.meta.env.VITE_STORE_API_URL;
  if (!baseUrl) {
    throw new Error('Missing VITE_STORE_API_URL for admin app.');
  }
  return trimTrailingSlash(baseUrl);
}

export interface StoreOrderItem {
  id: string;
  productId: string | null;
  productSlug: string;
  productName: string;
  productKind: StoreProduct['kind'];
  quantity: number;
  unitAmountCents: number;
  totalCents: number;
  selectedVariations: Record<string, string> | null;
}

export interface StoreOrder {
  id: string;
  userId: string | null;
  email: string;
  customerName: string | null;
  status: 'pending' | 'paid' | 'failed' | 'cancelled' | 'refunded';
  fulfillmentStatus: 'unfulfilled' | 'fulfilled' | 'shipped' | 'delivered';
  subtotalCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
  currency: string;
  shippingAddress: {
    name?: string | null;
    line1?: string | null;
    line2?: string | null;
    city?: string | null;
    state?: string | null;
    postal_code?: string | null;
    country?: string | null;
  } | null;
  items: StoreOrderItem[];
  createdAt: string;
  paidAt: string | null;
}

/** A response the admin API refused, with its HTTP status (0 never happens: network errors throw TypeError). */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function requestJson<T>(url: string, accessToken: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let message = response.statusText;
    try {
      const payload = await response.json();
      message = payload.message || payload.error?.message || payload.error || message;
    } catch {
      // noop
    }
    throw new ApiError(message, response.status);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}

export async function listStoreProducts(accessToken: string): Promise<StoreProduct[]> {
  const response = await requestJson<{ items: StoreProduct[] }>(
    `${getAdminApiBaseUrl()}/admin/store/products`,
    accessToken
  );
  return response.items;
}

export async function createStoreProduct(
  accessToken: string,
  payload: UpsertStoreProductRequest
): Promise<StoreProduct> {
  return requestJson<StoreProduct>(`${getAdminApiBaseUrl()}/admin/store/products`, accessToken, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateStoreProduct(
  accessToken: string,
  productId: string,
  payload: UpsertStoreProductRequest
): Promise<StoreProduct> {
  return requestJson<StoreProduct>(
    `${getAdminApiBaseUrl()}/admin/store/products/${productId}`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );
}

export async function archiveStoreProduct(accessToken: string, productId: string): Promise<StoreProduct> {
  return requestJson<StoreProduct>(
    `${getAdminApiBaseUrl()}/admin/store/products/${productId}`,
    accessToken,
    { method: 'DELETE' }
  );
}

export async function createStoreProductImageUploadIntent(
  accessToken: string,
  contentType: string,
  contentLength: number
): Promise<StoreProductImageUploadIntent> {
  return requestJson<StoreProductImageUploadIntent>(
    `${getAdminApiBaseUrl()}/admin/store/product-images`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({ contentType, contentLength }),
    }
  );
}

export async function uploadStoreProductImage(
  accessToken: string,
  file: File
): Promise<{ imageId: string; status: 'processing' }> {
  const intent = await createStoreProductImageUploadIntent(accessToken, file.type, file.size);
  const upload = await fetch(intent.uploadUrl, {
    method: intent.method,
    headers: intent.headers,
    body: file,
  });

  if (!upload.ok) {
    throw new Error('Unable to upload product image.');
  }

  return requestJson<{ imageId: string; status: 'processing' }>(
    `${getAdminApiBaseUrl()}/admin/store/product-images/${intent.imageId}/complete`,
    accessToken,
    { method: 'POST', body: JSON.stringify({}) }
  );
}

export interface OkraReviewQueueResponse {
  data: OkraSubmission[];
  total: number;
}

export async function listOkraReviewQueue(accessToken: string): Promise<OkraReviewQueueResponse> {
  const response = await requestJson<{ data: OkraSubmission[]; total?: number }>(
    `${getOkraAdminApiBaseUrl()}/submissions?status=pending`,
    accessToken
  );
  return {
    data: response.data,
    total: response.total ?? response.data.length,
  };
}

export type OkraDenialReason = 'spam' | 'invalid_location' | 'inappropriate' | 'other';

export async function reviewOkraSubmission(
  accessToken: string,
  submissionId: string,
  payload:
    | { status: 'approved'; review_notes?: string; target_edit_id?: string }
    | { status: 'denied'; reason: OkraDenialReason; review_notes?: string; target_edit_id?: string }
): Promise<void> {
  await requestJson(
    `${getOkraAdminApiBaseUrl()}/submissions/${submissionId}/statuses`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export interface SeedReadiness {
  tiers: Record<string, number>;
  defaultBatchSize: number;
  duplicates: { id: string; keeperId: string }[];
}

export interface SeedRequestQueueResponse {
  readiness?: SeedReadiness;
  data: SeedRequestQueueItem[];
  total: number;
  page: number;
  limit: number;
}

export async function listSeedRequestQueue(
  accessToken: string,
  options: { status?: SeedRequestStatus; page?: number; limit?: number } = {}
): Promise<SeedRequestQueueResponse> {
  const status = options.status ?? 'open';
  const page = options.page ?? 1;
  const limit = options.limit ?? 20;
  const url = `${getOkraAdminApiBaseUrl()}/requests?status=${status}&page=${page}&limit=${limit}`;
  const response = await requestJson<{
    data: SeedRequestQueueItem[];
    readiness?: SeedReadiness;
    total?: number;
    page?: number;
    limit?: number;
  }>(url, accessToken);
  return {
    data: response.data,
    readiness: response.readiness,
    total: response.total ?? response.data.length,
    page: response.page ?? page,
    limit: response.limit ?? limit,
  };
}

export interface MarkSeedRequestHandledResponse {
  id: string;
  requestStatus: 'handled';
  handledAt: string | null;
  reviewNotes: string | null;
  /** Public "seeds sent" map pin, or null when none was created. */
  mapPin?: SeedRequestMapPin | null;
}

export async function markSeedRequestHandled(
  accessToken: string,
  requestId: string,
  payload: {
    status: 'handled';
    review_notes?: string;
    /** Location for the public "seeds sent" map pin. */
    map_location?: { lat: number; lng: number; precision?: 'city' | 'nearby' };
    /** What mailing it actually cost, in cents, when known (#455). */
    actual_cost_cents?: number;
  }
): Promise<MarkSeedRequestHandledResponse> {
  return requestJson<MarkSeedRequestHandledResponse>(
    `${getOkraAdminApiBaseUrl()}/requests/${requestId}/statuses`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

/** Close an open request without sending seeds (spam, duplicate, can't ship). */
export async function cancelSeedRequest(
  accessToken: string,
  requestId: string,
  reason?: string
): Promise<void> {
  await requestJson(`${getOkraAdminApiBaseUrl()}/requests/${requestId}/statuses`, accessToken, {
    method: 'POST',
    body: JSON.stringify({ status: 'cancelled', ...(reason ? { review_notes: reason } : {}) }),
  });
}

export interface ReopenSeedRequestResponse {
  id: string;
  /** `waitlisted` when it was cancelled from the waitlist: it goes back to its place. */
  requestStatus: 'open' | 'waitlisted';
  previousStatus: 'handled' | 'cancelled';
  /** null when the server couldn't remove the pin. */
  mapPinRemoved: boolean | null;
}

/**
 * Move a done or cancelled request back to open. Undoing "done" also
 * un-counts the packet and removes its map pin.
 */
export async function reopenSeedRequest(
  accessToken: string,
  requestId: string
): Promise<ReopenSeedRequestResponse> {
  return requestJson<ReopenSeedRequestResponse>(
    `${getOkraAdminApiBaseUrl()}/requests/${requestId}/statuses`,
    accessToken,
    { method: 'POST', body: JSON.stringify({ status: 'open' }) }
  );
}

/** Put a done mailed request on the public map (e.g. a request from before pins). */
export async function addSeedRequestMapPin(
  accessToken: string,
  requestId: string,
  mapLocation: { lat: number; lng: number; precision?: 'city' | 'nearby' }
): Promise<{ id: string; mapPin: SeedRequestMapPin | null }> {
  return requestJson(`${getOkraAdminApiBaseUrl()}/requests/${requestId}/map-pin`, accessToken, {
    method: 'POST',
    body: JSON.stringify({ map_location: mapLocation }),
  });
}

export interface SetSeedRequestPinAddressResponse {
  id: string;
  pinAddress: SeedRequestAddress | null;
  /**
   * Whether a visible pin was hidden (false when there was none). null means
   * the pin store failed: the address is saved and the outdated pin is hidden
   * the next time the list loads.
   */
  mapPinRemoved: boolean | null;
}

/**
 * Set (or, with null, clear) the address an in-person exchange's map pin is
 * placed from. Changing or clearing it hides any existing pin.
 */
export async function setSeedRequestPinAddress(
  accessToken: string,
  requestId: string,
  address: SeedRequestAddress | null
): Promise<SetSeedRequestPinAddressResponse> {
  return requestJson(`${getOkraAdminApiBaseUrl()}/requests/${requestId}/pin-address`, accessToken, {
    method: 'PUT',
    body: JSON.stringify({ address }),
  });
}

/** Take a request's pin off the public map, leaving the request as-is. */
export async function removeSeedRequestMapPin(accessToken: string, requestId: string): Promise<void> {
  await requestJson(`${getOkraAdminApiBaseUrl()}/requests/${requestId}/map-pin`, accessToken, {
    method: 'DELETE',
  });
}

export async function getAdminStats(accessToken: string): Promise<AdminStats> {
  return requestJson<AdminStats>(
    `${getOkraAdminApiBaseUrl()}/stats`,
    accessToken
  );
}

/** Acrylic donor bee signs still to be laser cut. Only the count is read here. */
export async function countPendingDonorBees(accessToken: string): Promise<number> {
  const { total } = await requestJson<{ total: number }>(
    `${getOkraAdminApiBaseUrl()}/donor-bees?status=pending&limit=1`,
    accessToken
  );
  return total;
}

export type DonorBeeStatus = 'pending' | 'cut';

export interface DonorBee {
  id: string;
  /** The text to cut into the sign. */
  name: string;
  status: DonorBeeStatus;
  /** Returned by the list, not by a status change. */
  firstPaidAt?: string;
  cutAt: string | null;
}

export interface DonorBeePage {
  data: DonorBee[];
  total: number;
  page: number;
  limit: number;
}

/** One page of donor bee signs, oldest gift first. */
export async function listDonorBees(
  accessToken: string,
  status: DonorBeeStatus,
  page: number,
  limit: number
): Promise<DonorBeePage> {
  const query = new URLSearchParams({ status, page: String(page), limit: String(limit) });
  return requestJson<DonorBeePage>(`${getOkraAdminApiBaseUrl()}/donor-bees?${query}`, accessToken);
}

export async function setDonorBeeStatus(accessToken: string, id: string, status: DonorBeeStatus): Promise<DonorBee> {
  return requestJson<DonorBee>(
    `${getOkraAdminApiBaseUrl()}/donor-bees/${encodeURIComponent(id)}/statuses`,
    accessToken,
    { method: 'POST', body: JSON.stringify({ status }) }
  );
}

export interface BulkMailBatch {
  id: string;
  label: string | null;
  status: 'preparing' | 'closing' | 'ready' | 'sending' | 'sent' | 'cancelled';
  packetsPrepared: number;
  envelopesPrepared: number;
  requestCount: number;
  /** A cancelled batch still handing its requests back to the open queue. */
  releaseRemaining: number | null;
  notes: string | null;
  /** Mail tiers chosen when it closed. */
  includedTiers: string[] | null;
  /** How many requests closing set out to take, and how many fewer it found. */
  targetCount: number | null;
  shortfall: number | null;
  sentCount: number | null;
  openedAt: string | null;
  readyAt: string | null;
  sentAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

/** Every bulk mail batch, newest first, finished ones included. */
export async function listBulkMailBatches(accessToken: string): Promise<BulkMailBatch[]> {
  const { data } = await requestJson<{ data: BulkMailBatch[] }>(
    `${getOkraAdminApiBaseUrl()}/requests/bulk-mail`,
    accessToken
  );
  return data;
}

export interface BulkMailBatchDetail {
  batch: BulkMailBatch;
  /** Its requests by status; `leftBatch` were reopened or released since it closed. */
  counts: Record<'open' | 'handled' | 'cancelled' | 'waitlisted' | 'leftBatch', number>;
  /** One page of up to 100, oldest first. */
  requests: Pick<SeedRequestQueueItem, 'id' | 'name' | 'requestStatus' | 'shippingAddress'>[];
  nextOffset: number | null;
}

export function getBulkMailBatch(accessToken: string, batchId: string, offset = 0): Promise<BulkMailBatchDetail> {
  return requestJson(`${getOkraAdminApiBaseUrl()}/requests/bulk-mail/${batchId}?compact=true&offset=${offset}`, accessToken);
}

export interface MailingListRowIssue {
  recordId: string;
  name: string;
  sequence: number;
  issues: string[];
}

export interface MailingList {
  filename: string;
  csv: string;
  /** Addresses in the file. */
  count: number;
  issues: MailingListRowIssue[];
  /** Requests in the batch that are not in the file, and why. */
  excluded: { id: string; name?: string | null; reason: string }[];
  notes: string[];
}

/**
 * The whole mailing list of a closed batch. The API sends up to 100 at a time,
 * each page a CSV with its own header, and refuses (409) to continue if the
 * batch changed since the first page.
 */
export async function exportBulkMailAddresses(accessToken: string, batchId: string): Promise<MailingList> {
  type Page = Omit<MailingList, 'count'> & { rows: unknown[]; revision: string; nextOffset: number | null };
  const url = `${getOkraAdminApiBaseUrl()}/requests/bulk-mail/${batchId}/addresses`;
  const first = await requestJson<Page>(url, accessToken);
  const { filename, notes } = first;
  const list: MailingList = { filename, notes, csv: first.csv, count: first.rows.length, issues: first.issues, excluded: first.excluded };
  for (let offset = first.nextOffset; offset !== null;) {
    const page: Page = await requestJson<Page>(`${url}?offset=${offset}&revision=${first.revision}`, accessToken);
    list.csv += page.csv.slice(page.csv.indexOf('\n') + 1);
    list.count += page.rows.length;
    list.issues = [...list.issues, ...page.issues];
    list.excluded = [...list.excluded, ...page.excluded];
    offset = page.nextOffset;
  }
  return list;
}

export interface StoreOrderFilter {
  status?: StoreOrder['status'];
  fulfillmentStatus?: StoreOrder['fulfillmentStatus'];
}

/**
 * The newest 500 matching orders and how many match in all. The API filters
 * before it limits, so an old order still waiting is not hidden by newer ones.
 */
export async function listStoreOrders(
  accessToken: string,
  filter: StoreOrderFilter = {}
): Promise<{ items: StoreOrder[]; total: number }> {
  const query = new URLSearchParams(Object.entries(filter).filter(([, value]) => value) as [string, string][]).toString();
  const response = await requestJson<{ items: StoreOrder[]; total?: number }>(
    `${getStoreApiBaseUrl()}/admin/orders${query ? `?${query}` : ''}`,
    accessToken
  );
  return { items: response.items, total: response.total ?? response.items.length };
}

/** Only paid orders can be fulfilled (409); any status can be changed to any other. */
export async function setOrderFulfillment(
  accessToken: string,
  orderId: string,
  fulfillmentStatus: StoreOrder['fulfillmentStatus']
): Promise<StoreOrder> {
  return requestJson<StoreOrder>(
    `${getStoreApiBaseUrl()}/admin/orders/${encodeURIComponent(orderId)}/fulfillment`,
    accessToken,
    { method: 'PUT', body: JSON.stringify({ fulfillmentStatus }) }
  );
}

export type ActivityEventType =
  | 'submission.created'
  | 'seed-request.created'
  | 'donation.completed'
  | 'user.signed-up'
  | 'org-inquiry.received'
  | 'general-inquiry.received';

export interface ActivityEvent {
  eventId: string;
  source: string;
  detailType: ActivityEventType | string;
  occurredAt: string;
  summary: string | null;
  data: Record<string, unknown>;
}

export interface ActivityFeedResponse {
  items: ActivityEvent[];
  nextCursor: string | null;
}

export async function listActivity(
  accessToken: string,
  options: { cursor?: string; limit?: number; detailType?: string } = {}
): Promise<ActivityFeedResponse> {
  const params = new URLSearchParams();
  if (options.cursor) params.set('cursor', options.cursor);
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.detailType) params.set('detailType', options.detailType);
  const search = params.toString();
  const url = `${getAdminApiBaseUrl()}/admin/activity${search ? `?${search}` : ''}`;
  return requestJson<ActivityFeedResponse>(url, accessToken);
}

export interface FinanceBucket {
  periodStart: string;
  totalCents: number;
  donationOneTimeCents: number;
  donationRecurringCents: number;
  /** Cash and cheque gifts recorded offline. Already included in totalCents. */
  donationOfflineCents: number;
  merchandiseCents: number;
}

export interface FinanceTotals {
  totalCents: number;
  donationOneTimeCents: number;
  donationRecurringCents: number;
  /** Cash and cheque gifts recorded offline. Already included in totalCents. */
  donationOfflineCents: number;
  merchandiseCents: number;
}

export interface FinanceRevenueResponse {
  range: { from: string; to: string; granularity: 'day' | 'week' | 'month' };
  totals: FinanceTotals;
  buckets: FinanceBucket[];
}

export type AcquisitionChannel = 'ai' | 'search' | 'social' | 'email' | 'paid' | 'referral' | 'direct' | 'unknown';

export interface PayItForwardMoney {
  settledGifts: number;
  grossCents: number;
  refundedCents: number;
  fees: { actualCents: number; estimatedCents: number; giftsWithEstimatedFee: number };
  netCents: number;
  averageGiftCents: number | null;
  uniqueDonors: number;
}

export interface PayItForwardCohortMetrics extends PayItForwardMoney {
  requests: number;
  eligibleRequests: number;
  requestsWithCheckout: number;
  uniqueRequesters: number;
  checkoutsStarted: number;
  checkoutsCompleted: number;
  checkoutCompletionRate: number | null;
  convertedRequests: number;
  eligibleConversionRate: number | null;
  gifts: { pending: number; failed: number; paid: number; refunded: number };
  netPerEligibleRequestCents: number | null;
  netPerRequestCents: number | null;
}

export interface PayItForwardChannelRow {
  channel: AcquisitionChannel;
  requests: number;
  eligibleRequests: number;
  requestsWithCheckout: number;
  convertedRequests: number;
  eligibleConversionRate: number | null;
  settledGifts: number;
  grossCents: number;
  netCents: number;
}

export interface PayItForwardReport {
  range: { from: string; to: string; granularity: 'day' | 'week' | 'month' };
  definitions: Record<string, string>;
  cohort: { totals: PayItForwardCohortMetrics; buckets: Array<PayItForwardCohortMetrics & { periodStart: string }> };
  settlement: { totals: PayItForwardMoney; buckets: Array<PayItForwardMoney & { periodStart: string }> };
  channels: PayItForwardChannelRow[];
}

/** Aggregates for the gift asked for after a seed request (#454); okra admin API. */
export async function getPayItForwardReport(
  accessToken: string,
  options: { from?: string; to?: string; granularity?: 'day' | 'week' | 'month' } = {}
): Promise<PayItForwardReport> {
  const params = new URLSearchParams();
  if (options.from) params.set('from', options.from);
  if (options.to) params.set('to', options.to);
  if (options.granularity) params.set('granularity', options.granularity);
  const search = params.toString();
  const url = `${getOkraAdminApiBaseUrl()}/reports/pay-it-forward${search ? `?${search}` : ''}`;
  return requestJson<PayItForwardReport>(url, accessToken);
}

// --- Seed program sponsorships (#456) ---

export interface SponsorshipGroupMoney extends PayItForwardMoney {
  gifts: { pending: number; failed: number; paid: number; refunded: number };
  pending: { gifts: number; amountCents: number };
}

export interface SponsorshipReport {
  range: { from: string; to: string; granularity: 'day' | 'week' | 'month' };
  definitions: Record<string, string>;
  sponsorships: SponsorshipGroupMoney & {
    /** Net divided by the current packet cost, rounded down; null when no cost is set. An estimate. */
    estimatedFundedPackets: number | null;
    impactBasis: { basis: 'estimate'; costPerPacketCents: number | null; settingsVersion: number | null; note: string };
    byType: Record<'individual' | 'organization', { settledGifts: number; grossCents: number; netCents: number }>;
    anonymousGifts: number;
    recognitionConsentGifts: number;
    funnel: {
      basis: string;
      checkoutsStarted: number;
      checkoutsCompleted: number;
      checkoutsPending: number;
      checkoutCompletionRate: number | null;
      settledGiftsWithoutStartRecord: number;
    };
    buckets: Array<PayItForwardMoney & { periodStart: string; estimatedFundedPackets: number | null }>;
  };
  requestAssociated: SponsorshipGroupMoney;
  ordinary: SponsorshipGroupMoney;
  all: { settledGifts: number; grossCents: number; refundedCents: number; netCents: number };
}

/** Aggregates for seed program sponsorships beside other gifts (#456); okra admin API. */
export async function getSponsorshipReport(
  accessToken: string,
  options: { from?: string; to?: string; granularity?: 'day' | 'week' | 'month' } = {}
): Promise<SponsorshipReport> {
  const params = new URLSearchParams();
  if (options.from) params.set('from', options.from);
  if (options.to) params.set('to', options.to);
  if (options.granularity) params.set('granularity', options.granularity);
  const search = params.toString();
  const url = `${getOkraAdminApiBaseUrl()}/reports/sponsorships${search ? `?${search}` : ''}`;
  return requestJson<SponsorshipReport>(url, accessToken);
}

// --- Seed fulfillment costs, budget and waitlist (#455) ---

export interface SeedFulfillmentSettings {
  version: number;
  effectiveFrom: string;
  changedAt: string | null;
  changedByCognitoSub: string | null;
  changedByEmail: string | null;
  note: string | null;
  changedFields: string[];
  postageCents: number;
  packagingCents: number;
  /** Estimated cost of one mailed packet: postage plus packaging. */
  costPerPacketCents: number;
  costBasis: 'estimate';
  /** Optional gross monthly mailing budget; null when unset. */
  monthlyBudgetCents: number | null;
  budgetTimeZone: string;
  alertThresholdsPercent: number[];
  waitlistEnabled: boolean;
}

export interface SeedFulfillmentSettingsResponse {
  settings: SeedFulfillmentSettings;
  /** Newest first; version 0 is the built-in defaults. */
  history: SeedFulfillmentSettings[];
}

export interface SeedFulfillmentSettingsUpdate {
  expected_version: number;
  note?: string;
  postage_cents?: number;
  packaging_cents?: number;
  monthly_budget_cents?: number | null;
  budget_time_zone?: string;
  alert_thresholds_percent?: number[];
  waitlist_enabled?: boolean;
}

export async function getSeedFulfillmentSettings(accessToken: string): Promise<SeedFulfillmentSettingsResponse> {
  return requestJson(`${getOkraAdminApiBaseUrl()}/settings/seed-fulfillment`, accessToken);
}

export async function updateSeedFulfillmentSettings(
  accessToken: string,
  update: SeedFulfillmentSettingsUpdate
): Promise<{ changed: boolean; settings: SeedFulfillmentSettings }> {
  return requestJson(`${getOkraAdminApiBaseUrl()}/settings/seed-fulfillment`, accessToken, {
    method: 'PUT',
    body: JSON.stringify(update),
  });
}

export interface SeedFulfillmentCosts {
  packets: number;
  estimatedCents: number;
  /** Actual cost where recorded, the estimate otherwise. */
  bestKnownCents: number;
  actual: { packets: number; cents: number; estimatedCentsForSamePackets: number };
}

export interface SeedFulfillmentTotals {
  received: number;
  receivedMail: number;
  fulfilled: number;
  fulfilledMail: number;
  cancelled: number;
  enteredWaitlist: number;
  releasedFromWaitlist: number;
  /** Packets given out in person with no seed request. */
  handedOut?: { handouts: number; packets: number };
  /** One per fulfilled request plus the packets handed out. */
  packetsDistributed?: number;
  incurred: SeedFulfillmentCosts;
  netDonationsCents: number | null;
  netDonationsByKind: SeedProgramRevenueByKind | null;
  revenueCoverageRate: number | null;
  netFundingGapCents: number | null;
}

/** Net seed program revenue split by kind; the two add up to netDonationsCents. */
export interface SeedProgramRevenueByKind {
  payItForwardCents: number;
  sponsorshipCents: number;
}

export interface SeedBudgetThreshold {
  percent: number;
  thresholdCents: number;
  committedCrossed: boolean;
  projectedCrossed: boolean;
  alert: { state: string; basis: string[]; detectedAt: string | null; publishedAt: string | null } | null;
}

export interface SeedBudgetStatus {
  period: { month: string; start: string; end: string; timeZone: string; daysInMonth: number; elapsedDays: number; remainingDays: number };
  budgetSet: boolean;
  monthlyBudgetCents: number | null;
  costPerPacketCents: number;
  settingsVersion: number;
  incurred: SeedFulfillmentCosts;
  outstandingCommitted: { mailRequests: number; estimatedCents: number };
  waitlistedUncommitted: { mailRequests: number; estimatedCents: number };
  committedCents: number;
  projection: {
    label: 'projection';
    formula: string;
    mailRequestsThisMonth: number;
    dailyDemand: number;
    waitlistEnabled: boolean;
    projectedNewRequests: number;
    projectedWaitlistAdditions: number;
    projectedNewCents: number;
    projectedEndOfMonthCents: number;
  };
  remainingBudget: { afterCommittedCents: number; afterProjectedCents: number } | null;
  percentOfBudget: { committed: number | null; projected: number | null } | null;
  netDonationsCents: number | null;
  netDonationsByKind: SeedProgramRevenueByKind | null;
  netFundingGap: { incurredCents: number; committedCents: number; projectedCents: number } | null;
  thresholds: SeedBudgetThreshold[];
}

export interface SeedFulfillmentReport {
  range: { from: string; to: string; granularity: 'day' | 'week' | 'month'; timeZone: string };
  definitions: Record<string, string>;
  costBasis: { basis: 'estimate'; costPerPacketCents: number; postageCents: number; packagingCents: number; settingsVersion: number; effectiveFrom: string };
  donationsAvailable: boolean;
  totals: SeedFulfillmentTotals;
  buckets: Array<SeedFulfillmentTotals & { periodStart: string }>;
  current: {
    asOf: string;
    outstanding: { requests: number; mailRequests: number; committedEstimatedCents: number };
    waitlisted: { requests: number; mailRequests: number; uncommittedEstimatedCents: number };
    waitlistEnabled: boolean;
  };
  budget: SeedBudgetStatus;
}

export async function getSeedFulfillmentReport(
  accessToken: string,
  options: { from?: string; to?: string; granularity?: 'day' | 'week' | 'month' } = {}
): Promise<SeedFulfillmentReport> {
  const params = new URLSearchParams();
  if (options.from) params.set('from', options.from);
  if (options.to) params.set('to', options.to);
  if (options.granularity) params.set('granularity', options.granularity);
  const search = params.toString();
  return requestJson(`${getOkraAdminApiBaseUrl()}/reports/seed-fulfillment${search ? `?${search}` : ''}`, accessToken);
}

export interface SeedWaitlistResponse {
  waitlistEnabled: boolean;
  total: number;
  /** Oldest first, in release order. */
  data: SeedRequestQueueItem[];
}

export async function getSeedWaitlist(accessToken: string): Promise<SeedWaitlistResponse> {
  return requestJson(`${getOkraAdminApiBaseUrl()}/requests/waitlist`, accessToken);
}

export interface ReleaseSeedWaitlistResponse {
  released: Array<{ id: string; releasedFromWaitlistAt: string }>;
  skipped: string[];
  throughWasWaitlisted: boolean;
  complete: boolean;
  stoppedAt: string | null;
  remaining: number;
}

/** Release waitlisted requests oldest first, up to and including `throughId`. Safe to retry. */
export async function releaseSeedWaitlist(accessToken: string, throughId: string): Promise<ReleaseSeedWaitlistResponse> {
  return requestJson(`${getOkraAdminApiBaseUrl()}/requests/waitlist/releases`, accessToken, {
    method: 'POST',
    body: JSON.stringify({ through_id: throughId }),
  });
}

export async function getFinanceRevenue(
  accessToken: string,
  options: { from?: string; to?: string; granularity?: 'day' | 'week' | 'month' } = {}
): Promise<FinanceRevenueResponse> {
  const params = new URLSearchParams();
  if (options.from) params.set('from', options.from);
  if (options.to) params.set('to', options.to);
  if (options.granularity) params.set('granularity', options.granularity);
  const search = params.toString();
  const url = `${getAdminApiBaseUrl()}/admin/finance/revenue${search ? `?${search}` : ''}`;
  return requestJson<FinanceRevenueResponse>(url, accessToken);
}

// --- Workshops ---

export type WorkshopStatus =
  | 'coming_soon'
  | 'gauging_interest'
  | 'open'
  | 'closed'
  | 'past';

export type WorkshopSignupKind = 'interested' | 'registered' | 'waitlisted';

export type WorkshopPaymentStatus = 'not_required' | 'pending' | 'paid' | 'refunded';

export interface AdminWorkshop {
  id: string;
  slug: string;
  title: string;
  short_description: string | null;
  description: string | null;
  status: WorkshopStatus;
  workshop_date: string | null;
  location: string | null;
  capacity: number | null;
  image_s3_key: string | null;
  image_url: string | null;
  is_paid: boolean;
  price_cents: number | null;
  currency: string;
  stripe_product_id: string | null;
  stripe_price_id: string | null;
  signup_counts: { registered: number; waitlisted: number; interested: number };
  created_at: string;
  updated_at: string;
}

export interface UpsertWorkshopRequest {
  slug: string;
  title: string;
  short_description: string | null;
  description: string | null;
  status: WorkshopStatus;
  workshop_date: string | null;
  location: string | null;
  capacity: number | null;
  image_s3_key: string | null;
  is_paid: boolean;
  price_cents: number | null;
  currency: string;
}

export interface AdminWorkshopSignup {
  id: string;
  workshop_id: string;
  user_id: string;
  kind: WorkshopSignupKind;
  payment_status: WorkshopPaymentStatus;
  amount_cents: number | null;
  currency: string | null;
  stripe_checkout_session_id: string | null;
  paid_at: string | null;
  cancelled_at: string | null;
  user_email: string | null;
  user_name: string | null;
  created_at: string;
}

export interface WorkshopImageUploadIntent {
  imageId: string;
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  s3Key: string;
  expiresInSeconds: number;
}

export async function listAdminWorkshops(accessToken: string): Promise<AdminWorkshop[]> {
  const response = await requestJson<{ items: AdminWorkshop[] }>(
    `${getAdminApiBaseUrl()}/admin/workshops`,
    accessToken
  );
  return response.items;
}

export async function getAdminWorkshop(accessToken: string, workshopId: string): Promise<AdminWorkshop> {
  return requestJson<AdminWorkshop>(
    `${getAdminApiBaseUrl()}/admin/workshops/${workshopId}`,
    accessToken
  );
}

export async function createWorkshop(
  accessToken: string,
  payload: UpsertWorkshopRequest
): Promise<AdminWorkshop> {
  return requestJson<AdminWorkshop>(`${getAdminApiBaseUrl()}/admin/workshops`, accessToken, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateWorkshop(
  accessToken: string,
  workshopId: string,
  payload: UpsertWorkshopRequest
): Promise<AdminWorkshop> {
  return requestJson<AdminWorkshop>(
    `${getAdminApiBaseUrl()}/admin/workshops/${workshopId}`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );
}

export async function deleteWorkshop(accessToken: string, workshopId: string): Promise<void> {
  await requestJson(
    `${getAdminApiBaseUrl()}/admin/workshops/${workshopId}`,
    accessToken,
    { method: 'DELETE' }
  );
}

export async function listAdminWorkshopSignups(
  accessToken: string,
  workshopId: string
): Promise<AdminWorkshopSignup[]> {
  const response = await requestJson<{ items: AdminWorkshopSignup[] }>(
    `${getAdminApiBaseUrl()}/admin/workshops/${workshopId}/signups`,
    accessToken
  );
  return response.items;
}

export async function uploadWorkshopImage(
  accessToken: string,
  file: File
): Promise<{ s3Key: string }> {
  const intent = await requestJson<WorkshopImageUploadIntent>(
    `${getAdminApiBaseUrl()}/admin/workshops/image-upload-intent`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({ contentType: file.type, contentLength: file.size }),
    }
  );

  const upload = await fetch(intent.uploadUrl, {
    method: intent.method,
    headers: intent.headers,
    body: file,
  });

  if (!upload.ok) {
    throw new Error('Unable to upload workshop image.');
  }

  return { s3Key: intent.s3Key };
}

export interface ImpactMetric {
  id: string;
  label: string;
  value: string;
  caption: string | null;
  sort_order: number;
  updated_at: string;
}

export interface ImpactMetricInput {
  label: string;
  value: string;
  caption?: string | null;
}

export async function listImpactMetrics(accessToken: string): Promise<ImpactMetric[]> {
  const response = await requestJson<{ items: ImpactMetric[] }>(
    `${getAdminApiBaseUrl()}/admin/impact-metrics`,
    accessToken
  );
  return response.items;
}

export async function saveImpactMetrics(
  accessToken: string,
  metrics: ImpactMetricInput[]
): Promise<ImpactMetric[]> {
  const response = await requestJson<{ items: ImpactMetric[] }>(
    `${getAdminApiBaseUrl()}/admin/impact-metrics`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({ metrics }),
    }
  );
  return response.items;
}

export interface Testimonial {
  id: string;
  quote: string;
  attribution: string;
  role: string | null;
  sort_order: number;
  updated_at: string;
}

export interface TestimonialInput {
  quote: string;
  attribution: string;
  role?: string | null;
}

export async function listTestimonials(accessToken: string): Promise<Testimonial[]> {
  const response = await requestJson<{ items: Testimonial[] }>(
    `${getAdminApiBaseUrl()}/admin/testimonials`,
    accessToken
  );
  return response.items;
}

export async function saveTestimonials(
  accessToken: string,
  testimonials: TestimonialInput[]
): Promise<Testimonial[]> {
  const response = await requestJson<{ items: Testimonial[] }>(
    `${getAdminApiBaseUrl()}/admin/testimonials`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({ testimonials }),
    }
  );
  return response.items;
}

export interface SiteAnnouncement {
  enabled: boolean;
  message: string;
  link_url: string | null;
  link_label: string | null;
  updated_by: string | null;
  updated_at: string | null;
}

export interface SiteAnnouncementInput {
  enabled: boolean;
  message: string;
  link_url: string | null;
  link_label: string | null;
}

export async function getSiteAnnouncement(accessToken: string): Promise<SiteAnnouncement> {
  return requestJson<SiteAnnouncement>(`${getAdminApiBaseUrl()}/admin/site-announcement`, accessToken);
}

export async function saveSiteAnnouncement(
  accessToken: string,
  announcement: SiteAnnouncementInput
): Promise<SiteAnnouncement> {
  return requestJson<SiteAnnouncement>(`${getAdminApiBaseUrl()}/admin/site-announcement`, accessToken, {
    method: 'PUT',
    body: JSON.stringify(announcement),
  });
}

export interface ApiAccessRequestQueueItem {
  id: string;
  status: 'pending' | 'approved' | 'denied';
  integrationName: string;
  intendedUse: string;
  contactEmail: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
  userId: string;
  userEmail: string | null;
  userDisplayName: string | null;
  userTier: string | null;
}

export interface ApiAccessRequestQueueResponse {
  items: ApiAccessRequestQueueItem[];
  total: number;
}

/**
 * API access requests live in grn-api rather than admin-api: the request, the
 * grower it belongs to, and the key it authorises are all GRN records, and the
 * grn-api authorizer already carries the admin group.
 */
export async function listApiAccessRequests(
  accessToken: string,
  status: 'pending' | 'approved' | 'denied' = 'pending'
): Promise<ApiAccessRequestQueueResponse> {
  const url = `${getGrnApiBaseUrl()}/admin/api-access-requests?status=${status}`;
  return requestJson<ApiAccessRequestQueueResponse>(url, accessToken);
}

export async function decideApiAccessRequest(
  accessToken: string,
  requestId: string,
  decision: 'approve' | 'deny',
  note?: string
): Promise<void> {
  const url = `${getGrnApiBaseUrl()}/admin/api-access-requests/${requestId}/${decision}`;
  await requestJson<unknown>(url, accessToken, {
    method: 'POST',
    body: JSON.stringify({ note: note?.trim() || undefined }),
  });
}

/**
 * Operator MCP keys (services/mcp-api, src/keys/api.mjs). They live with the
 * MCP server, which owns the keys table, at `https://api.<domain>/mcp/keys`.
 * VITE_MCP_KEYS_URL overrides; otherwise it is derived from the admin API's
 * shared-domain URL. On a raw execute-api URL there is nothing to derive from,
 * and the page says MCP keys aren't available in this environment.
 */
export function getMcpKeysUrl(): string | null {
  const explicit = import.meta.env.VITE_MCP_KEYS_URL;
  if (explicit) return trimTrailingSlash(explicit);
  const adminUrl = import.meta.env.VITE_ADMIN_API_URL;
  if (!adminUrl) return null;
  const trimmed = trimTrailingSlash(adminUrl);
  return /\/admin$/.test(trimmed) ? trimmed.replace(/\/admin$/, '/mcp/keys') : null;
}

export type McpArea = 'store' | 'workshops' | 'content' | 'queues' | 'reports' | 'expenses' | 'partners';

export interface McpKey {
  id: string;
  label: string;
  scopes: string[];
  operatorEmail: string | null;
  mine: boolean;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  expired: boolean;
}

export interface McpKeyList {
  keys: McpKey[];
  serverUrl: string | null;
  areas: McpArea[];
  maxActiveKeys: number;
  /** Until when this session may mint; null means sign in again first. */
  mintAllowedUntil: string | null;
}

export interface MintedMcpKey {
  /** The only copy of the key there will ever be. */
  key: string;
  info: McpKey;
  serverUrl: string | null;
}

/** An MCP keys error with the server's code, e.g. `reauth_required` or `key_limit`. */
export class McpKeysError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
    readonly status: number
  ) {
    super(message);
    this.name = 'McpKeysError';
  }
}

async function mcpKeysRequest<T>(path: string, accessToken: string, init?: RequestInit): Promise<T> {
  const base = getMcpKeysUrl();
  if (!base) throw new McpKeysError('MCP keys are not available in this environment.', 'unavailable', 0);
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    let message = response.statusText || 'The request failed.';
    let code: string | null = null;
    try {
      const payload = await response.json();
      message = payload.message || message;
      code = typeof payload.error === 'string' ? payload.error : null;
    } catch {
      // noop
    }
    throw new McpKeysError(message, code, response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function listMcpKeys(accessToken: string): Promise<McpKeyList> {
  return mcpKeysRequest<McpKeyList>('', accessToken);
}

export function createMcpKey(
  accessToken: string,
  input: { label: string; scopes: string[]; days: number }
): Promise<MintedMcpKey> {
  return mcpKeysRequest<MintedMcpKey>('', accessToken, { method: 'POST', body: JSON.stringify(input) });
}

export async function revokeMcpKey(accessToken: string, id: string): Promise<void> {
  await mcpKeysRequest<void>(`/${encodeURIComponent(id)}`, accessToken, { method: 'DELETE' });
}

// ── Newsletter (read-only view of the newsletter service) ─────────────

export interface NewsletterSubscriberSummary {
  email: string;
  firstName: string | null;
  lastName: string | null;
  addedAt: string | null;
  engagementCount: number;
  lastEngagedIssue: number | null;
  suspectedBot: boolean;
}

export interface NewsletterSubscriberDetail extends NewsletterSubscriberSummary {
  timeZone: string | null;
  interests: Array<{ topic: string; score: number; lastScoredAt: string | null }>;
  recentActivity: Array<{ type: 'open' | 'click'; issue: number | null; at: string | null; url: string | null }>;
}

export interface NewsletterGrowth {
  points: Array<{ issueNumber: number; subscribers: number; publishedAt: string | null }>;
  netChange: number;
}

export interface NewsletterIssueEngagement {
  issueNumber: number;
  openRate: number;
  clickRate: number;
  delivered: number;
  opens: number;
  clicks: number;
  newSubscribers: number;
}

export interface NewsletterEngagement {
  issueCount: number;
  avgOpenRate: number | null;
  avgClickRate: number | null;
  totalDelivered: number;
  issues: NewsletterIssueEngagement[];
}

export interface NewsletterCohort {
  count: number;
  percentage: number;
}

export type NewsletterHealth =
  | { bootstrap: true }
  | { bootstrap: false; highlyEngaged: NewsletterCohort; occasional: NewsletterCohort; dormant: NewsletterCohort; total: number };

export type NewsletterOverviewSection = 'totalSubscribers' | 'growth' | 'engagement' | 'health';

export interface NewsletterOverview {
  totalSubscribers: number | null;
  latestIssueNumber: number | null;
  growth: NewsletterGrowth | null;
  engagement: NewsletterEngagement | null;
  health: NewsletterHealth | null;
  unavailable: NewsletterOverviewSection[];
}

export function getNewsletterOverview(accessToken: string): Promise<NewsletterOverview> {
  return requestJson<NewsletterOverview>(`${getAdminApiBaseUrl()}/admin/newsletter/overview`, accessToken);
}

export function listNewsletterSubscribers(
  accessToken: string
): Promise<{ subscribers: NewsletterSubscriberSummary[]; total: number }> {
  return requestJson(`${getAdminApiBaseUrl()}/admin/newsletter/subscribers`, accessToken);
}

export function getNewsletterSubscriber(accessToken: string, email: string): Promise<NewsletterSubscriberDetail> {
  const params = new URLSearchParams({ email });
  return requestJson<NewsletterSubscriberDetail>(
    `${getAdminApiBaseUrl()}/admin/newsletter/subscriber?${params.toString()}`,
    accessToken
  );
}

export interface FinanceEntry {
  id: string;
  kind: 'income' | 'expense';
  entryDate: string;
  description: string;
  amountCents: number;
  hasReceipt: boolean;
  voidedAt?: string | null;
  voidedBy?: string | null;
}

const entriesUrl = () => getAdminApiBaseUrl() + '/admin/finance/entries';

export function listEntries(token: string, from: string, to: string) {
  return requestJson<{ entries: FinanceEntry[] }>(entriesUrl() + '?' + new URLSearchParams({ from, to }), token);
}

export function saveEntry(token: string, entry: Omit<FinanceEntry, 'hasReceipt' | 'voidedAt' | 'voidedBy'> & { receipt?: string }) {
  return requestJson<{ id: string }>(entriesUrl(), token, { method: 'PUT', body: JSON.stringify(entry) });
}

export function getReceipt(token: string, receiptId: string) {
  return requestJson<{ receipt: string; mimeType?: 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' }>(entriesUrl() + '?' + new URLSearchParams({ receiptId }), token);
}

export function attachReceipt(token: string, id: string, receipt: string) {
  return requestJson<{ id: string; hasReceipt: true }>(entriesUrl(), token, {
    method: 'PUT', body: JSON.stringify({ id, action: 'attach_receipt', receipt }),
  });
}

export function voidEntry(token: string, id: string) {
  return requestJson<{ id: string; voided: true }>(entriesUrl(), token, {
    method: 'PUT', body: JSON.stringify({ id, action: 'void' }),
  });
}

export type InKindCategory = 'goods' | 'services' | 'facilities' | 'other';

export interface InKindContribution {
  id: string;
  receivedDate: string;
  donorName: string;
  donorEmail?: string | null;
  category: InKindCategory;
  description: string;
  valueCents: number;
  valuationBasis: string;
  acknowledgedOn?: string | null;
  voidedAt?: string | null;
  voidedBy?: string | null;
}

export type InKindDraft = Omit<InKindContribution, 'acknowledgedOn' | 'voidedAt' | 'voidedBy'>;

const inKindUrl = () => getAdminApiBaseUrl() + '/admin/finance/in-kind';

export function listContributions(token: string, from: string, to: string) {
  return requestJson<{ contributions: InKindContribution[] }>(inKindUrl() + '?' + new URLSearchParams({ from, to }), token);
}

export function saveContribution(token: string, contribution: InKindDraft) {
  return requestJson<{ id: string }>(inKindUrl(), token, { method: 'PUT', body: JSON.stringify(contribution) });
}

/** A cash or cheque gift recorded by hand. Anonymous when `donorName` is empty. */
export interface OfflineDonation {
  id: string;
  receivedDate: string;
  amountCents: number;
  method: 'cash' | 'check' | 'other';
  donorName?: string | null;
  acknowledgedOn?: string | null;
  voidedAt?: string | null;
}

export function listOfflineDonations(token: string, from: string, to: string) {
  const query = new URLSearchParams({ from, to });
  return requestJson<{ donations: OfflineDonation[]; totalCents: number }>(
    `${getAdminApiBaseUrl()}/admin/finance/offline-donations?${query}`, token
  );
}

export function acknowledgeContribution(token: string, id: string, acknowledgedOn: string) {
  return requestJson<{ id: string; acknowledgedOn: string }>(inKindUrl(), token, {
    method: 'PUT', body: JSON.stringify({ id, action: 'acknowledge', acknowledgedOn }),
  });
}

export function voidContribution(token: string, id: string) {
  return requestJson<{ id: string; voided: true }>(inKindUrl(), token, {
    method: 'PUT', body: JSON.stringify({ id, action: 'void' }),
  });
}
