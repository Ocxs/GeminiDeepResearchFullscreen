const button = document.getElementById("toggle");

button?.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;

  await chrome.tabs.sendMessage(tab.id, { type: "GDRF_TOGGLE_FULLSCREEN" });
  window.close();
});
