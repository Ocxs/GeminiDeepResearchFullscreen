const sendAction = async (type) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  await chrome.tabs.sendMessage(tab.id, { type });
  window.close();
};

document.getElementById("toggle")?.addEventListener("click", () => sendAction("GDRF_TOGGLE_FULLSCREEN"));
document.getElementById("export-html")?.addEventListener("click", () => sendAction("GDRF_EXPORT_HTML"));
document.getElementById("export-pdf")?.addEventListener("click", () => sendAction("GDRF_EXPORT_PDF"));
