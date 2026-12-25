import AppKit
import Combine
import Foundation
import ServiceManagement

@MainActor
public final class TrackerStore: ObservableObject {
    @Published public private(set) var summary: WidgetSummary?
    @Published public private(set) var connectionStatus: ConnectionStatus = .idle
    @Published public private(set) var lastUpdatedAt: Date?
    @Published public private(set) var now: Date = Date()
    @Published public var activeTab: PulseTab = .breakouts
    @Published public var showingSettings: Bool = false
    @Published public var isPinned: Bool = false

    // Preferences
    @Published public var appearanceMode: AppearanceMode {
        didSet { UserDefaults.standard.set(appearanceMode.rawValue, forKey: Keys.appearanceMode) }
    }
    @Published public var globalHotkeyEnabled: Bool {
        didSet { UserDefaults.standard.set(globalHotkeyEnabled, forKey: Keys.globalHotkey) }
    }
    @Published public var serverUrl: String {
        didSet {
            UserDefaults.standard.set(serverUrl, forKey: Keys.serverUrl)
            currentEtag = nil
        }
    }
    @Published public var apiKey: String {
        didSet {
            keychain.saveApiKey(apiKey)
            currentEtag = nil
        }
    }
    @Published public var menuBarStyle: MenuBarStyle {
        didSet { UserDefaults.standard.set(menuBarStyle.rawValue, forKey: Keys.menuBarStyle) }
    }
    @Published public var extraStat: ExtraTickerStat {
        didSet { UserDefaults.standard.set(extraStat.rawValue, forKey: Keys.extraStat) }
    }
    @Published public var timezoneOption: TimezoneOption {
        didSet {
            UserDefaults.standard.set(timezoneOption.rawValue, forKey: Keys.timezone)
            currentEtag = nil
            Task { await refreshNow(force: true) }
        }
    }
    @Published public var use24Hour: Bool {
        didSet { UserDefaults.standard.set(use24Hour, forKey: Keys.use24Hour) }
    }
    @Published public var dayMode: DayModeOption {
        didSet {
            UserDefaults.standard.set(dayMode.rawValue, forKey: Keys.dayMode)
            currentEtag = nil
            Task { await refreshNow(force: true) }
        }
    }
    @Published public var strategy: StrategyOption {
        didSet {
            UserDefaults.standard.set(strategy.rawValue, forKey: Keys.strategy)
            currentEtag = nil
            Task { await refreshNow(force: true) }
        }
    }
    @Published public var pollInterval: PollIntervalOption {
        didSet {
            UserDefaults.standard.set(pollInterval.rawValue, forKey: Keys.pollInterval)
            restartPollTimer()
        }
    }
    @Published public var alertsEnabled: Bool {
        didSet {
            UserDefaults.standard.set(alertsEnabled, forKey: Keys.alertsEnabled)
            if alertsEnabled {
                Task { _ = await alertManager.requestAuthorizationIfNeeded() }
            }
        }
    }
    @Published public var alertScoreThreshold: Int {
        didSet { UserDefaults.standard.set(alertScoreThreshold, forKey: Keys.alertThreshold) }
    }
    @Published public var preWindowAlertsEnabled: Bool {
        didSet { UserDefaults.standard.set(preWindowAlertsEnabled, forKey: Keys.preWindowAlerts) }
    }
    @Published public var alertSoundEnabled: Bool {
        didSet { UserDefaults.standard.set(alertSoundEnabled, forKey: Keys.alertSound) }
    }
    @Published public var launchAtLogin: Bool {
        didSet { updateLaunchAtLogin(launchAtLogin) }
    }
    @Published public var snoozedUntil: Date? {
        didSet {
            if let snoozedUntil {
                UserDefaults.standard.set(snoozedUntil.timeIntervalSince1970, forKey: Keys.snoozedUntil)
            } else {
                UserDefaults.standard.removeObject(forKey: Keys.snoozedUntil)
            }
        }
    }
    @Published public var highlightedHourLocal: Int? = nil

    public var isSnoozed: Bool {
        if let snoozedUntil, snoozedUntil > now { return true }
        return false
    }

    public func snooze1Hour() {
        snoozedUntil = Date().addingTimeInterval(3600)
    }

    public func unmuteAlerts() {
        snoozedUntil = nil
        alertsEnabled = true
    }

    public func highlightPeakHour() {
        guard let peakH = summary?.hourlyShape?.peakHourLocal else { return }
        highlightedHourLocal = peakH
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) { [weak self] in
            if self?.highlightedHourLocal == peakH {
                self?.highlightedHourLocal = nil
            }
        }
    }

    private enum Keys {
        static let serverUrl = "plt_server_url"
        static let menuBarStyle = "plt_menubar_style"
        static let extraStat = "plt_extra_stat"
        static let timezone = "plt_timezone"
        static let use24Hour = "plt_use_24h"
        static let dayMode = "plt_day_mode"
        static let strategy = "plt_strategy"
        static let pollInterval = "plt_poll_interval"
        static let alertsEnabled = "plt_alerts_enabled"
        static let alertThreshold = "plt_alert_threshold"
        static let preWindowAlerts = "plt_pre_window_alerts"
        static let alertSound = "plt_alert_sound"
        static let appearanceMode = "plt_appearance"
        static let globalHotkey = "plt_global_hotkey"
        static let snoozedUntil = "plt_snoozed_until"
    }

    private let apiClient = APIClient()
    private let keychain = KeychainStore()
    private let alertManager = AlertManager()

    private var currentEtag: String?
    private var pollTimer: Timer?
    private var tickTimer: Timer?
    private var isSleeping: Bool = false
    private var isFetching: Bool = false
    private var sleepObserver: NSObjectProtocol?
    private var wakeObserver: NSObjectProtocol?

    public init() {
        let ud = UserDefaults.standard
        let savedServerUrl = ud.string(forKey: Keys.serverUrl)
        if let savedServerUrl, !savedServerUrl.isEmpty, !Self.isLegacyServerUrl(savedServerUrl) {
            self.serverUrl = savedServerUrl
        } else {
            self.serverUrl = AppConfig.defaultServerUrl
            if let savedServerUrl, Self.isLegacyServerUrl(savedServerUrl) {
                ud.set(AppConfig.defaultServerUrl, forKey: Keys.serverUrl)
            }
        }
        let keychainKey = KeychainStore().readApiKey()
        self.apiKey = !keychainKey.isEmpty ? keychainKey : AppConfig.buildWidgetApiKey
        self.appearanceMode = AppearanceMode(rawValue: ud.string(forKey: Keys.appearanceMode) ?? "") ?? .system
        self.globalHotkeyEnabled = ud.object(forKey: Keys.globalHotkey) as? Bool ?? true
        self.menuBarStyle = MenuBarStyle(fromSaved: ud.string(forKey: Keys.menuBarStyle) ?? "")
        self.extraStat = ExtraTickerStat(rawValue: ud.string(forKey: Keys.extraStat) ?? "") ?? .none
        self.timezoneOption = TimezoneOption(rawValue: ud.string(forKey: Keys.timezone) ?? "") ?? .systemLocal
        self.use24Hour = ud.bool(forKey: Keys.use24Hour)
        self.dayMode = DayModeOption(rawValue: ud.string(forKey: Keys.dayMode) ?? "") ?? .allDays
        self.strategy = StrategyOption(rawValue: ud.string(forKey: Keys.strategy) ?? "") ?? .balanced
        self.pollInterval = PollIntervalOption(rawValue: ud.integer(forKey: Keys.pollInterval)) ?? .sec30
        self.alertsEnabled = ud.bool(forKey: Keys.alertsEnabled)
        let savedThresh = ud.integer(forKey: Keys.alertThreshold)
        self.alertScoreThreshold = savedThresh >= 50 ? savedThresh : 65
        self.preWindowAlertsEnabled = ud.object(forKey: Keys.preWindowAlerts) as? Bool ?? true
        self.alertSoundEnabled = ud.object(forKey: Keys.alertSound) as? Bool ?? true
        let savedSnooze = ud.double(forKey: Keys.snoozedUntil)
        self.snoozedUntil = savedSnooze > Date().timeIntervalSince1970 ? Date(timeIntervalSince1970: savedSnooze) : nil
        if Bundle.main.bundleIdentifier != nil {
            self.launchAtLogin = SMAppService.mainApp.status == .enabled
        } else {
            self.launchAtLogin = false
        }
    }

    public func start() {
        setupSleepWakeObservers()
        startTickTimer()
        restartPollTimer()
        Task { await refreshNow(force: true) }
    }

    public func stop() {
        pollTimer?.invalidate()
        pollTimer = nil
        tickTimer?.invalidate()
        tickTimer = nil
        if let sleepObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(sleepObserver)
        }
        if let wakeObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver)
        }
    }

    public func refreshNow(force: Bool = false) async {
        guard !isSleeping, !isFetching else { return }
        isFetching = true
        if summary == nil {
            connectionStatus = .loading
        }
        defer { isFetching = false }

        let res = await apiClient.fetchWidgetSummary(
            serverUrl: serverUrl,
            apiKey: apiKey,
            tz: timezoneOption.ianaIdentifier,
            dayMode: dayMode,
            strategy: strategy,
            etag: force ? nil : currentEtag
        )

        switch res {
        case .success(let newSummary, let newEtag):
            self.summary = newSummary
            self.currentEtag = newEtag
            self.connectionStatus = .connected
            self.lastUpdatedAt = Date()
            await alertManager.processSummary(
                newSummary,
                alertsEnabled: alertsEnabled && !isSnoozed,
                scoreThreshold: alertScoreThreshold,
                preWindowEnabled: preWindowAlertsEnabled,
                soundEnabled: alertSoundEnabled
            )
        case .notModified:
            self.connectionStatus = .connected
            self.lastUpdatedAt = Date()
            if let summary {
                await alertManager.processSummary(
                    summary,
                    alertsEnabled: alertsEnabled && !isSnoozed,
                    scoreThreshold: alertScoreThreshold,
                    preWindowEnabled: preWindowAlertsEnabled,
                    soundEnabled: alertSoundEnabled
                )
            }
        case .unauthorized:
            self.connectionStatus = .unauthorized
        case .rateLimited(let retrySec):
            self.connectionStatus = .rateLimited(retryAfterSec: retrySec)
        case .offline(let reason):
            self.connectionStatus = .offline(reason)
        }
    }

    public func testConnection(candidateUrl: String, candidateKey: String) async -> ConnectionTestResult {
        await apiClient.testConnection(serverUrl: candidateUrl, apiKey: candidateKey)
    }

    public var menuBarPresentation: MenuBarPresentation {
        MenuBarFormatter.build(
            summary: summary,
            connectionStatus: connectionStatus,
            style: menuBarStyle,
            extraStat: extraStat,
            now: now
        )
    }

    public func liveNextWindowSeconds() -> (isActive: Bool, seconds: Int)? {
        guard let nextUp = summary?.windows.nextUp else { return nil }
        let isActive = nextUp.state == "active"
        if isActive {
            if let end = Formatters.parseISO(nextUp.endsAt) {
                return (true, max(0, Int(end.timeIntervalSince(now))))
            }
            return (true, max(0, (nextUp.minutesRemaining ?? 0) * 60))
        }
        if let start = Formatters.parseISO(nextUp.startsAt) {
            return (false, max(0, Int(start.timeIntervalSince(now))))
        }
        return (false, max(0, (nextUp.minutesUntilStart ?? 0) * 60))
    }

    public func livePeakWindowSeconds() -> Int? {
        guard let peak = summary?.windows.peakToday else { return nil }
        if let start = Formatters.parseISO(peak.startsAt) {
            return max(0, Int(start.timeIntervalSince(now)))
        }
        return peak.minutesUntilStart.map { max(0, $0 * 60) }
    }

    private static func isLegacyServerUrl(_ url: String) -> Bool {
        url.contains("pumplive.fly.dev") || url.contains("140-245-219-123.sslip.io")
    }

    public func openDashboard() {
        let rawDashboard = summary?.dashboardUrl
        let urlStr: String
        if let rawDashboard, !rawDashboard.isEmpty, !Self.isLegacyServerUrl(rawDashboard) {
            urlStr = rawDashboard
        } else {
            urlStr = serverUrl.hasSuffix("/") ? serverUrl : "\(serverUrl)/"
        }
        if let url = URL(string: urlStr) {
            NSWorkspace.shared.open(url)
        }
    }

    public func openCoin(_ mint: String) {
        if let url = URL(string: "https://pump.fun/coin/\(mint)") {
            NSWorkspace.shared.open(url)
        }
    }

    public func copyMint(_ mint: String) {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(mint, forType: .string)
    }

    public func toggleDayMode() {
        dayMode = (dayMode == .allDays) ? .dayAware : .allDays
    }

    private func startTickTimer() {
        tickTimer?.invalidate()
        tickTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.now = Date()
            }
        }
    }

    private func restartPollTimer() {
        pollTimer?.invalidate()
        guard !isSleeping else { return }
        let interval = TimeInterval(pollInterval.rawValue)
        pollTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.refreshNow(force: false)
            }
        }
    }

    private func setupSleepWakeObservers() {
        let nc = NSWorkspace.shared.notificationCenter
        sleepObserver = nc.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.isSleeping = true
                self?.pollTimer?.invalidate()
                self?.pollTimer = nil
            }
        }
        wakeObserver = nc.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.isSleeping = false
                self.now = Date()
                self.restartPollTimer()
                await self.refreshNow(force: true)
            }
        }
    }

    private func updateLaunchAtLogin(_ enabled: Bool) {
        guard Bundle.main.bundleIdentifier != nil else { return }
        do {
            if enabled {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
        } catch {
            // Silently ignore if not signed/bundled
        }
    }
}
