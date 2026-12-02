// Klick auf das Erweiterungs-Symbol öffnet Docht im Seitenbereich.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => console.error(e));
