"use strict";

(() => {
  const now = () => new Date().toISOString();
  const DEMO_VERSION = "0.32.6";
  const PREVIOUS_VERSION = "0.32.5";
  const customCardDemo = window.TautWeeklyCustomCardDemo;
  const showCustomCardDemo = customCardDemo.enabled(window.location.search);
  const PROFILES = {
    windows: { runtimeMode: "windows", runtimeProfile: "native-windows", packageKind: "windows-installer", label: "Windows", packageLabel: "Windows package" },
    nas: { runtimeMode: "nas", runtimeProfile: "server", packageKind: "container-compose", label: "NAS / Docker", packageLabel: "Server Docker Compose" },
    mac: { runtimeMode: "mac", runtimeProfile: "desktop", packageKind: "container-desktop", label: "macOS Docker", packageLabel: "macOS Docker Desktop Compose" },
    linux: { runtimeMode: "linux", runtimeProfile: "native-linux", packageKind: "linux-native", label: "Native Linux", packageLabel: "Native Linux package" },
    freebsd: { runtimeMode: "nas", runtimeProfile: "server", packageKind: "freebsd-podman", label: "FreeBSD / Podman", packageLabel: "FreeBSD Podman package" },
  };
  let profileName = "windows";
  const profile = () => PROFILES[profileName];
  const serviceProfile = () => profileName !== "windows";
  const revision = "demo-revision-2026";
  const BACKUP_LIMIT = 10;
  const OPERATION_HISTORY_LIMIT = 20;
  const DIAGNOSTIC_LIMIT = 20;
  const TITLE_GIF_IDS = new Set(["none", "celebrate", "construction", "rocket", "tickets", "warning", "alert", "seerr", "action", "birthday"]);
  const retainNewest = (items, maximum) => items.slice(0, maximum);
  let backupSequence = 20;
  let diagnosticSequence = 30;
  let backupList = retainNewest(Array.from({ length: 12 }, (_, index) => ({
    id: `demo-backup-${12 - index}`,
    createdAtUtc: new Date(Date.now() - index * 86400000).toISOString(),
    sizeBytes: 4812 + index * 37,
    revision: `demo-backup-revision-${12 - index}`,
  })), BACKUP_LIMIT);
  const previewDefinitions = [
    ["demo-index", "preview-all-00-INDEX", 42800],
    ["demo-welcome", "preview-all-01-manual-welcome", 96400],
    ["demo-new", "preview-all-02-new-user-no-history", 112600],
    ["demo-history", "preview-all-03-new-user-with-history", 148900],
    ["demo-normal", "preview-all-04-normal-newsletter", 186200],
    ["demo-quiet", "preview-all-05-established-quiet", 108400],
    ["demo-warnings", "preview-all-06-established-warmup", 126700],
  ];
  const previewLabels = [
    "Index",
    "Manual Welcome",
    "New User - No History",
    "New User - With History",
    "Normal Newsletter",
    "Established Quiet",
    "Established Warnings",
  ];
  const userNames = [
    "Morgan Vale", "Avery Stone", "Casey Rowan", "Drew Harbor", "Emery Quinn", "Finley Park",
    "Harper Lane", "Indigo Reed", "Jordan Frost", "Kai Meadow", "Logan Wren", "Marlow Sage",
    "Nova Brooks", "Oakley Rivers", "Parker Bloom", "Quinn Lake", "Remy North", "Sasha Cove",
  ];
  const users = userNames.map((name, index) => ({
    id: String(41001 + index),
    name,
    eligibility: index === 17 ? "archived" : index === 2 ? "address-needed" : "eligible",
    ...(index === 17 ? { archived: true } : {}),
    ...(index === 2 ? { needsDeliveryAddress: true } : {}),
    ...(index === 0 ? { role: "administrator" } : {}),
  }));
  const previewWatchedMovies = {
    "41001": ["The Odyssey", "Spider-Man: Brand New Day"],
    "41002": ["Hadestown: The Musical"],
  };
  const libraries = [
    { id: "11", name: "Cinema", mediaType: "movie", itemCount: "642" },
    { id: "12", name: "Series", mediaType: "show", itemCount: "118" },
    { id: "13", name: "Family Matinee", mediaType: "movie", itemCount: "204" },
    { id: "14", name: "Archived Cinema", mediaType: "movie", itemCount: "50", availability: "archived" },
  ];
  const field = (name, label, group, type, value, extras = {}) => ({ name, label, group, type, value, required: false, ...extras });
  const pickGroup = "Pick of the Week";
  const defaultPickBorderColor = "#E5A00D";
  let pickAvailable = true;
  const pickIdentity = ({ ratingKey, serverId, sectionId, type, guid }) => ({ ratingKey, serverId, sectionId, type, guid });
  const editorFields = [
    field("TautulliUrl", "Tautulli URL", "Connections", "url", "http://tautulli.demo.invalid:8181", { required: true, help: "Fictional demonstration endpoint. No request leaves this page." }),
    field("ApiKey", "Tautulli API key", "Connections", "secret", undefined, { required: true, secret: { configured: true }, help: "A synthetic write-only value is represented here." }),
    field("PlexServerUrl", "Direct Plex server URL", "Connections", "url", "http://plex.demo.invalid:32400", { help: "Fictional demonstration endpoint." }),
    field("PlexToken", "Plex token", "Connections", "secret", undefined, { secret: { configured: true }, help: "A synthetic write-only value is represented here." }),
    field("PlexWebUrl", "Open Plex button URL", "Identity", "url", "https://plex-web.demo.invalid/", { required: true, help: "Fictional demonstration link. It is never opened by this preview." }),
    field("PlexButtonLabel", "Button label", "Identity", "text", "Open Plex", { required: true, max: 64 }),
    field("ServerLabel", "Header label", "Identity", "text", "STARLIGHT CINEMA", { required: true }),
    field("FooterServerName", "Server display name", "Identity", "text", "Starlight Cinema", { required: true }),
    field("FromName", "From display name", "Email", "text", "Starlight Weekly", { required: true }),
    field("FromEmail", "From email", "Email", "email", "newsletter@example.com", { required: true }),
    field("ReplyToEmail", "Reply-to email", "Email", "email", "hello@example.com"),
    field("TestEmail", "Test recipient", "Email", "email", "operator@example.com", { required: true }),
    field("SmtpHost", "SMTP host", "SMTP", "text", "smtp.starlight.invalid", { required: true }),
    field("SmtpPort", "SMTP port", "SMTP", "integer", 587, { required: true, min: 1, max: 65535 }),
    field("SmtpEnableSsl", "Use TLS / STARTTLS", "SMTP", "boolean", true),
    field("SmtpUseAuthentication", "Use SMTP authentication", "SMTP", "boolean", true),
    field("SmtpUsername", "SMTP username", "SMTP", "text", "newsletter@example.com"),
    field("SmtpPassword", "SMTP password", "SMTP", "secret", undefined, { secret: { configured: true }, help: "A synthetic write-only value is represented here." }),
    field("SmtpAuthenticationMethod", "Authentication method", "SMTP", "select", "Auto", { required: true, options: ["Auto"] }),
    field("SmtpStripPasswordSpaces", "Strip password spaces", "SMTP", "boolean", false),
    field("SmtpTimeoutSeconds", "SMTP timeout (seconds)", "SMTP", "integer", 30, { required: true, min: 1, max: 300 }),
    field("ScheduleDay", "Weekly send day", "Schedule", "select", "Friday", { required: true, options: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] }),
    field("ScheduleTime", "Weekly local send time", "Schedule", "time", "09:30", { required: true }),
    field("ScheduledTaskName", "Scheduler task name", "Schedule", "text", "TautWeekly for Plex Newsletter", { required: true }),
    field("DaysBack", "Newsletter history days", "Newsletter", "integer", 7, { required: true, min: 1, max: 3650 }),
    field("RecentAccessDays", "Recent-access days", "Newsletter", "integer", 7, { required: true, min: 1, max: 3650 }),
    field("WatchedPercent", "Watched threshold (%)", "Newsletter", "integer", 85, { required: true, min: 1, max: 100 }),
    field("MaxMovies", "Maximum movies", "Newsletter", "integer", 8, { required: true, min: 0, max: 100 }),
    field("MaxTv", "Maximum TV entries", "Newsletter", "integer", 8, { required: true, min: 0, max: 100 }),
    field("SendDelaySeconds", "Send delay (seconds)", "Newsletter", "integer", 30, { required: true, min: 0, max: 3600 }),
    field("TestSendDelaySeconds", "Test-send delay (seconds)", "Newsletter", "integer", 10, { required: true, min: 0, max: 3600 }),
    field("DeletedItemCacheEnabled", "Enable deleted-item cache", "Cache", "boolean", true),
    field("DeletedItemCacheRetentionDays", "Cache retention days", "Cache", "integer", 365, { required: true, min: 1, max: 3650 }),
    field("DeletedItemCacheMaxItems", "Maximum cached items", "Cache", "integer", 1000, { required: true, min: 1, max: 10000 }),
    field("DeletedItemCacheMaxBytesMB", "Maximum cache size (MB)", "Cache", "integer", 256, { required: true, min: 16, max: 2048 }),
    field("CustomTextCardEnabled", "Enable custom text card", "Custom text card", "boolean", true, { help: "When enabled, the synthetic card appears before the newsletter release-count and date block in every state." }),
    field("CustomTextCardBorderColor", "Border color", "Custom text card", "color", "#72aef7", { help: "Choose the card accent color. Border opacity controls whether it is visible." }),
    field("CustomTextCardBorderOpacity", "Border opacity", "Custom text card", "range", 34, { min: 0, max: 100, help: "Set to 0% for no border." }),
    field("CustomTextCardTitle", "Optional title", "Custom text card", "text", showCustomCardDemo ? "SERVER NOTES" : "CUSTOM TITLE", { max: 120, help: "Gold uppercase label using the Welcome Aboard title size." }),
    field("CustomTextCardTitleGif", "Optional title GIF", "Custom text card", "asset-id", showCustomCardDemo ? "tickets" : "none", { help: "Optional bundled GIF displayed beside the title." }),
    field("CustomTextCardSubheading", "Optional subheading", "Custom text card", "text", showCustomCardDemo ? "Requests and service updates" : "Custom subheading", { max: 200, help: "Large white heading using the Welcome Aboard heading size." }),
    field("CustomTextCardBody", "Card body (required when enabled)", "Custom text card", "textarea", showCustomCardDemo ? customCardDemo.plainBody : "A synthetic announcement for local assessment.\nLine breaks remain plain text and no service is contacted.", { max: 2000, help: "Format the card body, add named links, or insert a local image." }),
    field("CustomTextCardDocument", "Card body formatting", "Custom text card", "rich-document", showCustomCardDemo ? customCardDemo.sample() : null),
    field("PickOfTheWeekEnabled", "Enable Pick of the Week", pickGroup, "boolean", false),
    field("PickOfTheWeekStack", "Also show Hot New Release or Trending below my pick", pickGroup, "boolean", true),
    field("PickOfTheWeekSelection", "Plex movie or TV show", pickGroup, "pick-selection", null),
    field("PickOfTheWeekHeading", "Section heading", pickGroup, "text", "Pick of the Week", { max: 120 }),
    field("PickOfTheWeekReview", "Personal review", pickGroup, "textarea", "", { max: 2000 }),
    field("PickOfTheWeekStars", "Personal rating", pickGroup, "pick-stars", 0),
    field("PickOfTheWeekStackedBorderColor", "Stacked pick border color", pickGroup, "color", defaultPickBorderColor),
    field("PickOfTheWeekStackedBorderOpacity", "Stacked pick border opacity", pickGroup, "range", 34, { min: 0, max: 100 }),
    field("IncludedLibraryIds", "Included library IDs", "Advanced", "string-list", ["11", "12", "13"]),
    field("ExcludedUserIds", "Excluded user IDs", "Advanced", "string-list", ["41005", "41012"]),
    field("ExcludedEmails", "Excluded email addresses", "Advanced", "email-list", []),
    field("UserBccAddresses", "Household copies (BCC)", "Advanced", "user-bcc-map", { "41003": ["household@example.org"] }),
    field("UserEmailOverrides", "Managed-user delivery addresses", "Advanced", "user-email-map", { "41003": "family-inbox@example.org" }, { help: "Private fallback addresses for active users whose Tautulli account has no native email." }),
  ];

  const integration = {
    mode: "synthetic-demo",
    networkBoundary: "simulated only",
    overall: "passed",
    startedAtUtc: now(),
    completedAtUtc: now(),
    configRevision: revision,
    steps: [
      { service: "tautulli", state: "passed", summary: "Synthetic Tautulli identity, library, and user checks passed." },
      { service: "plex", state: "passed", summary: "Synthetic direct Plex identity and library checks passed." },
    ],
  };
  const smtp = {
    mode: "synthetic-demo",
    overall: "passed",
    state: "passed",
    security: "STARTTLS simulated",
    completedAtUtc: now(),
    configRevision: revision,
    summary: "Synthetic SMTP greeting, EHLO, and certificate-validated STARTTLS checks passed.",
  };
  const cacheStatus = {
    schemaVersion: 1,
    enabled: true,
    state: "passed",
    summary: "Synthetic deleted-item cache has 12 restorable entries and 12 artwork files.",
    manifestState: "primary-valid",
    backupState: "valid",
    writability: "passed",
    integrityState: "verified",
    verification: "full",
    entryCount: 12,
    artworkCount: 12,
    artworkBytes: 1866240,
    missingArtworkCount: 0,
    orphanArtworkCount: 0,
    artworkSizeMismatchCount: 0,
    hashMismatchCount: 0,
    expiredEntryCount: 0,
    retentionDays: 365,
    maxItems: 1000,
    maxBytesMb: 256,
    checkedAtUtc: now(),
  };
  const setupStatus = {
    schemaVersion: 2,
    available: true,
    configRevision: revision,
    running: false,
    updatedAtUtc: now(),
    steps: {
      choices: { state: "passed", summary: "4 fictional libraries and 18 fictional users loaded in memory." },
      lan: { state: "passed", summary: "Synthetic Tautulli and direct Plex verification passed." },
      smtp: { state: "passed", summary: "Synthetic SMTP reachability and STARTTLS validation passed." },
      previews: { state: "passed", summary: "Six production-faithful newsletter states are available for review." },
      cache: { state: "passed", summary: cacheStatus.summary, updatedAtUtc: cacheStatus.checkedAtUtc },
    },
    lastVerification: integration,
    lastSmtpCheck: smtp,
    cache: cacheStatus,
  };
  const discovery = {
    primaryRecipientCount: users.length - 4,
    mode: "synthetic-demo",
    networkBoundary: "no network",
    completedAtUtc: now(),
    configRevision: revision,
    libraries,
    users,
    suggestedPreviewUserId: "41001",
  };
  const previews = previewDefinitions.map(([id, name, sizeBytes]) => ({ id, name, sizeBytes, modifiedUtc: now() }));
  const completedPreview = {
    schemaVersion: 1,
    id: "demo-operation-initial",
    type: "preview-all",
    trigger: "gui-preview",
    packageVersion: "GUI Preview",
    state: "succeeded",
    outcome: "succeeded",
    startedAtUtc: new Date(Date.now() - 9000).toISOString(),
    finishedAtUtc: now(),
    durationMs: 9000,
    generatedPreviewIds: previews.map((item) => item.id),
    cancellable: false,
  };
  const archivedOperations = Array.from({ length: 22 }, (_, index) => {
    const type = ["send-all", "preview-all", "send-test-all", "send-welcome"][index % 4];
    const started = Date.now() - (index + 1) * 3600000;
    return {
      schemaVersion: 1,
      id: `demo-operation-archive-${22 - index}`,
      type,
      trigger: "gui-preview",
      packageVersion: "GUI Preview",
      state: "succeeded",
      outcome: "succeeded",
      startedAtUtc: new Date(started).toISOString(),
      finishedAtUtc: new Date(started + 1200).toISOString(),
      durationMs: 1200,
      generatedPreviewIds: type === "preview-all" ? previews.map((item) => item.id) : [],
      smtpAcceptedCount: type === "send-all" ? 14 : type === "send-test-all" ? 6 : type === "send-welcome" ? 1 : 0,
      skippedCount: type === "send-all" ? 2 : 0,
      failedCount: 0,
      cancellable: false,
    };
  });
  const diagnosticExamples = [
    ["configuration", "passed", "config-saved", "Synthetic configuration validation completed."],
    ["tautulli-discovery", "passed", "discovery-completed", "Fictional library and user choices were loaded in memory."],
    ["lan-verification", "passed", "verification-passed", "Synthetic Tautulli and Plex connection checks passed."],
    ["smtp-preflight", "passed", "smtp-passed", "Synthetic SMTP connectivity and STARTTLS validation passed."],
  ];
  let diagnosticEvents = retainNewest(Array.from({ length: 22 }, (_, index) => {
    const [area, outcome, code, summary] = diagnosticExamples[index % diagnosticExamples.length];
    return {
      schemaVersion: 1,
      id: `demo-diagnostic-${22 - index}`,
      recordedAtUtc: new Date(Date.now() - index * 1800000).toISOString(),
      area,
      outcome,
      code,
      summary,
    };
  }), DIAGNOSTIC_LIMIT);
  const model = {
    startup: { supported: true, state: "disabled", startManager: false, openDashboard: false },
    tailscale: { supported: true, installed: true, enabled: false, active: false,
      state: "manager-password-required", provider: "tailscale", networkKind: "public-funnel",
      management: "integrated", passwordRequired: true, cleanupRequired: false, url: "" },
    schedule: { installed: true, enabled: true, owned: true, ownership: "verified", state: "ready" },
    operation: completedPreview,
    operationStartedMS: 0,
    previewViewer: null,
    pendingPreviewViewer: null,
    history: retainNewest([completedPreview, ...archivedOperations], OPERATION_HISTORY_LIMIT),
    scheduleOperation: null,
    scheduleStartedMS: 0,
    lockEnabled: false,
    updateStartedMS: 0,
    update: {
      schemaVersion: 3,
      observedAtUtc: now(),
      state: "unknown",
      managerVersion: DEMO_VERSION,
      applicationVersion: DEMO_VERSION,
      packageVersion: DEMO_VERSION,
      runtimeProfile: "native-windows",
      packageKind: "windows-installer",
      packageLabel: "Windows package",
      windowsUpdaterAvailable: true,
      hostAdapterState: "not-applicable",
      updateChannel: "stable",
      latestStableVersion: "",
      updateAvailable: false,
      installSupported: false,
      installState: "idle",
      checkInProgress: false,
      backgroundCheckRecommended: true,
      lastSuccessfulCheckUtc: "",
      releaseNotesUrl: "",
      guidance: {
        owner: "TautWeekly verified updater (simulated)",
        summary: "Production can start an install only through an existing fixed, checksum- and manifest-verified updater. This preview only demonstrates that capability boundary.",
        steps: ["Review the fictional stable release notes.", "Confirm the simulated install action.", "Observe that no host process or file is changed."],
        docsUrl: "../",
      },
    },
  };

  function access() {
    const required = serviceProfile() || model.lockEnabled;
    return { mode: required ? "optional-lock" : "trusted-local", authenticationRequired: required,
      passwordConfigured: required, passwordLockEnabled: required, pairingRequired: false,
      runtimeRequired: serviceProfile(), canDisable: !serviceProfile() && model.lockEnabled };
  }

  window.TautWeeklyDemoControls = Object.freeze({
    version: DEMO_VERSION,
    previewViewer() {
      const viewer = model.previewViewer;
      return viewer ? { name: viewer.name, movies: [...viewer.movies] } : null;
    },
    setPickAvailability(available) {
      pickAvailable = available;
      const selection = editorFields.find(({ name }) => name === "PickOfTheWeekSelection");
      if (!available && !selection.value) {
        selection.value = pickIdentity(window.TautWeeklyPreviewDemo.picks[0]);
        editorFields.find(({ name }) => name === "PickOfTheWeekEnabled").value = true;
      }
    },
    pickItem,
    setProfile(name) {
      if (!Object.hasOwn(PROFILES, name)) throw new Error("Unknown fictional package profile.");
      profileName = name;
      model.lockEnabled = serviceProfile();
      model.startup.supported = !serviceProfile();
      const authorizationCommand = name === "linux" || name === "freebsd"
        ? "sudo tautweekly remote-access-authorize"
        : name === "windows" ? "" : "docker compose exec tautweekly /opt/tautweekly/bin/tautweekly-funnel login";
      Object.assign(model.tailscale, { supported: true, installed: true, enabled: false, active: false,
        state: name === "windows" ? "manager-password-required" : "authorization-required", url: "",
        provider: "tailscale", networkKind: "public-funnel",
        passwordRequired: name === "windows", cleanupRequired: false,
        management: "integrated",
        hostAuthorizationRequired: name !== "windows", hostAuthorizationCommand: authorizationCommand });
      Object.assign(model.update, { managerVersion: DEMO_VERSION, applicationVersion: DEMO_VERSION,
        packageVersion: DEMO_VERSION, runtimeProfile: profile().runtimeProfile, packageKind: profile().packageKind, packageLabel: profile().packageLabel,
        windowsUpdaterAvailable: name === "windows",
        imageVersion: ["nas", "mac", "freebsd"].includes(name) ? DEMO_VERSION : "",
        imageRepository: ["nas", "mac", "freebsd"].includes(name) ? "ghcr.io/sparkmoxie/tautweekly" : "",
        recommendedImageReference: ["nas", "mac", "freebsd"].includes(name) ? "ghcr.io/sparkmoxie/tautweekly:" + DEMO_VERSION : "",
        imagePinningPolicy: ["nas", "mac", "freebsd"].includes(name) ? "Use full semver or append the manifest digest; mutable minor, latest, and edge tags are not automation pins." : "",
        migrationState: name === "mac" ? "unified-image" : (["nas", "freebsd"].includes(name) ? "unified-image" : ""),
        state: "current", latestStableVersion: DEMO_VERSION, updateAvailable: false, installSupported: false,
        installState: "idle", nextCheckAllowedAtUtc: "", lastSuccessfulCheckUtc: now(), backgroundCheckRecommended: false });
      model.update.guidance.owner = serviceProfile() ? "Package host (simulated)" : "Verified Windows updater (simulated)";
      model.update.guidance.summary = serviceProfile()
        ? "This example keeps installation with the package host. No browser action changes a host, service, or container."
        : "The Windows example simulates the verified updater; it never launches a process or changes a file.";
    },
    setFunnelScenario(name) {
      const scenarios = {
        off: { supported: true, installed: true, enabled: false, active: false, state: "inactive", passwordRequired: false, cleanupRequired: false, url: "" },
        active: { supported: true, installed: true, enabled: true, active: true, state: "active", passwordRequired: false, cleanupRequired: true, url: "https://manager.demo.invalid" },
        pending: { supported: true, installed: true, enabled: true, active: false, state: "starting", passwordRequired: false, cleanupRequired: true, url: "https://manager.demo.invalid" },
        blocked: { supported: true, installed: true, enabled: true, active: false, state: "needs-attention", passwordRequired: false, cleanupRequired: true, url: "" },
        "not-configured": { supported: true, installed: false, enabled: false, active: false, state: "tailscale-required", passwordRequired: false, cleanupRequired: false, url: "" },
        unsupported: { supported: false, installed: false, enabled: false, active: false, state: "unsupported", passwordRequired: false, cleanupRequired: false, url: "" },
      };
      if (!Object.hasOwn(scenarios, name)) throw new Error("Unknown fictional Funnel status.");
      model.lockEnabled = serviceProfile() || ["active", "pending", "blocked"].includes(name);
      Object.assign(model.tailscale, scenarios[name], {
        provider: "tailscale", networkKind: "public-funnel", management: "integrated",
        hostAuthorizationRequired: false, hostAuthorizationCommand: "",
      });
    },
    offerUpdate() {
      Object.assign(model.update, { managerVersion: PREVIOUS_VERSION, applicationVersion: PREVIOUS_VERSION,
        packageVersion: PREVIOUS_VERSION, imageVersion: model.update.imageVersion ? PREVIOUS_VERSION : "",
        latestStableVersion: DEMO_VERSION, state: "update-available", updateAvailable: true,
        installSupported: !serviceProfile(), installState: "idle", lastSuccessfulCheckUtc: now(),
        nextCheckAllowedAtUtc: "", backgroundCheckRecommended: false });
    },
  });

  function editor() {
    return {
      schemaVersion: 1,
      exists: true,
      valid: true,
      state: "ready",
      revision,
      groups: ["Connections", "Identity", "Email", "SMTP", "Schedule", "Newsletter", "Cache", "Custom text card", pickGroup, "Advanced"],
      fields: editorFields,
      issues: {},
      directPlex: { legacyFieldsMissing: false, urlConfigured: true, tokenConfigured: true, runtimeTokenAvailable: false },
    };
  }

  function status() {
    const observedAtUtc = now();
    const next = new Date(Date.now() + 1000 * 60 * 60 * 38);
    return {
      schemaVersion: 1,
      observedAtUtc,
      overall: "healthy",
      platform: profile().label + " (fictional)",
      version: DEMO_VERSION,
      runtime: { manager: "healthy", preview: "ready", scheduler: model.schedule.installed ? "ready" : "not-installed" },
      readiness: { configuration: "ready", privateData: "ready" },
      schedule: {
        supported: true,
        ...model.schedule,
        provider: serviceProfile() ? "embedded-" + profile().runtimeMode : "windows-task-scheduler",
        ...(serviceProfile() ? {} : { probeObservedAtUtc: observedAtUtc }),
        state: serviceProfile() && model.schedule.state === "ready" ? "running" : model.schedule.state,
        nextRunUtc: model.schedule.installed ? next.toISOString() : "",
        nextRunLocal: model.schedule.installed ? next.toISOString() : "",
      },
      delivery: {
        lastAttemptUtc: new Date(Date.now() - 1000 * 60 * 60 * 18).toISOString(),
        lastSuccessUtc: new Date(Date.now() - 1000 * 60 * 60 * 18).toISOString(),
        result: "simulated-accepted",
        evidence: "renderer-result",
        smtpAcceptedCount: 14,
        skippedCount: 2,
        failedCount: 0,
      },
      integrations: { tautulli: "passed", plex: "passed", smtp: "passed" },
      previewCount: previews.length,
      previewSummary: "6 rich local states + index",
    };
  }

  function configView() {
    return {
      exists: true,
      valid: true,
      state: "ready",
      fields: editorFields.filter((item) => item.type !== "rich-document").map((item) => ["secret", "user-email-map", "user-bcc-map"].includes(item.type)
        ? { name: item.name, type: "secret", secret: { configured: true } }
        : { name: item.name, type: item.type, value: item.value }),
    };
  }

  function recordBackup(sourceRevision = revision) {
    backupSequence += 1;
    const backup = {
      id: `demo-backup-${backupSequence}`,
      createdAtUtc: now(),
      sizeBytes: 5000 + backupSequence * 11,
      revision: `${sourceRevision}-snapshot-${backupSequence}`,
    };
    backupList = retainNewest([backup, ...backupList.filter((item) => item.id !== backup.id)], BACKUP_LIMIT);
    return backup;
  }

  function recordDiagnostic(area, outcome, code, summary) {
    diagnosticSequence += 1;
    const event = { schemaVersion: 1, id: `demo-diagnostic-${diagnosticSequence}`, recordedAtUtc: now(), area, outcome, code, summary };
    diagnosticEvents = retainNewest([event, ...diagnosticEvents], DIAGNOSTIC_LIMIT);
    return event;
  }

  function setCacheEnabled(enabled) {
    Object.assign(cacheStatus, enabled ? {
      enabled: true, state: "passed", summary: "Synthetic full deleted-item cache verification passed.",
      manifestState: "primary-valid", backupState: "valid", writability: "passed", integrityState: "verified",
      verification: "full", checkedAtUtc: now(),
    } : {
      enabled: false, state: "skipped", summary: "Deleted-item cache is disabled in the fictional saved configuration.",
      manifestState: "disabled", backupState: "not-applicable", writability: "not-applicable", integrityState: "skipped",
      verification: "full", entryCount: 0, artworkCount: 0, artworkBytes: 0, checkedAtUtc: now(),
    });
    setupStatus.cache = cacheStatus;
    setupStatus.steps.cache = { state: cacheStatus.state, summary: cacheStatus.summary, updatedAtUtc: cacheStatus.checkedAtUtc };
    setupStatus.updatedAtUtc = now();
  }

  function completeCacheVerification() {
    if (!cacheStatus.enabled) return;
    Object.assign(cacheStatus, {
      state: "passed", summary: "Synthetic full deleted-item cache verification passed.",
      manifestState: "primary-valid", backupState: "valid", writability: "passed", integrityState: "verified",
      verification: "full", checkedAtUtc: now(),
    });
    setupStatus.cache = cacheStatus;
    setupStatus.steps.cache = { state: "passed", summary: cacheStatus.summary, updatedAtUtc: cacheStatus.checkedAtUtc };
    setupStatus.updatedAtUtc = now();
  }

  function finishOperationIfReady() {
    if (!model.operation || !["queued", "running", "cancelling"].includes(model.operation.state)) return;
    if (Date.now() - model.operationStartedMS < 900) return;
    const operation = model.operation;
    operation.state = operation.state === "cancelling" ? "cancelled" : "succeeded";
    operation.outcome = operation.state === "cancelled" ? "cancelled" : "succeeded";
    operation.finishedAtUtc = now();
    operation.durationMs = Date.now() - model.operationStartedMS;
    operation.cancellable = false;
    if (operation.type === "preview-all") {
      operation.generatedPreviewIds = operation.state === "succeeded" ? previews.map((item) => item.id) : [];
      if (operation.state === "succeeded") {
        model.previewViewer = model.pendingPreviewViewer;
        for (const preview of previews) preview.modifiedUtc = operation.finishedAtUtc;
      }
      model.pendingPreviewViewer = null;
      setupStatus.steps.previews = operation.state === "succeeded"
        ? { state: "passed", summary: "Six production-faithful newsletter states are available for review.", updatedAtUtc: now() }
        : { state: "skipped", summary: "The fictional local preview operation was cancelled.", updatedAtUtc: now() };
      setupStatus.running = false;
      setupStatus.updatedAtUtc = now();
    }
    if (operation.type === "cache-warm") {
      if (operation.state === "succeeded") completeCacheVerification();
      else {
        Object.assign(cacheStatus, { state: "failed", verification: "full", summary: "Synthetic cache refresh stopped before complete coverage was verified.", checkedAtUtc: now() });
        setupStatus.steps.cache = { state: "failed", summary: cacheStatus.summary, updatedAtUtc: cacheStatus.checkedAtUtc };
      }
      setupStatus.running = false;
      setupStatus.updatedAtUtc = now();
    }
    if (operation.type === "send-test-all") operation.smtpAcceptedCount = 6;
    if (operation.type === "send-welcome") operation.smtpAcceptedCount = 1;
    if (operation.type === "send-all") operation.smtpAcceptedCount = 14;
    model.history = retainNewest([operation, ...model.history.filter((item) => item.id !== operation.id)], OPERATION_HISTORY_LIMIT);
    recordDiagnostic("manager-operation", operation.outcome, "operation-completed", "A fictional Manager operation completed in memory.");
  }

  function startOperation(body, previewViewer = null) {
    const id = `demo-operation-${Date.now()}`;
    model.operationStartedMS = Date.now();
    model.operation = {
      schemaVersion: 1,
      id,
      type: body.type,
      trigger: "gui-preview",
      packageVersion: "GUI Preview",
      state: "running",
      startedAtUtc: now(),
      deliveryScope: body.type === "send-test-all" ? "test-email" : body.type === "send-all" ? "all-eligible" : body.type === "send-welcome" ? "selected-user" : "none",
      generatedPreviewIds: [],
      cancellable: ["preview-all", "cache-warm"].includes(body.type),
    };
    if (body.type === "preview-all") {
      model.pendingPreviewViewer = previewViewer;
      setupStatus.running = true;
      setupStatus.steps.previews = { state: "running", summary: "Generating six fictional local preview states without sending.", updatedAtUtc: now() };
      setupStatus.updatedAtUtc = now();
    }
    if (body.type === "cache-warm") {
      setupStatus.running = true;
      setupStatus.steps.cache = { state: "running", summary: "Refreshing fictional all-included-user cache coverage locally.", updatedAtUtc: now() };
      setupStatus.updatedAtUtc = now();
    }
    return model.operation;
  }

  function finishScheduleIfReady() {
    if (!model.scheduleOperation || !["queued", "running"].includes(model.scheduleOperation.state)) return;
    if (Date.now() - model.scheduleStartedMS < 800) return;
    const action = model.scheduleOperation.action;
    if (action === "install") Object.assign(model.schedule, { installed: true, enabled: true, owned: true, ownership: "verified", state: "ready" });
    if (action === "enable") Object.assign(model.schedule, { installed: true, enabled: true, state: "ready" });
    if (action === "disable") Object.assign(model.schedule, { enabled: false, state: "disabled" });
    if (action === "remove") Object.assign(model.schedule, { installed: false, enabled: false, owned: false, ownership: "not-installed", state: "not-installed" });
    model.scheduleOperation.state = "succeeded";
    model.scheduleOperation.finishedAtUtc = now();
  }

  function startSchedule(action) {
    model.scheduleStartedMS = Date.now();
    model.scheduleOperation = { schemaVersion: 1, id: `demo-schedule-${Date.now()}`, action, state: "running", startedAtUtc: now() };
    return model.scheduleOperation;
  }

  function finishUpdateIfReady() {
    if (!model.updateStartedMS || model.update.installState !== "running") return;
    if (Date.now() - model.updateStartedMS < 900) return;
    const version = model.update.latestStableVersion;
    Object.assign(model.update, {
      observedAtUtc: now(),
      state: "current",
      managerVersion: version,
      applicationVersion: version,
      packageVersion: version,
      imageVersion: model.update.imageVersion ? version : "",
      updateAvailable: false,
      installSupported: false,
      installState: "completed",
      backgroundCheckRecommended: false,
    });
  }

  function json(payload, statusCode = 200) {
    return Promise.resolve(new Response(JSON.stringify(payload), { status: statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }));
  }

  function bodyOf(init) {
    if (!init?.body) return {};
    try { return JSON.parse(init.body); } catch (_) { return {}; }
  }

  // Reuse the preview's fictional server, viewers and bundled artwork. Generate
  // the history only when Reports opens. No activity comes from the browser.
  const reportMedia = [
    { id: "11:1042", title: "The Odyssey", poster: "media/the-odyssey.jpg", critic: 94, audience: 97,
      review: "The long voyage feels most personal in the quiet moments between storms." },
    { id: "13:1020", title: "Spider-Man: Brand New Day", poster: "media/spider-man-brand-new-day.jpg", critic: 89, audience: 98,
      review: "The neighborhood scenes give the action a welcome sense of scale." },
    { id: "11:2071", title: "Hadestown: The Musical", poster: "media/hadestown.jpg", critic: 97, audience: 99,
      review: "The camera finds small exchanges between the singers that a theater audience might miss." },
    { id: "11:2082", title: "Motor City", poster: "media/motor-city.jpg", critic: 62, audience: 66,
      review: "A restless soundtrack carries the chase through the city." },
    { id: "13:9007199254740993", title: "Signal Nine", poster: "" },
    { id: "12:3108", title: "House of the Dragon", poster: "media/house-of-the-dragon.jpg", imdb: 8.3 },
    { id: "12:3210", title: "Ted Lasso", poster: "media/ted-lasso.jpg", imdb: 8.8 },
    { id: "12:3220", title: "Lioness", poster: "media/lioness.jpg", imdb: 8.2 },
    { id: "12:3230", title: "Star Trek: Strange New Worlds", poster: "media/star-trek-strange-new-worlds.jpg", imdb: 8.3 },
  ];
  const reportDevices = [
    ["Family room", "Roku"], ["Living room", "Apple TV"], ["Office", "Chrome"],
    ["Phone", "iOS"], ["Bedroom", "Android TV"], ["Tablet", "iPadOS"],
  ];
  let reportSnapshot;
  function buildReportSnapshot() {
    const included = editorFields.find(field => field.name === "IncludedLibraryIds").value;
    const titles = reportMedia.filter(item => !included.length || included.includes(item.id.split(":")[0]));
    const base = Date.now();
    const today = new Date(base).toISOString().slice(0, 10);
    const midnight = Date.parse(today + "T00:00:00Z");
    let seed = 1348;
    const random = n => Math.floor((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) * n / 4294967296);
    function makePlay(id, start, item, user, duration) {
      const date = new Date(start);
      const library = libraries.find(entry => entry.id === item.id.split(":")[0]);
      const episode = library.mediaType === "show";
      const [player, platform] = user ? reportDevices[random(reportDevices.length)] : ["Unknown", "Unknown"];
      const season = episode ? 1 + random(2) : 0, number = episode ? 1 + random(8) : 0;
      const episodeTitle = ["Pilot", "The Visitor", "Crossroads", "The Storm", "Old Friends", "Overtime", "Homecoming", "Finale"][number-1];
      return {
        id, day: date.toISOString().slice(0, 10), hour: date.getUTCHours(), minute: date.getUTCMinutes(), duration,
        userId: user?.id || "0", user: user?.name || "Unknown", library: library.name,
        type: episode ? "episode" : "movie", mediaId: item.id, mediaTitle: item.title,
        ...(episode ? { season, episode:number, episodeTitle, episodeId:item.id + season + number } : {}),
        title: episode ? item.title + " · S" + season + " E" + number + " · " + episodeTitle : item.title,
        percentComplete: Math.min(100,Math.round(duration/(episode ? 2880 : 6480)*100)),
        player, platform, stream: ["Direct Play", "Direct Play", "Direct Play", "Direct Play", "Direct Stream", "Transcode"][random(6)],
      };
    }
    const plays = [], sessions = [];
    for (let offset = 59; titles.length && offset >= 0; offset--) {
      const start = midnight - offset * 86400000;
      const weekend = [0, 6].includes(new Date(start).getUTCDay());
      const count = (weekend ? 13 : 5) + random(10);
      for (let i = 0; i < count; i++) {
        const item = titles[random(titles.length)];
        const seconds = 480 + random(item.id.startsWith("12:") ? 2400 : 6000);
        const hour = random(3) ? 16 + random(7) : random(24);
        const at = start + (hour * 60 + random(60)) * 60000;
        if (at + seconds * 1000 > base) continue;
        const viewers = item.id === "13:1020" ? 3 : item.id === "11:2071" ? 5 : 8;
        const viewer = random(22) ? users[Math.floor((random(viewers) + random(viewers)) / 2)] : null;
        plays.push(makePlay(String(plays.length + 1), at, item, viewer, seconds));
      }
    }
    for (const [index, duration, progress] of [[0, 7200, 7185], [1, 2700, 630]]) {
      if (!titles.length) break;
      const item = index ? titles.find(title => title.id.startsWith("12:")) || titles.at(-1) : titles[0];
      const details = index
        ? { stream: "Transcode", qualityProfile: "4 Mbps 720p", videoResolution: "720p", videoCodec: "h264", bandwidth: 4300, throttled: true }
        : { stream: "Direct Play", qualityProfile: "Original", videoResolution: "1080p", videoCodec: "hevc", bandwidth: 10700 };
      sessions.push({ ...makePlay("live-" + index, base - progress * 1000, item, users[index], duration), ...details, progress, state: "playing" });
    }
    plays.sort((a, b) => b.day.localeCompare(a.day) || b.hour - a.hour || b.minute - a.minute);
    return { plays, sessions, today, sampledAt: performance.now(), updatedAt: new Date(base - 60000).toISOString() };
  }

  function reportResponse(path, method, body) {
    const empty = { scope: revision, version: "", today: now().slice(0, 10), updatedAt: "", plays: [], unchanged: false };
    const conflict = () => json({ error: { code: "reports-changed", message: "Reload the sample reports." } }, 409);
    if (body.scope && body.scope !== revision) return conflict();
    if (path === "/api/v1/reports/clear" && method === "POST") {
      reportSnapshot = null;
      return json(empty);
    }
    if (path === "/api/v1/reports/media" && method === "POST") {
      const ids = new Set(Array.isArray(body.ids) ? body.ids : []);
      const available = new Set(reportSnapshot?.plays.map(row => row.mediaId));
      const items = reportMedia.filter(item => ids.has(item.id) && available.has(item.id)).map(({ title, review, ...item }) => ({
        ...item, reviews: review ? [{ author: "Sample critic", source: "Fictional review", text: review }] : [],
      }));
      for (const row of reportSnapshot?.plays || []) {
        if (!row.episodeId || !ids.delete(row.episodeId)) continue;
        items.push({id:row.episodeId, imdb:row.episode===5 ? undefined : 7 + row.episode/10});
      }
      return json({ items });
    }
    const refresh = path === "/api/v1/reports/refresh" && method === "POST";
    const activity = path === "/api/v1/reports/activity" && method === "POST";
    if (!refresh && !activity && !(path === "/api/v1/reports" && method === "GET")) {
      return json({ error: { code: "unsupported", message: "Unknown report request." } }, 404);
    }
    const versionOf = snapshot => "demo-" + snapshot.today + "-" + snapshot.plays.length;
    if ((activity || refresh && body.auto) && (!reportSnapshot || body.version !== versionOf(reportSnapshot))) return conflict();
    if (reportSnapshot === undefined || (refresh && !reportSnapshot)) reportSnapshot = buildReportSnapshot();
    if (!reportSnapshot) return json(empty);
    const snapshot = reportSnapshot;
    if (refresh || activity) {
      // Button clicks don't fast-forward the sample player. Only a full
      // refresh imports completed sessions into the recorded history.
      const elapsed = Math.floor((performance.now() - snapshot.sampledAt) / 1000);
      const projected = snapshot.sessions.map(session => ({ ...session, progress: session.progress + elapsed }));
      const sessions = projected.filter(session => session.progress < session.duration);
      if (activity) return json({ scope: revision, version: versionOf(snapshot), liveAvailable: true, sessions });
      snapshot.updatedAt = now();
      snapshot.sampledAt += elapsed * 1000;
      snapshot.sessions = sessions;
      for (const {progress, state, bandwidth, qualityProfile, videoResolution, videoCodec, throttled, ...play} of projected) {
        if (progress >= play.duration) snapshot.plays.unshift({ ...play, percentComplete: 100 });
      }
    }
    const version = versionOf(snapshot);
    const unchanged = refresh && body.version === version;
    return json({ scope: revision, version, today: snapshot.today, updatedAt: snapshot.updatedAt, unchanged,
      ...(!unchanged && { plays: snapshot.plays }), ...(refresh && { liveAvailable: true, sessions: snapshot.sessions }) });
  }

  function previewRecipient(id) {
    const user = users.find((entry) => entry.id === id);
    if (!user || user.archived || user.deleted || user.eligibility === "skipped" || user.legacyRuleExcluded) return null;
    const value = (name) => editorFields.find((field) => field.name === name)?.value;
    if (value("ExcludedUserIds").includes(id)) return null;
    const address = user.needsDeliveryAddress ? String(value("UserEmailOverrides")?.[id] || "").trim().toLowerCase() : "";
    if (address && value("ExcludedEmails").some((entry) => entry.toLowerCase() === address)) return null;
    return { name: user.name, movies: previewWatchedMovies[id] || [] };
  }

  function eligiblePicks(included = editorFields.find(({ name }) => name === "IncludedLibraryIds")?.value || []) {
    return pickAvailable ? (window.TautWeeklyPreviewDemo?.picks || []).filter(({ sectionId }) => included.includes(sectionId)) : [];
  }

  function pickItem(selection, included) {
    if (!selection) return null;
    return eligiblePicks(included).find((item) => Object.entries(pickIdentity(item)).every(([name, value]) => selection[name] === value)) || null;
  }

  function pickLinkKey(query) {
    const base = "http://plex.demo.invalid:32400";
    const metadataKey = (pathname) => pathname.match(/^\/library\/metadata\/(\d+)$/)?.[1];
    try {
      const link = new URL(query, base);
      const web = link.protocol === "https:" && link.hostname === "app.plex.tv" && !link.port;
      if (link.username || link.password || link.origin !== base && !web) return null;
      if (!link.hash) return link.origin === base ? metadataKey(link.pathname) : null;
      const detail = new URL(link.hash.replace(/^#!?/, ""), base);
      if (detail.origin !== base || detail.pathname !== "/server/fictional-plex-server/details") return null;
      const keys = detail.searchParams.getAll("key");
      const ids = detail.searchParams.getAll("ratingKey");
      if (keys.length === 1 && !ids.length) return metadataKey(keys[0]);
      if (ids.length === 1 && !keys.length && /^\d+$/.test(ids[0])) return ids[0];
    } catch (_) { return null; }
    return null;
  }

  function postSavePlan(changed, values) {
    const cacheEnabled = "DeletedItemCacheEnabled" in values
      ? Boolean(values.DeletedItemCacheEnabled)
      : Boolean(editorFields.find((item) => item.name === "DeletedItemCacheEnabled")?.value);
    const plan = { materialChange: changed.length > 0, changedCategories: [], runDiscovery: false, runIntegration: false, runSmtp: false, generatePreviews: false, warmCache: false,
      verifyCache: cacheEnabled, cacheEnabled, retainedDiscovery: true, retainedIntegration: true, retainedSmtp: true, retainedPreviews: true };
    const categories = new Set();
    for (const name of changed) {
      if (["TautulliUrl", "ApiKey"].includes(name)) { categories.add("tautulli"); plan.runDiscovery = true; plan.runIntegration = true; plan.generatePreviews = true; plan.warmCache = plan.cacheEnabled; }
      else if (["PlexServerUrl", "PlexToken"].includes(name)) { categories.add("plex"); plan.runIntegration = true; plan.generatePreviews = true; plan.warmCache = plan.cacheEnabled; }
      else if (name.startsWith("Smtp")) { categories.add("smtp"); plan.runSmtp = true; }
      else if (["PlexWebUrl", "PlexButtonLabel", "ServerLabel", "FooterServerName"].includes(name)) { categories.add("identity"); plan.generatePreviews = true; }
      else if (["FromName", "FromEmail", "ReplyToEmail", "TestEmail"].includes(name)) categories.add("email");
      else if (name.startsWith("Schedule") || name === "ScheduledTaskName") categories.add("schedule");
      else if (name.startsWith("DeletedItemCache")) {
        categories.add("cache");
        plan.warmCache = plan.cacheEnabled;
      }
      else if (name.startsWith("CustomTextCard")) { categories.add("custom-text-card"); plan.generatePreviews = true; }
      else if (name.startsWith("PickOfTheWeek")) { categories.add("pick-of-the-week"); plan.generatePreviews = true; }
      else if (name === "IncludedLibraryIds") { categories.add("libraries"); plan.generatePreviews = true; plan.warmCache = plan.cacheEnabled; }
      else if (["ExcludedUserIds", "ExcludedEmails", "UserEmailOverrides"].includes(name)) { categories.add("recipients"); plan.generatePreviews = true; plan.warmCache = plan.cacheEnabled; }
      else if (["DaysBack", "RecentAccessDays", "WatchedPercent", "MaxMovies", "MaxTv"].includes(name)) { categories.add("newsletter"); plan.generatePreviews = true; plan.warmCache = plan.cacheEnabled; }
      else if (["SendDelaySeconds", "TestSendDelaySeconds"].includes(name)) categories.add("delivery");
      else categories.add("newsletter");
    }
    plan.changedCategories = ["tautulli", "plex", "smtp", "identity", "email", "schedule", "newsletter", "cache", "custom-text-card", "pick-of-the-week", "libraries", "recipients", "delivery"].filter((name) => categories.has(name));
    plan.retainedDiscovery = !plan.runDiscovery;
    plan.retainedIntegration = !plan.runIntegration;
    plan.retainedSmtp = !plan.runSmtp;
    plan.retainedPreviews = !plan.generatePreviews;
    if (categories.size === 1 && categories.has("cache")) {
      plan.confirmationCode = changed.includes("DeletedItemCacheEnabled") ? (values.DeletedItemCacheEnabled ? "cache-enabled" : "cache-disabled") : "cache-updated";
    }
    return plan;
  }

  window.fetch = (input, init = {}) => {
    const raw = typeof input === "string" ? input : input.url;
    const url = new URL(raw, window.location.href);
    const path = url.pathname.replace(/^\/TautWeekly/, "");
    const method = String(init.method || (typeof input !== "string" && input.method) || "GET").toUpperCase();
    const body = bodyOf(init);
    finishOperationIfReady();
    finishScheduleIfReady();
    finishUpdateIfReady();

    if (path === "/api/v1/setup") return json({ paired: true, authenticationRequired: serviceProfile(), pairingRequired: false, ...profile() });
    if (path === "/api/v1/auth/session" || path === "/api/v1/auth/login" || path === "/api/v1/auth/pair") return json({ authenticated: true, csrfToken: "synthetic-demo-token", expiresAtUtc: new Date(Date.now() + 86400000).toISOString() });
    if (path === "/api/v1/auth/logout") return json({ signedOut: true });
    if (path === "/api/v1/auth/access" && method === "GET") return json(access());
    if (path === "/api/v1/auth/access/password") {
      model.lockEnabled = true;
      if (profileName === "windows" && !model.tailscale.enabled)
        Object.assign(model.tailscale, { state: "inactive", passwordRequired: false });
      return json(access());
    }
    if (path === "/api/v1/auth/access/disable") {
      if (serviceProfile()) return json({ error: { code: "authentication-required", message: "This package example requires login." } }, 409);
      if (model.tailscale.enabled || model.tailscale.cleanupRequired)
        return json({ error: { code: "funnel-shutdown-required", message: "The synthetic password lock stayed enabled until Funnel shutdown is verified." } }, 409);
      model.lockEnabled = false;
      Object.assign(model.tailscale, { state: "manager-password-required", passwordRequired: true });
      return json(access());
    }
    if (path === "/api/v1/capabilities") return json({ ...profile(), supportsStartup: !serviceProfile(),
      accessLabel: serviceProfile() ? "Required login (fictional)" : "Optional lock (fictional)",
      scheduleActions: serviceProfile() ? ["enable", "disable"] : ["install", "enable", "disable", "remove"] });
    if (path === "/api/v1/startup") {
      if (method === "PUT" && !serviceProfile()) Object.assign(model.startup, {
        startManager: Boolean(body.startManager), openDashboard: Boolean(body.startManager && body.openDashboard),
        state: body.startManager ? "enabled" : "disabled" });
      return json(model.startup);
    }
    if (path === "/api/v1/remote-access/tailscale" || path === "/api/v1/remote-access/tailscale/verify") {
      if (method === "PUT") {
        if (!['enable', 'disable'].includes(body.operation) || Object.keys(body).some((key) => key !== 'operation'))
          return json({ error: { code: "invalid-operation", message: "Only the synthetic typed Funnel operation is accepted." } }, 400);
        if (body.operation === "enable" && !model.lockEnabled)
          return json({ error: { code: "manager-password-required", message: "Set the synthetic Manager password first." } }, 409);
        const enabled = body.operation === "enable";
        Object.assign(model.tailscale, { enabled, active: false, cleanupRequired: enabled,
          passwordRequired: !model.lockEnabled, state: enabled ? "starting" : "inactive",
          url: enabled ? "https://manager.demo.invalid" : "" });
      } else if (path === "/api/v1/remote-access/tailscale/verify" && method === "POST" && model.tailscale.enabled) {
        Object.assign(model.tailscale, { active: true, state: "active" });
      }
      return json(model.tailscale);
    }
    if (/^\/api\/v1\/config\/secrets\/[^/]+\/reveal$/.test(path) && method === "POST")
      return json({ value: "synthetic-not-a-credential" });
    if (path === "/api/v1/status") return json(status());
    if (path === "/api/v1/reports" || path.startsWith("/api/v1/reports/")) return reportResponse(path, method, body);
    if (path === "/api/v1/pick/search" && method === "POST") {
      const query = String(body.q || "").trim();
      if (!query) return json({ items: [] });
      const isLink = query.includes("://") || query.startsWith("/");
      const key = isLink ? pickLinkKey(query) : query;
      const ratingKey = key === "3110" ? "3108" : key;
      const items = eligiblePicks().filter((item) => item.ratingKey === ratingKey || !isLink && item.title.toLowerCase().includes(query.toLowerCase()));
      return json({ items });
    }
    if (path === "/api/v1/pick/selection" && method === "GET") {
      return json({ item: pickItem(editorFields.find(({ name }) => name === "PickOfTheWeekSelection")?.value) });
    }
    if (path === "/api/v1/config") {
      if (method === "PUT") {
        const values = { ...body.values };
        const currentValue = (name) => Object.hasOwn(values, name) ? values[name] : editorFields.find((item) => item.name === name)?.value;
        const fields = {};
        if (currentValue("CustomTextCardEnabled") && !String(currentValue("CustomTextCardBody") || "").trim()) {
          fields.CustomTextCardBody = "Card body text is required when the custom text card is enabled.";
        }
        if (!/^#[0-9a-f]{6}$/i.test(String(currentValue("CustomTextCardBorderColor") || ""))) {
          fields.CustomTextCardBorderColor = "Choose a six-digit hexadecimal color.";
        }
        const opacity = Number(currentValue("CustomTextCardBorderOpacity"));
        if (!Number.isInteger(opacity) || opacity < 0 || opacity > 100) {
          fields.CustomTextCardBorderOpacity = "Enter a value from 0 through 100.";
        }
        if (!TITLE_GIF_IDS.has(String(currentValue("CustomTextCardTitleGif") || "none"))) {
          fields.CustomTextCardTitleGif = "Choose one of the bundled synthetic title GIFs.";
        }
        if (Object.hasOwn(values, "PickOfTheWeekStackedBorderColor")) {
          const submitted = values.PickOfTheWeekStackedBorderColor;
          const color = typeof submitted === "string" ? submitted.trim() : null;
          if (color === null || (color && !/^#[0-9a-f]{6}$/i.test(color))) {
            fields.PickOfTheWeekStackedBorderColor = "Choose a six-digit hexadecimal color.";
          } else {
            values.PickOfTheWeekStackedBorderColor = color || defaultPickBorderColor;
          }
        }
        const selection = currentValue("PickOfTheWeekSelection");
        const savedSelection = editorFields.find(({ name }) => name === "PickOfTheWeekSelection")?.value;
        if (currentValue("PickOfTheWeekEnabled") && !selection) {
          fields.PickOfTheWeekSelection = "Choose a Plex title from the search results.";
        } else if (selection && JSON.stringify(selection) !== JSON.stringify(savedSelection) && !pickItem(selection, currentValue("IncludedLibraryIds"))) {
          fields.PickOfTheWeekSelection = "Choose a currently available title in the saved Plex server and newsletter libraries.";
        }
        if (Object.keys(fields).length) {
          return json({ error: { code: "configuration-invalid", message: "The fictional configuration needs attention.", fields } }, 400);
        }
        const changedValues = Object.entries(values).filter(([name, value]) => {
          const target = editorFields.find((item) => item.name === name);
          return target && JSON.stringify(target.value) !== JSON.stringify(value);
        }).map(([name]) => name);
        const changedSecrets = Object.entries(body.secrets || {}).filter(([, change]) => change?.action && change.action !== "preserve").map(([name]) => name);
        const changed = [...new Set([...changedValues, ...changedSecrets])];
        const plan = postSavePlan(changed, values);
        if (plan.materialChange) {
          reportSnapshot = null;
          delete discovery.primaryRecipientCount;
          recordBackup(revision);
          recordDiagnostic("configuration", "passed", "config-saved", "Synthetic configuration validation completed.");
        }
        for (const [name, value] of Object.entries(values)) {
          const target = editorFields.find((item) => item.name === name);
          if (target) target.value = value;
        }
        setCacheEnabled(Boolean(editorFields.find((item) => item.name === "DeletedItemCacheEnabled")?.value));
        if (plan.warmCache) setupStatus.steps.cache = { state: "running", summary: "Preparing the independent fictional cache refresh.", updatedAtUtc: now() };
        return json({ saved: plan.materialChange, backup: plan.materialChange ? "synthetic-demo-backup" : "", editor: editor(), postSave: plan });
      }
      return json(configView());
    }
    if (path === "/api/v1/config/household-primary") {
      const id = String(body.userId || "");
      const fallback = editorFields.find((item) => item.name === "UserEmailOverrides")?.value?.[id];
      return json({ userId: id, address: fallback || "primary@example.org", source: fallback ? "fallback" : "native" });
    }
    if (path === "/api/v1/config/editor") return json(editor());
    if (path === "/api/v1/config/status" || path === "/api/v1/config/status/previews/skipped") return json(setupStatus);
    if (path === "/api/v1/config/backups") return json({ backups: retainNewest(backupList, BACKUP_LIMIT), maximumEntries: BACKUP_LIMIT, retentionPolicy: "newest-first-fifo" });
    if (/^\/api\/v1\/config\/backups\/[^/]+\/restore$/.test(path)) {
      const sourceId = decodeURIComponent(path.split("/").at(-2));
      const safetyBackup = recordBackup(revision);
      recordDiagnostic("configuration", "passed", "backup-restored", "A fictional configuration backup was restored in memory.");
      return json({ restored: true, sourceId, safetyBackup: safetyBackup.id, editor: editor() });
    }
    if (/^\/api\/v1\/config\/backups\/[^/]+$/.test(path) && method === "DELETE") {
      const id = decodeURIComponent(path.split("/").at(-1));
      backupList = backupList.filter((backup) => backup.id !== id);
      return json({ deleted: true, id });
    }
    if (/^\/api\/v1\/config\/secrets\/[^/]+\/reveal$/.test(path)) return json({ name: decodeURIComponent(path.split("/").at(-2)), value: "FICTIONAL-DEMO-VALUE" });
    if (path === "/api/v1/checks/integrations") return json(integration);
    if (path === "/api/v1/checks/smtp-network") return json(smtp);
    if (path === "/api/v1/checks/deleted-item-cache") {
      completeCacheVerification();
      setupStatus.running = false;
      return json(cacheStatus);
    }
    if (path === "/api/v1/discovery/tautulli") {
      if (method === "POST") {
        const excluded = new Set(editorFields.find((item) => item.name === "ExcludedUserIds")?.value || []);
        const overrides = editorFields.find((item) => item.name === "UserEmailOverrides")?.value || {};
        discovery.primaryRecipientCount = users.filter((user) => !user.archived && !user.deleted && !excluded.has(user.id) && (user.eligibility === "eligible" || user.needsDeliveryAddress && overrides[user.id])).length;
        discovery.completedAtUtc = now();
      }
      return json(method === "POST" ? discovery : { last: discovery });
    }
    if (path === "/api/v1/previews") return json({ previews });
    if (path === "/api/v1/operations" && method === "POST") {
      if (body.type !== "preview-all") return json(startOperation(body), 202);
      if (body.expectedRevision !== revision) {
        return json({ error: { code: "configuration-conflict", message: "Refresh the saved configuration before generating previews." } }, 409);
      }
      if (["queued", "running", "cancelling"].includes(model.operation?.state)) {
        return json({ error: { code: "operation-busy", message: "Wait for the active operation to finish." } }, 409);
      }
      const viewer = previewRecipient(body.userId);
      if (body.confirmNoSend !== true || !viewer) {
        return json({ error: { code: "invalid-operation", message: "Choose an included user and confirm that no email will be sent." } }, 400);
      }
      return json(startOperation(body, viewer), 202);
    }
    if (path === "/api/v1/operations/current") return json({ current: model.operation });
    if (/^\/api\/v1\/operations\/[^/]+\/cancel$/.test(path)) { if (model.operation) model.operation.state = "cancelling"; return json(model.operation); }
    if (/^\/api\/v1\/operations\/[^/]+$/.test(path)) return json(model.operation);
    if (path === "/api/v1/history") return json({ operations: retainNewest(model.history, OPERATION_HISTORY_LIMIT), maximumEntries: OPERATION_HISTORY_LIMIT, retentionPolicy: "count-only-fifo" });
    if (path === "/api/v1/schedule/operation") return json({ current: model.scheduleOperation });
    if (/^\/api\/v1\/schedule\/(install|enable|disable|remove)$/.test(path) && method === "POST") return json(startSchedule(path.split("/").at(-1)), 202);
    if (path === "/api/v1/updates" && method === "GET") return json({ ...model.update, observedAtUtc: now() });
    if (path === "/api/v1/updates/check" && method === "POST") {
      const nextAllowed = model.update.nextCheckAllowedAtUtc ? new Date(model.update.nextCheckAllowedAtUtc).getTime() : 0;
      if (nextAllowed > Date.now()) return json({ error: { code: "check-backoff", message: "The synthetic result is still fresh; another check is temporarily unnecessary." } }, 429);
      model.update.checkInProgress = true;
      return new Promise((resolve) => setTimeout(() => {
        const completedAt = new Date();
        Object.assign(model.update, {
          state: model.update.applicationVersion === DEMO_VERSION ? "current" : "update-available",
          latestStableVersion: DEMO_VERSION,
          updateAvailable: model.update.applicationVersion !== DEMO_VERSION,
          installSupported: !serviceProfile() && model.update.applicationVersion !== DEMO_VERSION,
          checkInProgress: false,
          backgroundCheckRecommended: false,
          lastSuccessfulCheckUtc: completedAt.toISOString(),
          nextCheckAllowedAtUtc: new Date(completedAt.getTime() + 5 * 60 * 1000).toISOString(),
          observedAtUtc: completedAt.toISOString(),
        });
        resolve(json(model.update));
      }, 450));
    }
    if (path === "/api/v1/updates/install" && method === "POST") {
      if (serviceProfile() || !model.update.updateAvailable)
        return json({ error: { code: "install-unavailable", message: "No simulated browser-owned install is available." } }, 409);
      model.updateStartedMS = Date.now();
      model.update.installState = "running";
      model.update.observedAtUtc = now();
      return json(model.update, 202);
    }
    if (path === "/api/v1/about") return json({ version: DEMO_VERSION, packageVersion: DEMO_VERSION });
    if (path === "/api/v1/diagnostics") return json({ events: retainNewest(diagnosticEvents, DIAGNOSTIC_LIMIT), maximumEntries: DIAGNOSTIC_LIMIT, retentionPolicy: "count-only-fifo" });
    return json({ error: { code: "demo-route-unavailable", message: "This action is outside the synthetic GUI preview." } }, 404);
  };

  function newsletterFrame(title, eyebrow, accent, quiet = false) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
      :root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#090a0a;color:#f7f4ed;font:15px/1.55 Arial,sans-serif}.mail{max-width:760px;margin:auto;padding:46px 28px 80px}.brand{color:#ffb000;font-weight:900;letter-spacing:.18em}.hero{margin:26px 0;padding:28px;border:1px solid #7a5700;border-radius:18px;background:linear-gradient(135deg,#251d09,#121313 55%)}h1{font-size:42px;line-height:1;margin:8px 0 12px}h2{font-size:26px;margin:34px 0 12px}.meta{color:#a8b1b6}.shelf{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.poster{min-height:225px;border-radius:14px;padding:18px;display:flex;align-items:flex-end;background:linear-gradient(160deg,${accent},#181919 72%);border:1px solid #333}.poster strong{font-size:18px}.badge{display:inline-block;color:#ffb000;font-weight:800;text-transform:uppercase;letter-spacing:.12em}.quiet{padding:36px;text-align:center;border:1px solid #333;border-radius:18px;background:#131414}@media(max-width:620px){.mail{padding:28px 16px}.shelf{grid-template-columns:1fr 1fr}h1{font-size:34px}}
    </style></head><body><main class="mail"><div class="brand">STARLIGHT CINEMA</div><section class="hero"><span class="badge">${eyebrow}</span><h1>${title}</h1><p class="meta">A fictional TautWeekly email state for GUI demonstration only.</p></section>${quiet ? `<div class="quiet"><div style="font-size:42px">🍿</div><h2>A quiet week can still feel polished.</h2><p>No qualifying new releases were found in this synthetic state.</p></div>` : `<h2>Fresh this week</h2><div class="shelf"><div class="poster"><strong>Orbit House</strong></div><div class="poster" style="background:linear-gradient(160deg,#48336d,#181919 72%)"><strong>Neon Harbor</strong></div><div class="poster" style="background:linear-gradient(160deg,#194e4a,#181919 72%)"><strong>Paper Moons</strong></div></div>`}<p class="meta" style="margin-top:38px">All names, titles, counts, and events on this page are fictional.</p></main></body></html>`;
  }

  window.TautWeeklyPreviewDemo = {
    html(id) {
      if (id === "demo-index") {
        const links = previewDefinitions.slice(1).map(([, name], index) => `<article><div><strong>${previewLabels[index + 1]}</strong><small>Synthetic newsletter scenario</small></div><a href="${name}.html">Open preview</a></article>`).join("");
        return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#090a0a;color:#f7f4ed;font:15px Arial,sans-serif}.wrap{max-width:820px;margin:auto;padding:42px 26px}span{color:#ffb000;font-weight:900;letter-spacing:.15em}h1{font-size:42px;margin:10px 0}p,small{color:#9aa4aa}article{display:flex;align-items:center;justify-content:space-between;gap:18px;margin:12px 0;padding:20px;border:1px solid #303333;border-radius:14px;background:#141515}article strong,article small{display:block}a{padding:12px 16px;border-radius:10px;background:#f0a900;color:#090a0a;font-weight:900;text-decoration:none}@media(max-width:580px){article{align-items:flex-start;flex-direction:column}h1{font-size:34px}}</style></head><body><main class="wrap"><span>TAUTWEEKLY GUI PREVIEW</span><h1>Six fictional email states.</h1><p>Choose any scenario. Links stay inside this preview frame and never open a service or a new window.</p>${links}</main></body></html>`;
      }
      const index = previewDefinitions.findIndex(([previewID]) => previewID === id);
      const label = previewLabels[Math.max(1, index)] || "Newsletter Preview";
      return newsletterFrame(label, index === 1 ? "Welcome aboard" : index === 6 ? "Readiness note" : "Weekly Plex drop", index === 6 ? "#6d352f" : "#70520d", index === 5);
    },
  };
})();
