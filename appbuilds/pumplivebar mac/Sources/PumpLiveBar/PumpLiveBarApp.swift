import AppKit
import Carbon.HIToolbox
import Combine
import SwiftUI

@main
struct PumpLiveBarMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        app.run()
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var popover: NSPopover!
    private var floatingPanel: NSPanel?
    private let store = TrackerStore()
    private var cancellables = Set<AnyCancellable>()
    private var lastAppliedPresentation: MenuBarPresentation?
    private var eventMonitor: Any?
    private var localKeyMonitor: Any?
    private var hotKeyRef: EventHotKeyRef?
    private var eventHandlerRef: EventHandlerRef?

    private static weak var sharedInstance: AppDelegate?

    func applicationDidFinishLaunching(_ notification: Notification) {
        AppDelegate.sharedInstance = self

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            (button.cell as? NSButtonCell)?.highlightsBy = []
            button.target = self
            button.action = #selector(handleStatusBarClick(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
            MenuBarStatusRenderer.apply(store.menuBarPresentation, to: statusItem)
        }

        popover = NSPopover()
        popover.behavior = .transient
        popover.animates = true
        let hosting = NSHostingController(rootView: PopoverRootView(store: store))
        hosting.sizingOptions = [.preferredContentSize]
        popover.contentViewController = hosting
        applyAppearance(store.appearanceMode)

        store.objectWillChange
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let next = self.store.menuBarPresentation
                    if next != self.lastAppliedPresentation {
                        self.lastAppliedPresentation = next
                        MenuBarStatusRenderer.apply(next, to: self.statusItem)
                    }
                }
            }
            .store(in: &cancellables)

        store.$isPinned
            .dropFirst()
            .receive(on: RunLoop.main)
            .sink { [weak self] pinned in
                self?.handlePinStateChanged(pinned)
            }
            .store(in: &cancellables)

        store.$appearanceMode
            .receive(on: RunLoop.main)
            .sink { [weak self] mode in
                self?.applyAppearance(mode)
            }
            .store(in: &cancellables)

        store.$globalHotkeyEnabled
            .receive(on: RunLoop.main)
            .sink { [weak self] enabled in
                if enabled {
                    self?.registerGlobalHotkey()
                } else {
                    self?.unregisterGlobalHotkey()
                }
            }
            .store(in: &cancellables)

        store.start()
    }

    func applicationWillTerminate(_ notification: Notification) {
        store.stop()
        removeMonitors()
        unregisterGlobalHotkey()
    }

    @objc private func handleStatusBarClick(_ sender: NSStatusBarButton) {
        guard let event = NSApp.currentEvent else {
            toggleFromStatusBar(sender)
            return
        }
        if event.type == .rightMouseUp {
            showContextMenu(sender)
        } else {
            toggleFromStatusBar(sender)
        }
    }

    private func toggleFromStatusBar(_ sender: NSStatusBarButton) {
        if store.isPinned {
            if let panel = floatingPanel, panel.isVisible {
                panel.orderOut(nil)
            } else {
                showFloatingPanel()
            }
            return
        }

        if popover.isShown {
            closePopover()
        } else {
            showPopover(sender)
        }
    }

    private func showPopover(_ sender: NSStatusBarButton) {
        popover.show(relativeTo: sender.bounds, of: sender, preferredEdge: .minY)
        NSApp.activate(ignoringOtherApps: true)
        removeMonitors()
        eventMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if !self.store.isPinned, self.popover.isShown {
                    self.closePopover()
                }
            }
        }
    }

    private func closePopover() {
        popover.performClose(nil)
        removeMonitors()
    }

    private func handlePinStateChanged(_ pinned: Bool) {
        if pinned {
            if popover.isShown {
                closePopover()
            }
            showFloatingPanel()
        } else {
            floatingPanel?.orderOut(nil)
            removeMonitors()
        }
    }

    private func showFloatingPanel() {
        let panel: NSPanel
        if let existing = floatingPanel {
            panel = existing
        } else {
            let created = NSPanel(
                contentRect: NSRect(x: 0, y: 0, width: 368, height: 520),
                styleMask: [.nonactivatingPanel, .borderless, .fullSizeContentView],
                backing: .buffered,
                defer: false
            )
            created.isFloatingPanel = true
            created.level = .floating
            created.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            created.isMovableByWindowBackground = true
            created.backgroundColor = .clear
            created.isOpaque = false
            created.hasShadow = true

            let host = NSHostingController(rootView: PopoverRootView(store: store))
            host.view.wantsLayer = true
            host.view.layer?.cornerRadius = 12
            host.view.layer?.masksToBounds = true
            created.contentViewController = host

            // Position near status item if available
            if let btn = statusItem.button, let win = btn.window {
                let btnFrame = win.convertToScreen(btn.convert(btn.bounds, to: nil))
                let origin = NSPoint(x: max(12, btnFrame.midX - 184), y: max(12, btnFrame.minY - 535))
                created.setFrameOrigin(origin)
            } else {
                created.center()
            }

            floatingPanel = created
            panel = created
        }

        applyAppearance(store.appearanceMode)
        panel.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        removeMonitors()
        localKeyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.keyCode == 53 { // Esc key
                Task { @MainActor [weak self] in
                    self?.store.isPinned = false
                }
                return nil
            }
            return event
        }
    }

    private func removeMonitors() {
        if let eventMonitor {
            NSEvent.removeMonitor(eventMonitor)
            self.eventMonitor = nil
        }
        if let localKeyMonitor {
            NSEvent.removeMonitor(localKeyMonitor)
            self.localKeyMonitor = nil
        }
    }

    private func applyAppearance(_ mode: AppearanceMode) {
        let nsAppearance: NSAppearance? = {
            switch mode {
            case .system: return nil
            case .dark: return NSAppearance(named: .darkAqua)
            case .light: return NSAppearance(named: .aqua)
            }
        }()
        popover?.appearance = nsAppearance
        floatingPanel?.appearance = nsAppearance
    }

    private func showContextMenu(_ sender: NSStatusBarButton) {
        let menu = NSMenu()
        menu.addItem(withTitle: "Refresh Now", action: #selector(menuRefresh), keyEquivalent: "r")
        menu.addItem(withTitle: store.isPinned ? "Unpin Window" : "Pin Window", action: #selector(menuTogglePin), keyEquivalent: "p")
        let nextDayModeTitle = store.dayMode == .allDays ? "Switch to Day-Aware" : "Switch to All-Days"
        menu.addItem(withTitle: nextDayModeTitle, action: #selector(menuToggleDayMode), keyEquivalent: "d")
        menu.addItem(withTitle: "Open PumpLive Web", action: #selector(menuOpenWeb), keyEquivalent: "o")
        menu.addItem(NSMenuItem.separator())
        menu.addItem(withTitle: "Settings…", action: #selector(menuOpenSettings), keyEquivalent: ",")
        menu.addItem(withTitle: "Quit PumpLiveBar", action: #selector(menuQuit), keyEquivalent: "q")
        statusItem.menu = menu
        sender.performClick(nil)
        statusItem.menu = nil
    }

    @objc private func menuRefresh() {
        Task { await store.refreshNow(force: true) }
    }

    @objc private func menuTogglePin() {
        store.isPinned.toggle()
    }

    @objc private func menuToggleDayMode() {
        store.toggleDayMode()
    }

    @objc private func menuOpenWeb() {
        store.openDashboard()
    }

    @objc private func menuOpenSettings() {
        store.showingSettings = true
        if store.isPinned {
            showFloatingPanel()
        } else if let button = statusItem.button, !popover.isShown {
            showPopover(button)
        }
    }

    @objc private func menuQuit() {
        NSApplication.shared.terminate(nil)
    }

    // MARK: - Global Hotkey (Cmd + Shift + P) via Carbon RegisterEventHotKey

    private func registerGlobalHotkey() {
        unregisterGlobalHotkey()
        var eventSpec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let status = InstallEventHandler(
            GetApplicationEventTarget(),
            { _, _, _ in
                Task { @MainActor in
                    guard let app = AppDelegate.sharedInstance, let btn = app.statusItem?.button else { return }
                    app.toggleFromStatusBar(btn)
                }
                return noErr
            },
            1,
            &eventSpec,
            nil,
            &eventHandlerRef
        )
        guard status == noErr else { return }

        let hotKeyID = EventHotKeyID(signature: 0x504C5442, id: 1) // 'PLTB'
        RegisterEventHotKey(
            UInt32(kVK_ANSI_P),
            UInt32(cmdKey | shiftKey),
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
    }

    private func unregisterGlobalHotkey() {
        if let hotKeyRef {
            UnregisterEventHotKey(hotKeyRef)
            self.hotKeyRef = nil
        }
        if let eventHandlerRef {
            RemoveEventHandler(eventHandlerRef)
            self.eventHandlerRef = nil
        }
    }
}
