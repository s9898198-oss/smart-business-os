import "server-only";
/** 均祐企業搬遷只開給一家（我們自己的「廣告行銷」）：沿用社群排程的設定 SOCIAL_SYNC_TENANT_SLUG */
export const migrationTenantSlug = () => process.env.SOCIAL_SYNC_TENANT_SLUG ?? "";
