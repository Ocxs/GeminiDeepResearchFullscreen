(() => {
  const OVERLAY_ID = "gdrf-overlay";
  const LIVE_HOST_ID = "gdrf-live-host";
  const SUPPLEMENT_HOST_ID = "gdrf-supplement-host";
  const EMPTY_STATE_ID = "gdrf-empty-state";

  const PRIMARY_SELECTORS = ["article", "[role='article']", ".markdown", "[data-message-id]"];
  const SECONDARY_SELECTORS = ["article", "section", "div", "[role='article']", ".markdown", "[data-message-id]"];
  const MIN_TEXT_LEN = 280;
  const MAX_PROMOTE_STEPS = 6;

  const SECTION_HINT_PATTERNS = [
    /报告中使用的来源/,
    /已查阅但未在报告中使用的来源/,
    /思路/,
    /Sources used in report/i,
    /Sources not used/i,
    /Reasoning/i
  ];

  const SUPPLEMENT_SECTION_RULES = [
    {
      id: "sources-used",
      title: "报告中使用的来源",
      priority: 1,
      patterns: [/报告中使用的来源/, /sources used in report/i, /used sources/i]
    },
    {
      id: "sources-unused",
      title: "已查阅但未在报告中使用的来源",
      priority: 2,
      patterns: [/已查阅但未在报告中使用的来源/, /sources not used/i, /reviewed but not used/i]
    },
    {
      id: "reasoning",
      title: "思路",
      priority: 3,
      patterns: [/^思路$/, /推理|分析思路/, /reasoning/i, /analysis/i]
    }
  ];

  const SANITIZE_REMOVE_SELECTORS = [
    "input",
    "textarea",
    "select",
    "form",
    "[contenteditable='true']",
    "script",
    "style",
    "noscript",
    "iframe",
    "canvas",
    "#" + OVERLAY_ID,
    ".gdrf-launcher"
  ];

  const EMPTY_STATE_HTML =
    "未识别到 Deep Research 报告。请先打开 Gemini 的报告结果后再点击全屏。<br />如果已打开报告，建议先刷新页面，再点击“刷新内容”重试。";

  const liveMountState = {
    mountedNode: null,
    originalParent: null,
    originalNextSibling: null,
    placeholder: null,
    mounted: false
  };

  const isManagedByExtension = (node) => {
    if (!(node instanceof Element)) return false;
    return !!node.closest("#" + OVERLAY_ID) || node.classList.contains("gdrf-launcher");
  };

  const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();

  const textLength = (node) => normalizeText(node?.innerText).length;

  const computeDepth = (node) => {
    let depth = 0;
    let current = node;
    while (current && current !== document.body) {
      depth += 1;
      current = current.parentElement;
    }
    return depth;
  };

  const getNodeMetrics = (node) => {
    const textLen = textLength(node);
    const paragraphCount = node.querySelectorAll("p, li").length;
    const headingCount = node.querySelectorAll("h1, h2, h3").length;
    const tableCount = node.querySelectorAll("table").length;
    const interactiveCount = node.querySelectorAll(
      "button, input, textarea, select, form, nav, aside, [role='button'], [role='navigation']"
    ).length;
    const navCount = node.querySelectorAll("nav, aside, [role='navigation']").length;
    const clickableCount = node.querySelectorAll("a[href], button, [role='button']").length;
    const elementCount = Math.max(1, node.querySelectorAll("*").length);
    const clickRatio = clickableCount / elementCount;

    return {
      textLen,
      paragraphCount,
      headingCount,
      tableCount,
      interactiveCount,
      navCount,
      clickRatio,
      depth: computeDepth(node)
    };
  };

  const isLikelyShellNode = (node, metrics) => {
    if (!node || !metrics) return true;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return true;
    if (isManagedByExtension(node)) return true;
    if (textLength(node) < MIN_TEXT_LEN) return true;
    if (node.matches("main, body, html")) return true;

    const hasTooMuchNav = metrics.navCount >= 3;
    const veryInteractive = metrics.clickRatio > 0.35 && metrics.tableCount === 0;
    const sparseContent = metrics.paragraphCount < 2 && metrics.tableCount === 0 && metrics.headingCount < 1;

    return hasTooMuchNav || veryInteractive || sparseContent;
  };

  const scoreNode = (metrics) => {
    if (!metrics) return -Infinity;
    return (
      Math.min(metrics.textLen, 10000) +
      metrics.paragraphCount * 60 +
      metrics.headingCount * 120 +
      metrics.tableCount * 700 +
      metrics.depth * 10 -
      metrics.interactiveCount * 40 -
      metrics.navCount * 260 -
      Math.round(metrics.clickRatio * 1400)
    );
  };

  const uniqueCandidates = (nodes) => {
    const seen = new Set();
    const result = [];
    for (const node of nodes) {
      if (!(node instanceof Element)) continue;
      if (seen.has(node)) continue;
      seen.add(node);
      result.push(node);
    }
    return result;
  };

  const collectPrimaryCandidates = () => {
    const nodes = PRIMARY_SELECTORS.flatMap((selector) => Array.from(document.querySelectorAll(selector)));
    return uniqueCandidates(nodes);
  };

  const collectSecondaryCandidates = () => {
    const mains = Array.from(document.querySelectorAll("main"));
    const nodes = mains.flatMap((main) =>
      SECONDARY_SELECTORS.flatMap((selector) => Array.from(main.querySelectorAll(selector)))
    );
    return uniqueCandidates(nodes).filter((node) => !node.matches("main"));
  };

  const pickBestCandidate = (candidates) => {
    return candidates
      .map((node) => ({ node, metrics: getNodeMetrics(node) }))
      .filter(({ node, metrics }) => !isLikelyShellNode(node, metrics))
      .map(({ node, metrics }) => ({ node, score: scoreNode(metrics) }))
      .sort((a, b) => b.score - a.score)[0]?.node;
  };

  const selectBestReportNode = () => {
    const bestPrimary = pickBestCandidate(collectPrimaryCandidates());
    if (bestPrimary) return promoteReportContainer(bestPrimary);
    const fallback = pickBestCandidate(collectSecondaryCandidates());
    return fallback ? promoteReportContainer(fallback) : null;
  };

  const hasSectionHints = (node) => {
    const content = (node?.innerText || "").slice(0, 20000);
    return SECTION_HINT_PATTERNS.some((pattern) => pattern.test(content));
  };

  const promoteReportContainer = (node) => {
    if (!(node instanceof Element)) return node;

    const baseLen = textLength(node);
    let best = node;
    let current = node;
    let steps = 0;

    while (current.parentElement && current.parentElement !== document.body && steps < MAX_PROMOTE_STEPS) {
      const parent = current.parentElement;
      steps += 1;

      if (parent.matches("main, body, html")) break;

      const metrics = getNodeMetrics(parent);
      if (isLikelyShellNode(parent, metrics)) {
        current = parent;
        continue;
      }

      const growthRatio = metrics.textLen / Math.max(baseLen, 1);
      const hasHints = hasSectionHints(parent);
      const gain = metrics.textLen - baseLen;

      if (gain > 180 && ((hasHints && growthRatio <= 3.4) || (!hasHints && growthRatio <= 1.9))) {
        best = parent;
      }

      current = parent;
    }

    return best;
  };

  const extractPrimaryReportNode = () => {
    if (liveMountState.mountedNode instanceof Element) {
      return liveMountState.mountedNode;
    }
    return selectBestReportNode();
  };

  const matchSupplementRule = (text) => {
    const normalized = normalizeText(text);
    if (!normalized) return null;
    for (const rule of SUPPLEMENT_SECTION_RULES) {
      if (rule.patterns.some((pattern) => pattern.test(normalized))) {
        return rule;
      }
    }
    return null;
  };

  const isWithinPrimary = (node, primaryNode) => {
    if (!(node instanceof Element) || !(primaryNode instanceof Element)) return false;
    return primaryNode.contains(node) || node.contains(primaryNode);
  };

  const getHeadingText = (node) => {
    if (!(node instanceof Element)) return "";
    return normalizeText(node.getAttribute("aria-label") || node.textContent);
  };

  const findSupplementContainer = (headingNode, primaryNode) => {
    if (!(headingNode instanceof Element)) return null;

    const controlledId = headingNode.getAttribute("aria-controls");
    if (controlledId) {
      const controlled = document.getElementById(controlledId);
      if (
        controlled instanceof Element &&
        !isManagedByExtension(controlled) &&
        !isWithinPrimary(controlled, primaryNode) &&
        textLength(controlled) > 30
      ) {
        return controlled;
      }
    }

    let current = headingNode;
    for (let depth = 0; depth < 8; depth += 1) {
      const parent = current.parentElement;
      if (!parent || parent === document.body) break;
      current = parent;

      if (isManagedByExtension(parent) || isWithinPrimary(parent, primaryNode)) {
        continue;
      }

      const len = textLength(parent);
      if (len < 40 || len > 24000) continue;

      const payloadCount = parent.querySelectorAll("li, a[href], table, tr, p, [role='listitem'], details").length;
      if (payloadCount >= 2 || len > 220) {
        return parent;
      }
    }

    const sibling = headingNode.parentElement?.nextElementSibling || headingNode.nextElementSibling;
    if (
      sibling instanceof Element &&
      !isManagedByExtension(sibling) &&
      !isWithinPrimary(sibling, primaryNode) &&
      textLength(sibling) > 30 &&
      textLength(sibling) < 12000
    ) {
      return sibling;
    }

    return null;
  };

  const hashText = (value) => {
    const text = normalizeText(value).toLowerCase();
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
    }
    return (hash >>> 0).toString(36);
  };

  const dedupeSections = (sections) => {
    const seen = new Set();
    const deduped = [];

    for (const section of sections) {
      const content = normalizeText(section.node?.innerText).slice(0, 4000);
      if (!content) continue;
      const key = section.rule.id + "::" + hashText(content);
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(section);
    }

    return deduped.sort((a, b) => {
      if (a.rule.priority !== b.rule.priority) {
        return a.rule.priority - b.rule.priority;
      }
      if (!(a.node instanceof Element) || !(b.node instanceof Element)) return 0;
      const relation = a.node.compareDocumentPosition(b.node);
      if (relation & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (relation & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
  };

  const extractSupplementSections = (primaryNode) => {
    const headingCandidates = Array.from(
      document.querySelectorAll("h1, h2, h3, h4, h5, h6, button, summary, [role='heading'], [role='button'], [aria-label]")
    )
      .filter((node) => !isManagedByExtension(node))
      .map((node) => {
        const text = getHeadingText(node);
        if (text.length < 2 || text.length > 80) return null;
        const rule = matchSupplementRule(text);
        if (!rule) return null;
        return { node, text, rule };
      })
      .filter(Boolean);

    const sections = headingCandidates
      .map(({ node, text, rule }) => {
        const container = findSupplementContainer(node, primaryNode);
        if (!(container instanceof Element)) return null;
        if (isWithinPrimary(container, primaryNode)) return null;
        if (textLength(container) < 30) return null;
        return { rule, title: rule.title || text, node: container };
      })
      .filter(Boolean);

    return dedupeSections(sections);
  };

  const sanitizeNodeBase = (root) => {
    if (!(root instanceof Element)) return;
    root.querySelectorAll("details").forEach((el) => {
      el.open = true;
    });
    root.querySelectorAll(SANITIZE_REMOVE_SELECTORS.join(", ")).forEach((el) => el.remove());
    root.querySelectorAll("*").forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        if (attr.name.startsWith("on")) {
          el.removeAttribute(attr.name);
        }
      }
    });
  };

  const neutralizeButtons = (root) => {
    if (!(root instanceof Element)) return;
    root.querySelectorAll("button").forEach((button) => {
      const replacement = document.createElement("span");
      replacement.className = [button.className, "gdrf-neutralized-button"].filter(Boolean).join(" ");
      while (button.firstChild) {
        replacement.appendChild(button.firstChild);
      }
      button.replaceWith(replacement);
    });
    root.querySelectorAll("summary").forEach((summary) => {
      const replacement = document.createElement("div");
      replacement.className = [summary.className, "gdrf-neutralized-summary"].filter(Boolean).join(" ");
      while (summary.firstChild) {
        replacement.appendChild(summary.firstChild);
      }
      summary.replaceWith(replacement);
    });
  };

  const absolutizeResourceUrls = (root) => {
    if (!(root instanceof Element)) return;

    root.querySelectorAll("a[href]").forEach((anchor) => {
      const href = anchor.getAttribute("href");
      if (!href) return;
      try {
        anchor.setAttribute("href", new URL(href, location.href).href);
      } catch {
        return;
      }
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    });

    root.querySelectorAll("img[src]").forEach((img) => {
      const src = img.getAttribute("src");
      if (!src) return;
      try {
        img.setAttribute("src", new URL(src, location.href).href);
      } catch {
        return;
      }
    });
  };

  const sanitizeNodeForDisplay = (root) => {
    sanitizeNodeBase(root);
    neutralizeButtons(root);
  };

  const sanitizeNodeForExport = (root) => {
    sanitizeNodeBase(root);
    neutralizeButtons(root);
    absolutizeResourceUrls(root);
  };

  const buildMergedReportBundle = () => {
    const primaryNode = extractPrimaryReportNode();
    const supplementSections = extractSupplementSections(primaryNode);
    return { primaryNode, supplementSections };
  };

  const detectReportTitle = (primaryNode) => {
    if (primaryNode instanceof Element) {
      const heading = primaryNode.querySelector("h1, h2, h3");
      const text = normalizeText(heading?.textContent);
      if (text) return text;
    }

    const titleFromDoc = normalizeText(document.title).replace(/\s*[-|–].*$/, "");
    return titleFromDoc || "Gemini Deep Research Report";
  };

  const buildMergedReportFragment = () => {
    const { primaryNode, supplementSections } = buildMergedReportBundle();
    const mergedRoot = document.createElement("article");
    mergedRoot.className = "gdrf-export-root";

    if (primaryNode instanceof Element) {
      const primaryClone = primaryNode.cloneNode(true);
      sanitizeNodeForExport(primaryClone);
      primaryClone.classList.add("gdrf-export-primary");
      mergedRoot.appendChild(primaryClone);
    }

    if (supplementSections.length > 0) {
      const supplementHost = document.createElement("section");
      supplementHost.className = "gdrf-export-supplements";

      supplementSections.forEach((section) => {
        const block = document.createElement("section");
        block.className = "gdrf-export-supplement-section";

        const title = document.createElement("h2");
        title.className = "gdrf-export-supplement-title";
        title.textContent = section.title;

        const clone = section.node.cloneNode(true);
        sanitizeNodeForExport(clone);

        block.appendChild(title);
        block.appendChild(clone);
        supplementHost.appendChild(block);
      });

      mergedRoot.appendChild(supplementHost);
    }

    const hasContent = mergedRoot.childElementCount > 0;
    return {
      primaryNode,
      supplementSections,
      mergedFragment: hasContent ? mergedRoot : null,
      title: detectReportTitle(primaryNode)
    };
  };

  const renderSupplementSectionsToOverlay = (overlay, sections) => {
    const host = overlay.querySelector("#" + SUPPLEMENT_HOST_ID);
    if (!(host instanceof Element)) return;

    host.replaceChildren();

    if (!sections.length) {
      host.hidden = true;
      return;
    }

    sections.forEach((section) => {
      const block = document.createElement("section");
      block.className = "gdrf-supplement-section";

      const title = document.createElement("h3");
      title.className = "gdrf-supplement-title";
      title.textContent = section.title;

      const content = document.createElement("div");
      content.className = "gdrf-supplement-content";

      const clone = section.node.cloneNode(true);
      sanitizeNodeForDisplay(clone);

      content.appendChild(clone);
      block.appendChild(title);
      block.appendChild(content);
      host.appendChild(block);
    });

    host.hidden = false;
  };

  const resetLiveMountState = () => {
    liveMountState.mountedNode = null;
    liveMountState.originalParent = null;
    liveMountState.originalNextSibling = null;
    liveMountState.placeholder = null;
    liveMountState.mounted = false;
  };

  const unmountLiveReportNode = () => {
    if (!liveMountState.mounted || !(liveMountState.mountedNode instanceof Element)) {
      resetLiveMountState();
      return;
    }

    const { mountedNode, originalParent, originalNextSibling, placeholder } = liveMountState;
    mountedNode.classList.remove("gdrf-live-mounted-root");

    if (originalParent && originalParent.isConnected) {
      if (originalNextSibling && originalNextSibling.parentNode === originalParent) {
        originalParent.insertBefore(mountedNode, originalNextSibling);
      } else if (placeholder && placeholder.parentNode === originalParent) {
        originalParent.insertBefore(mountedNode, placeholder);
      } else {
        originalParent.appendChild(mountedNode);
      }
    }

    if (placeholder && placeholder.parentNode) {
      placeholder.parentNode.removeChild(placeholder);
    }

    resetLiveMountState();
  };

  const mountLiveReportNode = (reportNode, liveHost) => {
    if (!(reportNode instanceof Element) || !(liveHost instanceof Element)) return false;

    unmountLiveReportNode();

    const originalParent = reportNode.parentNode;
    if (!(originalParent instanceof Node)) return false;

    const originalNextSibling = reportNode.nextSibling;
    const placeholder = document.createComment("gdrf-report-placeholder");
    originalParent.insertBefore(placeholder, reportNode);

    liveHost.replaceChildren();
    liveHost.appendChild(reportNode);
    reportNode.classList.add("gdrf-live-mounted-root");

    liveMountState.mountedNode = reportNode;
    liveMountState.originalParent = originalParent;
    liveMountState.originalNextSibling = originalNextSibling;
    liveMountState.placeholder = placeholder;
    liveMountState.mounted = true;

    return true;
  };

  const setEmptyState = (overlay, html, visible) => {
    const emptyState = overlay.querySelector("#" + EMPTY_STATE_ID);
    if (!(emptyState instanceof Element)) return;
    emptyState.hidden = !visible;
    emptyState.innerHTML = visible ? html : "";
  };

  const setOverlayVisible = (overlay, visible) => {
    overlay.classList.toggle("gdrf-show", visible);
    document.documentElement.style.overflow = visible ? "hidden" : "";
    document.documentElement.classList.toggle("gdrf-overlay-open", visible);
  };

  const closeOverlay = () => {
    const overlay = document.getElementById(OVERLAY_ID);
    if (!overlay) return;
    unmountLiveReportNode();
    renderSupplementSectionsToOverlay(overlay, []);
    setEmptyState(overlay, "", false);
    setOverlayVisible(overlay, false);
  };

  const renderReportToOverlay = () => {
    const overlay = ensureOverlay();
    const liveHost = overlay.querySelector("#" + LIVE_HOST_ID);

    if (!(liveHost instanceof Element)) return;

    unmountLiveReportNode();

    const { primaryNode, supplementSections } = buildMergedReportBundle();

    if (!(primaryNode instanceof Element)) {
      liveHost.replaceChildren();
      renderSupplementSectionsToOverlay(overlay, []);
      setEmptyState(overlay, EMPTY_STATE_HTML, true);
      return;
    }

    setEmptyState(overlay, "", false);
    const mounted = mountLiveReportNode(primaryNode, liveHost);
    if (!mounted) {
      liveHost.replaceChildren();
      renderSupplementSectionsToOverlay(overlay, []);
      setEmptyState(overlay, EMPTY_STATE_HTML, true);
      return;
    }

    renderSupplementSectionsToOverlay(overlay, supplementSections);
  };

  const refreshOverlay = () => {
    renderReportToOverlay();
  };

  const formatStamp = () => {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return (
      now.getFullYear() +
      pad(now.getMonth() + 1) +
      pad(now.getDate()) +
      "-" +
      pad(now.getHours()) +
      pad(now.getMinutes()) +
      pad(now.getSeconds())
    );
  };

  const buildExportDocumentHtml = (contentHtml, title, options = {}) => {
    const generatedAt = new Date().toLocaleString("zh-CN", { hour12: false });
    const autoPrintScript = options.autoPrint
      ? "<script>window.addEventListener('load',function(){setTimeout(function(){window.print();},300);});<\\/script>"
      : "";

    return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <style>
      :root {
        color-scheme: light;
      }
      * {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        font-family: "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif;
        background: #f4f6f8;
        color: #1f2328;
      }
      .page {
        max-width: 1200px;
        margin: 24px auto;
        background: #fff;
        border: 1px solid #e3e7eb;
        border-radius: 12px;
        padding: 24px;
      }
      .meta {
        margin-bottom: 16px;
        color: #5c6670;
        font-size: 13px;
      }
      h1 {
        margin: 0 0 10px;
        font-size: 28px;
      }
      h2 {
        margin-top: 26px;
        font-size: 22px;
      }
      h3 {
        margin-top: 20px;
        font-size: 18px;
      }
      p, li {
        line-height: 1.75;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        display: block;
        overflow-x: auto;
      }
      th, td {
        border: 1px solid #d7dde4;
        padding: 8px;
        vertical-align: top;
        text-align: left;
      }
      .gdrf-export-supplements {
        margin-top: 28px;
        padding-top: 10px;
        border-top: 1px solid #e3e7eb;
      }
      .gdrf-export-supplement-section {
        margin-top: 18px;
      }
      .gdrf-export-supplement-title {
        margin: 0 0 10px;
      }
      .gdrf-neutralized-button,
      .gdrf-neutralized-summary {
        pointer-events: none !important;
      }
      @page {
        size: A4;
        margin: 14mm;
      }
      @media print {
        body {
          background: #fff;
        }
        .page {
          margin: 0;
          border: none;
          border-radius: 0;
          padding: 0;
          max-width: none;
        }
        a {
          color: #1f2328;
          text-decoration: none;
        }
      }
    </style>
  </head>
  <body>
    <main class="page">
      <h1>${title}</h1>
      <div class="meta">导出时间：${generatedAt}</div>
      ${contentHtml}
    </main>
    ${autoPrintScript}
  </body>
</html>`;
  };

  const makeBlobDownload = (content, filename, type) => {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const exportMergedHtml = () => {
    const { mergedFragment, title } = buildMergedReportFragment();
    if (!(mergedFragment instanceof Element)) {
      alert("未识别到可导出的报告内容。请先打开 Deep Research 报告后重试。");
      return;
    }

    const html = buildExportDocumentHtml(mergedFragment.outerHTML, title, { autoPrint: false });
    const filename = "gemini-report-" + formatStamp() + ".html";
    makeBlobDownload(html, filename, "text/html;charset=utf-8");
  };

  const exportPdfViaPrint = () => {
    const { mergedFragment, title } = buildMergedReportFragment();
    if (!(mergedFragment instanceof Element)) {
      alert("未识别到可导出的报告内容。请先打开 Deep Research 报告后重试。");
      return;
    }

    const html = buildExportDocumentHtml(mergedFragment.outerHTML, title, { autoPrint: true });
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, "_blank", "noopener,noreferrer");

    if (!win) {
      URL.revokeObjectURL(url);
      alert("PDF 导出窗口被浏览器拦截。请允许弹窗后重试。");
      return;
    }

    setTimeout(() => URL.revokeObjectURL(url), 120000);
  };

  const handleOverlayAction = (action) => {
    if (action === "close") {
      closeOverlay();
      return;
    }

    if (action === "refresh") {
      refreshOverlay();
      return;
    }

    if (action === "export-html") {
      exportMergedHtml();
      return;
    }

    if (action === "export-pdf") {
      exportPdfViaPrint();
    }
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
          <button type="button" data-action="export-html">导出HTML</button>
          <button type="button" data-action="export-pdf">导出PDF</button>
          <button type="button" data-action="close">退出全屏</button>
        </div>
      </div>
      <div class="gdrf-content">
        <div class="gdrf-content-inner" id="gdrf-content-inner">
          <div class="gdrf-live-host" id="${LIVE_HOST_ID}"></div>
          <div class="gdrf-supplement-host" id="${SUPPLEMENT_HOST_ID}" hidden></div>
          <div class="gdrf-empty" id="${EMPTY_STATE_ID}" hidden></div>
        </div>
      </div>
    `;

    overlay.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      const actionEl = event.target.closest("[data-action]");
      if (!actionEl || !overlay.contains(actionEl)) return;
      handleOverlayAction(actionEl.dataset.action);
    });

    overlay.querySelectorAll("[data-action]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        handleOverlayAction(button.dataset.action);
      });
    });

    document.body.appendChild(overlay);
    return overlay;
  };

  const toggleFullscreenReader = () => {
    const overlay = ensureOverlay();
    const shouldShow = !overlay.classList.contains("gdrf-show");

    if (shouldShow) {
      refreshOverlay();
      setOverlayVisible(overlay, true);
    } else {
      closeOverlay();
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
    const type = message?.type;

    if (type === "GDRF_TOGGLE_FULLSCREEN") {
      toggleFullscreenReader();
      return;
    }

    if (type === "GDRF_EXPORT_HTML") {
      exportMergedHtml();
      return;
    }

    if (type === "GDRF_EXPORT_PDF") {
      exportPdfViaPrint();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureQuickLauncher, { once: true });
  } else {
    ensureQuickLauncher();
  }
})();
