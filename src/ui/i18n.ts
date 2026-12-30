import type { LocaleId, ProviderSyncState } from '../shared/types.js';

export const STRINGS = {
  vi: {
    // Top bar & Tabs
    latestPrefix: 'Mới nhất',
    tabOverview: 'Giám sát',
    tabAnalytics: 'Thống kê',
    tabSteps: 'Chi tiết',
    tabSettings: 'Cài đặt',
    refresh: 'Làm mới',
    sendToChat: 'Gửi vào chat',
    loadingText: 'Đang đọc số liệu',
    connectErrorTitle: 'Không thể kết nối',

    // Bento KPIs
    kpiSpeed: 'Tốc độ TB',
    kpiToday: 'Hôm nay',
    kpiCacheHit: 'Cache hit',
    kpiSessionCost: 'Phiên mới nhất',
    kpiTokensSub: 'token',
    kpiStepsSub: 'lượt',
    kpiSaved: 'Tiết kiệm',
    kpiNoData: 'Chưa có dữ liệu',

    // Context Window card
    contextTitle: 'Ngữ cảnh phiên',
    ctxInputNew: 'Input mới',
    ctxCacheRead: 'Đọc cache',
    ctxThinking: 'Suy luận~',
    ctxOutput: 'Đầu ra',

    // Quota Pools card
    quotaTitle: 'Hạn mức khả dụng',
    quotaPaceHint: 'Vạch dọc trên thanh = tiến độ thời gian đã trôi qua trong chu kỳ.',
    quota5hLabel: '5h',
    quotaWeeklyLabel: '7 ngày',
    quotaUsedPrefix: 'Đã dùng',
    quotaResetPrefix: 'Reset sau',
    quotaCalibrate: 'Hiệu chuẩn',
    quotaCalibrated: 'Đã neo',
    quotaShowEmpty: 'Hiện pool trống',
    quotaHideEmpty: 'Ẩn pool trống',
    quotaLegendUsed: 'Đã dùng',
    quotaLegendPace: 'Mốc chu kỳ',
    quotaEmpty: 'Chưa bật hạn mức tham chiếu nào trong cài đặt gói.',

    // Attached APIs glance & API Tab
    apisTitle: 'API đã gắn',
    addApi: 'Gắn API',
    syncAll: 'Đồng bộ hết',
    syncing: 'Đang đồng bộ…',
    syncOne: 'Đồng bộ',
    editApi: 'Sửa',
    deleteApi: 'Xóa',
    envToggle: 'Env',
    copyProxyUrl: 'Copy URL',
    copyEnv: 'Copy Env',
    proxyTitle: 'Proxy đo token',
    proxyRunning: 'Đang chạy',
    proxyStopped: 'Đang tắt',
    proxyPort: 'Cổng',
    proxyReqShort: 'req',
    proxyHelp: 'Chỉ lắng nghe 127.0.0.1 • không lưu nội dung prompt.',
    noApisDesc: 'Gắn Gemini, OpenRouter, DeepSeek, OpenAI, Anthropic, Groq hoặc Custom API để theo dõi số dư & rate limit.',
    apiBudgetLabel: 'Ngân sách tháng',
    apiRpmLabel: 'RPM',
    apiTpmLabel: 'TPM',
    apiTodayLabel: 'Proxy hôm nay',
    apiNeverSynced: 'Chưa đồng bộ',
    apiNoKey: 'Chưa gắn API key',
    apiAdminBadge: 'Admin',
    agyGwTitle: 'Antigravity Gateway',
    agyGwActive: 'Đang dùng',
    agyGwHubLabel: 'Multi-API Hub (gộp tất cả API)',
    agyGwHubBtn: 'Gộp tất cả API (Hub)',
    agyGwInactive: 'Đang dùng gói Antigravity mặc định (hiện đủ Gemini Neon/Helium/Claude của gói).',
    agyGwRestartHint: 'Đóng hẳn rồi mở lại Antigravity để áp dụng. Lưu ý: bật Gateway sẽ ẩn model gói gốc cho tới khi bấm Quay lại mặc định.',
    agyGwUseBtn: 'Dùng cho Antigravity',
    agyGwActiveBadge: 'Antigravity',
    agyGwDisableBtn: 'Quay lại gói mặc định',
    agyGwAnthropicHint: 'Claude gốc cần OpenRouter / LiteLLM',

    // Analytics Tab

    // Steps Tab

    // Settings Tab
    settingsGeneralTitle: 'Hiển thị & Ngôn ngữ',
    settingsLanguage: 'Ngôn ngữ giao diện',
    settingsCurrency: 'Đơn vị tiền tệ',
    settingsVndRate: 'Tỷ giá VND / 1 USD',
    settingsQuotaTitle: 'Gói tham chiếu & Ngân sách',
    settingsPlanPreset: 'Gói Antigravity',
    settingsCustomG5h: 'Gemini 5h ($)',
    settingsCustomG7d: 'Gemini 7 ngày ($)',
    settingsCustom3p5h: 'Claude & GPT 5h ($)',
    settingsCustom3p7d: 'Claude & GPT 7 ngày ($)',
    settingsAlertsTitle: 'Cảnh báo & Đồng bộ tự động',
    settingsWarnPct: 'Ngưỡng cảnh báo (%)',
    settingsCritPct: 'Ngưỡng nguy hiểm (%)',
    settingsAutoSync: 'Chu kỳ tự đồng bộ API',
    settingsSystemScan: 'Quét nhật ký toàn máy',
    scanOff: 'Tắt',
    scanMinutes: 'phút một lần',
    syncManual: 'Thủ công',
    sync1m: 'Mỗi 1 phút',
    sync5m: 'Mỗi 5 phút',
    sync15m: 'Mỗi 15 phút',
    sync30m: 'Mỗi 30 phút',
    settingsScanInfo: 'Nguồn quét cục bộ',
    settingsSecurityTitle: 'Kiến trúc bảo mật đã áp dụng',
    saveChanges: 'Lưu cài đặt',

    // Modals
    cancel: 'Hủy',
    calibrateTitle: 'Hiệu chuẩn mốc quota',
    calibrateHint: 'Nhập % còn lại và thời gian reset hiển thị trong Settings → Models & Usage để neo tốc độ đốt.',
    calibrateRemPct: 'Quota còn lại (%)',
    calibrateResetMins: 'Reset sau (phút)',
    calibrateClear: 'Xóa neo',
    calibrateSave: 'Lưu mốc neo',
    provModalAdd: 'Gắn API mới',
    provModalEdit: 'Cập nhật API',
    provPresetLabel: 'Chọn nhà cung cấp',
    provDisplayName: 'Tên hiển thị (tùy chọn)',
    provDisplayPlaceholder: 'Tự lấy từ tên miền URL nếu để trống',
    provQuickHint: 'Chỉ cần dán Base URL + API Key là chạy được ngay.',
    provUseInAgyLabel: 'Kích hoạt chạy ngay trong Antigravity',
    provUseInAgyHelp: 'Tự bật proxy độc lập cục bộ & ghi gateway vào config.json (giữ nguyên toàn bộ plugin).',
    provDefaultModel: 'Model mặc định (tùy chọn)',
    provDefaultModelPlaceholder: 'Để trống = Antigravity tự lấy từ /v1/models',
    provAdvancedToggle: 'Tùy chọn nâng cao (Tên, Model, Budget, RPM/TPM, Balance)',
    provSaveActivate: 'Lưu & kích hoạt',
    provApiKey: 'API Key',
    provApiKeyKeep: 'đang lưu',
    provApiKeyKeepHint: 'để trống nếu giữ nguyên',
    provVaultNote: 'Mã hóa AES-256-GCM cục bộ. Chỉ panel UI đọc/ghi — AI không bao giờ thấy key.',
    provAdminKey: 'Admin / Org Key (tùy chọn)',
    provTierPreset: 'Tier tham chiếu (RPM / TPM / RPD)',
    provTierNone: '— Không chọn —',
    provBudget: 'Ngân sách tháng (USD)',
    provBudgetPlaceholder: 'VD: 20',
    provRpm: 'Giới hạn RPM',
    provTpm: 'Giới hạn TPM',
    provRpd: 'Giới hạn RPD',
    provBaseUrl: 'Base URL',
    provAuthHeader: 'Auth Header',
    provAuthPrefix: 'Auth Prefix',
    provCustomBalPath: 'Balance Endpoint Path',
    provCustomBalJson: 'JSON Path lấy số dư',
    provAllowLocalhost: 'Cho phép localhost / LAN (Ollama, vLLM…)',
    provSave: 'Lưu & đồng bộ',

    // Toasts
    toastSettingsSaved: 'Đã lưu cài đặt',
    toastCalSaved: 'Đã lưu mốc hiệu chuẩn',
    toastCalCleared: 'Đã xóa mốc hiệu chuẩn',
    toastProvSaved: 'Đã lưu và đồng bộ API',
    toastProvDeleted: 'Đã xóa API',
    toastSyncedOne: 'Đã đồng bộ API',
    toastSyncedAll: 'Đã đồng bộ tất cả API',
    toastProxyOn: 'Đã bật Proxy đo token',
    toastProxyOff: 'Đã tắt Proxy',
    toastAgyGwEnabled: 'Đã bật Gateway Antigravity — khởi động lại Antigravity để áp dụng',
    toastAgyGwDisabled: 'Đã quay lại gói Antigravity mặc định — khởi động lại để áp dụng',
    toastCopiedProxy: 'Đã copy Proxy URL',
    toastCopiedEnv: 'Đã copy biến môi trường (Orca / CLI)',
    toastCopiedReport: 'Đã copy báo cáo',
    toastSavedFile: 'Đã lưu tệp',
    toastCopyFailed: 'Không thể copy tự động trong khung cách ly',
    toastSentChat: 'Đã gửi báo cáo vào chat',
    toastActionFailed: 'Thao tác thất bại',
    toastConnectFailed: 'Lỗi kết nối backend',
  },
  en: {
    // Top bar & Tabs
    latestPrefix: 'Latest',
    tabOverview: 'Live',
    tabAnalytics: 'Analytics',
    tabSteps: 'Steps',
    tabSettings: 'Settings',
    refresh: 'Refresh',
    sendToChat: 'Send to chat',
    loadingText: 'Loading QuotaLens…',
    connectErrorTitle: 'Connection failed',

    // Bento KPIs
    kpiSpeed: 'Avg Speed',
    kpiToday: 'Today',
    kpiCacheHit: 'Cache Hit',
    kpiSessionCost: 'Latest Session',
    kpiTokensSub: 'tokens',
    kpiStepsSub: 'steps',
    kpiSaved: 'Saved',
    kpiNoData: 'No data yet',

    // Context Window card
    contextTitle: 'Context Window',
    ctxInputNew: 'New Input',
    ctxCacheRead: 'Cache Read',
    ctxThinking: 'Thinking~',
    ctxOutput: 'Output',

    // Quota Pools card
    quotaTitle: 'Available Quota',
    quotaPaceHint: 'Vertical tick marks elapsed time within the current quota cycle.',
    quota5hLabel: '5h',
    quotaWeeklyLabel: 'Weekly',
    quotaUsedPrefix: 'Used',
    quotaResetPrefix: 'Resets in',
    quotaCalibrate: 'Calibrate',
    quotaCalibrated: 'Anchored',
    quotaShowEmpty: 'Show idle pools',
    quotaHideEmpty: 'Hide idle pools',
    quotaLegendUsed: 'Used',
    quotaLegendPace: 'Cycle pace',
    quotaEmpty: 'No reference quota pools enabled for the selected plan.',

    // Attached APIs glance & API Tab
    apisTitle: 'Attached APIs',
    addApi: 'Attach API',
    syncAll: 'Sync all',
    syncing: 'Syncing…',
    syncOne: 'Sync',
    editApi: 'Edit',
    deleteApi: 'Delete',
    envToggle: 'Env',
    copyProxyUrl: 'Copy URL',
    copyEnv: 'Copy Env',
    proxyTitle: 'Metering Proxy',
    proxyRunning: 'Running',
    proxyStopped: 'Stopped',
    proxyPort: 'Port',
    proxyReqShort: 'req',
    proxyHelp: 'Binds 127.0.0.1 only • never logs prompt/reply text.',
    noApisDesc: 'Attach Gemini, OpenRouter, DeepSeek, OpenAI, Anthropic, Groq, or custom APIs to track balances & rate limits.',
    apiBudgetLabel: 'Monthly budget',
    apiRpmLabel: 'RPM',
    apiTpmLabel: 'TPM',
    apiTodayLabel: 'Proxy today',
    apiNeverSynced: 'Not synced',
    apiNoKey: 'No API key attached',
    apiAdminBadge: 'Admin',
    agyGwTitle: 'Antigravity Gateway',
    agyGwActive: 'Active',
    agyGwHubLabel: 'Multi-API Hub (all APIs merged)',
    agyGwHubBtn: 'Merge all APIs (Hub)',
    agyGwInactive: 'Using default Antigravity plan (native Neon/Helium/Claude models visible).',
    agyGwRestartHint: 'Fully restart Antigravity to apply. Note: Gateway mode hides native plan models until you revert to default.',
    agyGwUseBtn: 'Use in Antigravity',
    agyGwActiveBadge: 'Antigravity',
    agyGwDisableBtn: 'Revert to default plan',
    agyGwAnthropicHint: 'Native Claude requires OpenRouter / LiteLLM',

    // Analytics Tab

    // Steps Tab

    // Settings Tab
    settingsGeneralTitle: 'Display & Language',
    settingsLanguage: 'Interface Language',
    settingsCurrency: 'Display Currency',
    settingsVndRate: 'VND per 1 USD',
    settingsQuotaTitle: 'Reference Plan & Budgets',
    settingsPlanPreset: 'Antigravity Plan',
    settingsCustomG5h: 'Gemini 5h ($)',
    settingsCustomG7d: 'Gemini Weekly ($)',
    settingsCustom3p5h: 'Claude & GPT 5h ($)',
    settingsCustom3p7d: 'Claude & GPT Weekly ($)',
    settingsAlertsTitle: 'Alerts & Auto-Sync',
    settingsWarnPct: 'Warning threshold (%)',
    settingsCritPct: 'Critical threshold (%)',
    settingsAutoSync: 'API auto-sync interval',
    settingsSystemScan: 'System log scan interval',
    scanOff: 'Off',
    scanMinutes: 'min',
    syncManual: 'Manual only',
    sync1m: 'Every 1 min',
    sync5m: 'Every 5 min',
    sync15m: 'Every 15 min',
    sync30m: 'Every 30 min',
    settingsScanInfo: 'Local scan source',
    settingsSecurityTitle: 'Enforced Security Boundaries',
    saveChanges: 'Save changes',

    // Modals
    cancel: 'Cancel',
    calibrateTitle: 'Calibrate Quota Pool',
    calibrateHint: 'Enter remaining % and reset countdown from Settings → Models & Usage to anchor burn rate.',
    calibrateRemPct: 'Remaining quota (%)',
    calibrateResetMins: 'Resets in (minutes)',
    calibrateClear: 'Clear anchor',
    calibrateSave: 'Save anchor',
    provModalAdd: 'Attach External API',
    provModalEdit: 'Edit API Provider',
    provPresetLabel: 'Provider',
    provDisplayName: 'Display name (optional)',
    provDisplayPlaceholder: 'Auto-derived from URL host if left blank',
    provQuickHint: 'Just paste Base URL + API Key to get started.',
    provUseInAgyLabel: 'Activate in Antigravity immediately',
    provUseInAgyHelp: 'Starts the standalone local proxy and updates config.json gateway (keeps all plugins).',
    provDefaultModel: 'Default model (optional)',
    provDefaultModelPlaceholder: 'Leave blank to auto-discover via /v1/models',
    provAdvancedToggle: 'Advanced options (Name, Model, Budget, RPM/TPM, Balance)',
    provSaveActivate: 'Save & activate',
    provApiKey: 'API Key',
    provApiKeyKeep: 'saved',
    provApiKeyKeepHint: 'leave blank to keep',
    provVaultNote: 'Encrypted locally with AES-256-GCM. App-only access — the LLM never sees raw keys.',
    provAdminKey: 'Admin / Org Key (optional)',
    provTierPreset: 'Tier preset (RPM / TPM / RPD)',
    provTierNone: '— None —',
    provBudget: 'Monthly budget (USD)',
    provBudgetPlaceholder: 'e.g. 20',
    provRpm: 'RPM limit',
    provTpm: 'TPM limit',
    provRpd: 'RPD limit',
    provBaseUrl: 'Base URL',
    provAuthHeader: 'Auth Header',
    provAuthPrefix: 'Auth Prefix',
    provCustomBalPath: 'Balance Endpoint Path',
    provCustomBalJson: 'Balance JSON Path',
    provAllowLocalhost: 'Allow localhost / LAN (Ollama, vLLM…)',
    provSave: 'Save & sync',

    // Toasts
    toastSettingsSaved: 'Settings saved',
    toastCalSaved: 'Calibration anchor saved',
    toastCalCleared: 'Calibration anchor cleared',
    toastProvSaved: 'API saved & synced',
    toastProvDeleted: 'API deleted',
    toastSyncedOne: 'API synced',
    toastSyncedAll: 'All APIs synced',
    toastProxyOn: 'Metering proxy started',
    toastProxyOff: 'Metering proxy stopped',
    toastAgyGwEnabled: 'Antigravity Gateway enabled — restart Antigravity to apply',
    toastAgyGwDisabled: 'Switched back to default Antigravity plan — restart to apply',
    toastCopiedProxy: 'Proxy URL copied',
    toastCopiedEnv: 'Environment snippet copied',
    toastCopiedReport: 'Copied report',
    toastSavedFile: 'Saved file',
    toastCopyFailed: 'Clipboard copy blocked in isolated frame',
    toastSentChat: 'Report sent to chat',
    toastActionFailed: 'Action failed',
    toastConnectFailed: 'Backend connection failed',
  },
} as const;

export type I18nDict = (typeof STRINGS)[LocaleId];

export function t(locale: LocaleId): I18nDict {
  return locale === 'en' ? STRINGS.en : STRINGS.vi;
}

export function fmtRelativeResetLocalized(iso: string, locale: LocaleId): string {
  const diffMs = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return locale === 'vi' ? '0 phút' : '0m';
  const mins = Math.floor(diffMs / 60_000);
  const days = Math.floor(mins / (60 * 24));
  const hrs = Math.floor((mins % (60 * 24)) / 60);
  const remMin = mins % 60;
  if (locale === 'vi') {
    if (days > 0) return `${days} ngày ${hrs} giờ`;
    if (hrs > 0) return `${hrs} giờ ${remMin} phút`;
    return `${remMin} phút`;
  }
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${remMin}m`;
  return `${remMin}m`;
}

export function fmtEtaLocalized(hrs: number | null, locale: LocaleId): string {
  if (hrs === null || !Number.isFinite(hrs)) return '—';
  if (hrs >= 48) {
    const d = (hrs / 24).toFixed(1);
    return locale === 'vi' ? `~${d} ngày` : `~${d}d`;
  }
  if (hrs >= 1) {
    const h = hrs.toFixed(1);
    return locale === 'vi' ? `~${h} giờ` : `~${h}h`;
  }
  const m = Math.max(1, Math.round(hrs * 60));
  return locale === 'vi' ? `~${m} phút` : `~${m}m`;
}

export function translateSyncMessage(
  msg: string,
  status: ProviderSyncState['status'],
  locale: LocaleId
): string {
  const tr = t(locale);
  if (!msg || msg === 'Chưa đồng bộ' || msg === 'Not synced') return tr.apiNeverSynced;
  if (msg === 'Chưa gắn API key' || msg === 'No API key attached') return tr.apiNoKey;
  if (locale === 'en') {
    return msg
      .replace(/^Còn\s+/i, 'Rem ')
      .replace(/^Số dư:\s*/i, 'Balance: ')
      .replace(/^Hết số dư khả dụng/i, 'Balance exhausted')
      .replace(/^Key hợp lệ/i, 'Key valid')
      .replace(/models khả dụng/gi, 'models available')
      .replace(/Chi tháng này:/gi, 'Month spend:')
      .replace(/Kết nối ổn định/i, 'Connected')
      .replace(/^Lỗi kết nối:\s*/i, 'Connection error: ');
  }
  if (status === 'idle' && !msg) return tr.apiNeverSynced;
  return msg;
}
