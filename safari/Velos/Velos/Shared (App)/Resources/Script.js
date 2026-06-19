const STATUS_COPY = {
    mac: {
        on: {
            pill: "Enabled in Safari",
            title: "Velos is live in Safari.",
            summary:
                "Use the Velos toolbar button in Safari to manage block rules, daily breaks, and authentication setup."
        },
        off: {
            pill: "Ready to Enable",
            title: "Velos is installed but currently off.",
            summary:
                "Open Safari Settings, enable the Velos extension, and allow it on websites so the rules can run."
        },
        unknown: {
            pill: "Needs Safari Setup",
            title: "Velos could not confirm Safari’s current state.",
            summary:
                "You can still finish setup manually from Safari’s Extensions screen."
        }
    },
    ios: {
        unknown: {
            pill: "Open Safari Settings",
            title: "Velos runs inside Safari on iPhone and iPad.",
            summary:
                "Enable the extension in Settings, then use the Velos toolbar menu in Safari to configure it."
        }
    }
};

const INSTALL_STEPS = {
    mac: (settingsLabel) => [
        `Open Safari > ${settingsLabel} > Extensions.`,
        "Enable Velos and allow it to run on websites you want cleaned up or blocked.",
        "Use the Velos toolbar button in Safari to edit the block list, daily break, and TOTP unlock setup."
    ],
    ios: () => [
        "Open Settings > Safari > Extensions.",
        "Enable Velos for Safari on this device.",
        "Open Safari and use the Velos toolbar menu to manage blocked sites and authentication."
    ]
};

function renderApp(state) {
    const platform = state.platform === "ios" ? "ios" : "mac";
    const stateKey =
        typeof state.enabled === "boolean" ? (state.enabled ? "on" : "off") : "unknown";
    const settingsLabel = state.useSettingsInsteadOfPreferences ? "Settings" : "Preferences";
    const copy = STATUS_COPY[platform][stateKey];

    document.body.dataset.platform = platform;
    document.body.dataset.state = stateKey;

    const statusPill = document.getElementById("status-pill");
    const statusTitle = document.getElementById("status-title");
    const statusSummary = document.getElementById("status-summary");
    const statusDetail = document.getElementById("status-detail");
    const statusError = document.getElementById("status-error");
    const version = document.getElementById("app-version");
    const stepsList = document.getElementById("steps-list");
    const openPreferencesButton = document.querySelector("button.open-preferences");

    statusPill.textContent = copy.pill;
    statusPill.className = `status-pill status-pill--${stateKey}`;
    statusTitle.textContent = copy.title;
    statusSummary.textContent = copy.summary;
    statusDetail.textContent =
        platform === "mac"
            ? "All Velos rules and unlock controls live in the Safari toolbar popup once the extension is enabled."
            : "After enabling the extension, manage Velos from Safari instead of coming back to the app for day-to-day changes.";
    version.textContent = state.version ? `Version ${state.version}` : "Safari Extension";

    if (statusError) {
        if (state.errorMessage) {
            statusError.hidden = false;
            statusError.textContent = state.errorMessage;
        } else {
            statusError.hidden = true;
            statusError.textContent = "";
        }
    }

    if (stepsList) {
        stepsList.replaceChildren(
            ...INSTALL_STEPS[platform](settingsLabel).map((step) => {
                const item = document.createElement("li");
                item.textContent = step;
                return item;
            })
        );
    }

    if (openPreferencesButton) {
        openPreferencesButton.textContent = `Open Safari ${settingsLabel}`;
    }
}

function openPreferences() {
    webkit.messageHandlers.controller.postMessage("open-preferences");
}

function showActionError(message) {
    const statusError = document.getElementById("status-error");

    if (!statusError) {
        return;
    }

    statusError.hidden = false;
    statusError.textContent = message;
}

document.addEventListener("DOMContentLoaded", () => {
    const button = document.querySelector("button.open-preferences");

    if (button) {
        button.addEventListener("click", openPreferences);
    }
});
