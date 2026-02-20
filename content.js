(() => {
  const OVERLAY_ID = "gdrf-overlay";
  const REPORT_SELECTORS = [
    "article",
    "main [role='article']",
    "main .markdown",
    "main [data-message-id]",
    "main"
  ];

  const findBestReportNode = () => {
    const candidates = REPORT_SELECTORS.flatMap((selector) => Array.from(document.querySelectorAll(selector)));
    const withText = candidates
      .filter((node) => node && node.innerText && node.innerText.trim().length > 200)
      .map((node) => ({
        node,
        score:
          (node.querySelectorAll("table").length * 600) +
          (node.querySelectorAll("h1, h2, h3").length * 80) +
          Math.min(node.innerText.length, 5000)
      }))
      .sort((a, b) => b.score - a.score);

    return withText[0]?.node || null;
  };

  const ensureOverlay = () => {
    let overlay = document.getElementById(OVERLAY_ID);
    if (overlay) return overlay;

    overlay = document.createElement("section");
    overlay.id = OVERLAY_ID;
    overlay.innerHTML = `
      <div class="gdrf-toolbar">
        <h2>Gemini Deep Research · 全屏阅读</h2>
        <div class="gdrf-actions">
          <button type="button" data-action="refresh">刷新内容</button>
          <button type="button" data-action="close">退出全屏</button>
        </div>
      </div>
      <div class="gdrf-content">
        <div class="gdrf-content-inner" id="gdrf-content-inner"></div>
      </div>
    `;

    overlay.addEventListener("click", (event) => {
      const action = event.target?.dataset?.action;
      if (action === "close") {
        overlay.classList.remove("gdrf-show");
        document.documentElement.style.overflow = "";
      }
      if (action === "refresh") {
        renderReportToOverlay();
      }
    });

    document.body.appendChild(overlay);
    return overlay;
  };

  const renderReportToOverlay = () => {
    const overlay = ensureOverlay();
    const container = overlay.querySelector("#gdrf-content-inner");
    const reportNode = findBestReportNode();

    if (!container) return;

    if (!reportNode) {
      container.innerHTML = `<div class="gdrf-empty">未识别到 Deep Research 报告。请先打开 Gemini 的报告页面，再点击全屏。</div>`;
      return;
    }

    const cloned = reportNode.cloneNode(true);
    cloned.querySelectorAll("button, textarea, input, [contenteditable='true']").forEach((el) => el.remove());
    container.innerHTML = "";
    container.appendChild(cloned);
  };

  const toggleFullscreenReader = () => {
    const overlay = ensureOverlay();
    const shouldShow = !overlay.classList.contains("gdrf-show");

    if (shouldShow) {
      renderReportToOverlay();
      overlay.classList.add("gdrf-show");
      document.documentElement.style.overflow = "hidden";
    } else {
      overlay.classList.remove("gdrf-show");
      document.documentElement.style.overflow = "";
    }
  };

  const ensureQuickLauncher = () => {
    if (document.querySelector(".gdrf-launcher")) return;
    const launcher = document.createElement("button");
    launcher.className = "gdrf-launcher";
    launcher.type = "button";
    launcher.textContent = "全屏查看报告";
    launcher.addEventListener("click", toggleFullscreenReader);
    document.body.appendChild(launcher);
  };

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "GDRF_TOGGLE_FULLSCREEN") {
      toggleFullscreenReader();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureQuickLauncher, { once: true });
  } else {
    ensureQuickLauncher();
  }
})();
