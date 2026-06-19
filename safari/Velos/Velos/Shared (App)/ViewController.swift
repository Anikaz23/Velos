//
//  ViewController.swift
//  Shared (App)
//
//  Created by anikait kadamb on 2026-06-16.
//

import WebKit

#if os(iOS)
import UIKit
typealias PlatformViewController = UIViewController
#elseif os(macOS)
import Cocoa
import SafariServices
typealias PlatformViewController = NSViewController
#endif

class ViewController: PlatformViewController, WKNavigationDelegate, WKScriptMessageHandler {

    @IBOutlet var webView: WKWebView!
    private var didAttemptAutomaticPreferencesOpen = false

    private var extensionBundleIdentifier: String {
        ((Bundle.main.bundleIdentifier ?? "com.anikaitkadamb.velos") + ".Extension")
    }

    private var shouldOpenSafariSettingsOnLaunch: Bool {
        CommandLine.arguments.contains("--open-safari-settings")
    }

    override func viewDidLoad() {
        super.viewDidLoad()

        self.webView.navigationDelegate = self

#if os(iOS)
        self.webView.scrollView.isScrollEnabled = false
#endif

        self.webView.configuration.userContentController.add(self, name: "controller")

        self.webView.loadFileURL(Bundle.main.url(forResource: "Main", withExtension: "html")!, allowingReadAccessTo: Bundle.main.resourceURL!)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
#if os(iOS)
        applyState(platform: "ios", enabled: nil, useSettingsInsteadOfPreferences: true)
#elseif os(macOS)
        applyState(platform: "mac", enabled: nil, useSettingsInsteadOfPreferences: true)

        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionBundleIdentifier) { (state, error) in
            DispatchQueue.main.async {
                let usesSettings = if #available(macOS 13, *) {
                    true
                } else {
                    false
                }

                if let error {
                    NSLog("Velos: failed to read Safari extension state for %@: %@", self.extensionBundleIdentifier, error.localizedDescription)
                } else if let state {
                    NSLog("Velos: Safari extension state for %@ isEnabled=%@", self.extensionBundleIdentifier, state.isEnabled.description)
                }

                guard let state = state, error == nil else {
                    self.applyState(
                        platform: "mac",
                        enabled: nil,
                        useSettingsInsteadOfPreferences: usesSettings,
                        errorMessage: "Velos could not read Safari's extension state. You can still enable it manually from Safari's Extensions screen."
                    )
                    self.openSafariSettingsIfRequested()
                    return
                }

                self.applyState(
                    platform: "mac",
                    enabled: state.isEnabled,
                    useSettingsInsteadOfPreferences: usesSettings
                )
                self.openSafariSettingsIfRequested()
            }
        }
#endif
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
#if os(macOS)
        if (message.body as! String != "open-preferences") {
            return
        }

        openSafariSettings(terminateOnSuccess: true, surfaceErrorsInWebView: true)
#endif
    }

    private func applyState(
        platform: String,
        enabled: Bool?,
        useSettingsInsteadOfPreferences: Bool,
        errorMessage: String? = nil
    ) {
        var payload: [String: Any] = [
            "platform": platform,
            "useSettingsInsteadOfPreferences": useSettingsInsteadOfPreferences,
            "version": appVersionLabel(),
        ]

        if let enabled {
            payload["enabled"] = enabled
        } else {
            payload["enabled"] = NSNull()
        }

        if let errorMessage {
            payload["errorMessage"] = errorMessage
        }

        guard
            let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
            let json = String(data: data, encoding: .utf8)
        else {
            return
        }

        webView.evaluateJavaScript("renderApp(\(json))")
    }

    private func appVersionLabel() -> String {
        let shortVersion = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "1.0"
        let build = (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) ?? shortVersion

        if build == shortVersion {
            return shortVersion
        }

        return "\(shortVersion) (\(build))"
    }

#if os(macOS)
    private func openSafariSettingsIfRequested() {
        guard shouldOpenSafariSettingsOnLaunch, !didAttemptAutomaticPreferencesOpen else {
            return
        }

        didAttemptAutomaticPreferencesOpen = true
        openSafariSettings(terminateOnSuccess: true, surfaceErrorsInWebView: true)
    }

    private func openSafariSettings(terminateOnSuccess: Bool, surfaceErrorsInWebView: Bool) {
        SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionBundleIdentifier) { error in
            if let error {
                NSLog("Velos: failed to open Safari Settings for %@: %@", self.extensionBundleIdentifier, error.localizedDescription)

                guard surfaceErrorsInWebView else {
                    return
                }

                DispatchQueue.main.async {
                    self.webView.evaluateJavaScript("showActionError('Velos could not open Safari Settings automatically. Open Safari, then go to Settings > Extensions and enable Velos.')")
                }
                return
            }

            NSLog("Velos: opened Safari Settings for %@", self.extensionBundleIdentifier)

            guard terminateOnSuccess else {
                return
            }

            DispatchQueue.main.async {
                NSApp.terminate(self)
            }
        }
    }
#endif

}
