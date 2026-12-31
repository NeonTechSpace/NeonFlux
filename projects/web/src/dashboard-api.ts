import { anyApi } from "convex/server"
import type { DashboardApi, DashboardSession, DashboardSessionPeek } from "@neonflux/backend/dashboard-contracts"
export type { DashboardSessionPeek }

// References named and typed by the backend's own function definitions, so a changed argument or answer fails this package's typecheck
const api = anyApi as unknown as DashboardApi
export const dashboardApi = {
    webConfig: api.dashboard.webConfig,
    peekSession: api.dashboard.peekSession,
    admit: api.dashboard.admit,
    refresh: api.dashboard.refresh,
    rotate: api.dashboard.rotate,
    logout: api.dashboard.logout,
    general: api.dashboardViews.general,
    roles: api.dashboardViews.roles,
    memberFeatures: api.dashboard.memberFeatureList,
    messages: api.dashboardViews.messages,
    templates: api.dashboardViews.templates,
    greetingPreview: api.dashboardViews.templatePreview,
    overview: api.dashboardViews.overview,
    setupCheck: api.setupCheck.view,
    requestSetupCheck: api.setupCheck.request,
    save: api.dashboard.save,
    queueRole: api.dashboardRoles.queue,
    catalogView: api.dashboardCatalog.view,
    requestCatalog: api.dashboardCatalog.request,
    memberSearch: api.memberSearch.view,
    searchMembers: api.memberSearch.request,
    verificationDesk: api.verificationDesk.view,
    listVerification: api.verificationDesk.list,
    changeVerification: api.verificationDesk.change,
    queueMessage: api.dashboardMessages.queue,
    metadataSnapshot: api.dashboardMetadata.snapshot,
    queueMetadata: api.dashboardMetadata.queue,
    configurationSnapshot: api.dashboardConfiguration.snapshot,
    queueConfiguration: api.dashboardConfiguration.queue,
    analytics: api.analytics.dashboard,
    saveAnalytics: api.analytics.save,
    rolePickerMember: api.rolePicker.member,
    rolePickerRequest: api.rolePicker.request,
    showcaseMember: api.showcases.member,
    showcaseRequest: api.showcases.request,
    showcaseLook: api.showcases.look,
    voiceMember: api.voice.member,
    voiceRequest: api.voice.request,
    profileMember: api.profiles.member,
    profileRequest: api.profiles.request,
    profileRemove: api.profiles.remove,
    profileBirthday: api.profiles.birthday,
    auditTimeline: api.auditLog.timeline,
    auditEntry: api.auditLog.entry,
    privateAccess: api.privateData.access,
    privateView: api.privateData.view,
    privateQueueAction: api.privateData.queueAction,
    recovery: api.recovery.inbox,
    backupRestore: api.backup.restoreView,
    backupItems: api.backup.restoreItems,
    requestBackupRestore: api.backup.restoreRequest,
    confirmBackupRestore: api.backup.restoreConfirm,
    forgetBackupRestore: api.backup.restoreForget,
    reconcileBackupRestore: api.backup.restoreReconcile,
    structure: api.structure.view,
    requestStructure: api.structure.request,
    structurePreview: api.structure.preview,
    saveStructure: api.structure.save,
    exportStart: api.serverExport.start,
    exportPage: api.serverExport.page,
    templateExport: api.templates.exportTemplate,
    templatePreview: api.templates.preview,
    templateApply: api.templates.apply,
    mcpList: api.dashboardMcp.list,
    mcpCreate: api.dashboardMcp.create,
    mcpRename: api.dashboardMcp.rename,
    mcpRoll: api.dashboardMcp.roll,
    mcpRevoke: api.dashboardMcp.revoke,
    mcpCapabilities: api.dashboardMcp.capabilities,
    mcpCheckCreator: api.dashboardMcp.checkCreator,
    mcpReadOverview: api.dashboardMcp.readOverview,
    mcpReadHealth: api.dashboardMcp.readHealth,
    mcpRequestHealth: api.dashboardMcp.requestHealth,
    mcpReadConfig: api.dashboardMcp.readConfig,
    mcpReadAuditLog: api.dashboardMcp.readAuditLog,
    mcpReadAuditEntry: api.dashboardMcp.readAuditEntry,
    mcpReadBackups: api.dashboardMcp.readBackups,
    mcpReadJob: api.dashboardMcp.readJob,
    mcpUpdateGeneral: api.dashboardMcp.updateGeneral,
    mcpQueueConfig: api.dashboardMcp.queueConfig,
    mcpQueueRoles: api.dashboardMcp.queueRoles,
    mcpReadRoleJob: api.dashboardMcp.readRoleJob,
    mcpQueueMessage: api.dashboardMcp.queueMessage,
    mcpReadMessageJob: api.dashboardMcp.readMessageJob,
    mcpQueueLogs: api.dashboardMcp.queueLogs,
    mcpReadLogsJob: api.dashboardMcp.readLogsJob,
    mcpUpdateAnalytics: api.dashboardMcp.updateAnalytics,
    mcpReadStructure: api.dashboardMcp.readStructure,
    mcpRequestStructure: api.dashboardMcp.requestStructure,
    mcpPreviewStructure: api.dashboardMcp.previewStructure,
    mcpSaveStructure: api.dashboardMcp.saveStructure,
    mcpRequestChannelRead: api.dashboardMcp.requestChannelRead,
    mcpRequestRoleRead: api.dashboardMcp.requestRoleRead,
    mcpRequestMessageRead: api.dashboardMcp.requestMessageRead,
    mcpReadReadJob: api.dashboardMcp.readReadJob,
    presenceList: api.dashboardPresence.list,
    presenceHeartbeat: api.dashboardPresence.heartbeat,
    presenceClear: api.dashboardPresence.clear,
}

/** Stable per-session identity across rotating browser capability windows (`<sessionId>.<window>.<mac>`) */
export function sessionIdentity(sessionToken: string): string {
    const parts = sessionToken.split(".")
    return parts.length === 3 && parts[0] ? parts[0] : sessionToken
}

/** inviteUrl adds NeonFlux to another server and is present only in multi-server mode */
export type WebSession = DashboardSession & {
    turnstileSiteConfigured?: boolean
    convexUrl: string
    inviteUrl?: string
    leaseRemainingMs?: number | undefined
}

/** Server-seeded initial session state passed from SSR into SessionProvider */
export type SessionBootstrap =
    | { status: "authenticated"; session: WebSession; leaseRemainingMs?: number | undefined }
    | { status: "unauthenticated" }
    | { status: "unknown" }
