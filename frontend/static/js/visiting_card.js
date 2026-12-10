/* Digital Visiting Card interactions — Bipul Sahay (Tradentical)
 * Pure client-side: vCard 3.0, Web Share + clipboard fallback, local QR PNG export,
 * QR modal, full-screen Presentation Mode with Screen Wake Lock API & focus trap.
 */
(function () {
  "use strict";

  var CARD = {
    fullName: "Bipul Sahay",
    lastName: "Sahay",
    firstName: "Bipul",
    organisation: "Tradentical \u2013 AI Insurance Tribe",
    title: "Insurance Technology Consultant & Co-Founder",
    phoneE164: "+917001732466",
    primaryEmail: "bipul@tradentical.com",
    secondaryEmail: "bipulsin@gmail.com",
    website: "https://tribe.tradentical.com",
    linkedin: "https://www.linkedin.com/in/bipulsahay",
    canonicalUrl: "https://tribe.tradentical.com/bipul",
    shareTitle: "Bipul Sahay \u2013 Digital Visiting Card",
    shareText:
      "Connect with Bipul Sahay, Insurance Technology Consultant & Co-Founder, Tradentical.",
    vcardFilename: "Bipul_Sahay.vcf",
    qrFilename: "Bipul_Sahay_QR.png",
  };

  var toastEl = document.getElementById("vc-toast");
  var toastTimer = null;

  var mainEl = document.getElementById("vc-main");
  var qrModal = document.getElementById("vc-qr-modal");
  var presentOverlay = document.getElementById("vc-present-overlay");
  var qrModalCanvas = document.getElementById("vc-qr-modal-canvas");
  var presentQrCanvas = document.getElementById("vc-present-qr-canvas");

  var activeDialog = null;
  var lastTriggerEl = null;
  var wakeLockSentinel = null;
  var isPresentModeOpen = false;
  var qrRendered = { modal: false, present: false };

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add("is-visible");
    if (toastTimer) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(function () {
      toastEl.classList.remove("is-visible");
    }, 2800);
  }

  function escapeVCardText(value) {
    return String(value)
      .replace(/\\/g, "\\\\")
      .replace(/\n/g, "\\n")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,");
  }

  function buildVCard() {
    var lines = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "N:" + escapeVCardText(CARD.lastName) + ";" + escapeVCardText(CARD.firstName) + ";;;",
      "FN:" + escapeVCardText(CARD.fullName),
      "ORG:" + escapeVCardText(CARD.organisation),
      "TITLE:" + escapeVCardText(CARD.title),
      "TEL;TYPE=CELL,VOICE:" + CARD.phoneE164,
      "EMAIL;TYPE=INTERNET,WORK,PREF:" + CARD.primaryEmail,
      "EMAIL;TYPE=INTERNET,HOME:" + CARD.secondaryEmail,
      "URL;TYPE=WORK:" + CARD.website,
      "URL;TYPE=LINKEDIN:" + CARD.linkedin,
      "X-SOCIALPROFILE;type=linkedin:" + CARD.linkedin,
      "URL:" + CARD.canonicalUrl,
      "END:VCARD",
    ];
    return lines.join("\r\n") + "\r\n";
  }

  function downloadVCard() {
    var vcf = buildVCard();
    var blob = new Blob([vcf], { type: "text/vcard;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = CARD.vcardFilename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1500);
    showToast("Contact card ready to save");
  }

  function fallbackCopyText(text) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try {
        var ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (ok) resolve();
        else reject(new Error("Copy command failed"));
      } catch (err) {
        document.body.removeChild(ta);
        reject(err);
      }
    });
  }

  function copyCardLink() {
    var text = CARD.canonicalUrl;
    var promise =
      navigator.clipboard && typeof navigator.clipboard.writeText === "function"
        ? navigator.clipboard.writeText(text).catch(function () {
            return fallbackCopyText(text);
          })
        : fallbackCopyText(text);

    return promise
      .then(function () {
        showToast("Link copied to clipboard");
      })
      .catch(function () {
        showToast(CARD.canonicalUrl);
      });
  }

  function shareCard() {
    if (typeof navigator.share === "function") {
      var payload = {
        title: CARD.shareTitle,
        text: CARD.shareText,
        url: CARD.canonicalUrl,
      };
      navigator
        .share(payload)
        .catch(function (err) {
          if (err && err.name === "AbortError") {
            return;
          }
          copyCardLink();
        });
      return;
    }
    copyCardLink();
  }

  function ensureQrRendered(target) {
    if (!window.LocalQRCode) return;
    if (target === "modal" && qrModalCanvas && !qrRendered.modal) {
      window.LocalQRCode.renderToCanvas(qrModalCanvas, CARD.canonicalUrl, {
        size: 232,
        ecLevel: "H",
        quietZone: 4,
        darkColor: "#000000",
        lightColor: "#FFFFFF",
      });
      qrRendered.modal = true;
    }
    if (target === "present" && presentQrCanvas && !qrRendered.present) {
      window.LocalQRCode.renderToCanvas(presentQrCanvas, CARD.canonicalUrl, {
        size: 248,
        ecLevel: "H",
        quietZone: 4,
        darkColor: "#000000",
        lightColor: "#FFFFFF",
        applyCssSize: false,
      });
      qrRendered.present = true;
    }
  }

  function downloadQrPng() {
    if (!window.LocalQRCode) return;
    var dataUrl = window.LocalQRCode.createDownloadDataUrl(CARD.canonicalUrl, {
      exportSize: 1024,
      ecLevel: "H",
      quietZone: 4,
      darkColor: "#000000",
      lightColor: "#FFFFFF",
    });
    var link = document.createElement("a");
    link.href = dataUrl;
    link.download = CARD.qrFilename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast("QR code downloaded");
  }

  // Screen Wake Lock API (only active during full-screen Presentation Mode)
  function requestWakeLock() {
    if (!isPresentModeOpen) return;
    if (!("wakeLock" in navigator) || !navigator.wakeLock || typeof navigator.wakeLock.request !== "function") {
      return;
    }
    if (wakeLockSentinel) return;
    navigator.wakeLock
      .request("screen")
      .then(function (sentinel) {
        if (!isPresentModeOpen) {
          sentinel.release().catch(function () {});
          return;
        }
        wakeLockSentinel = sentinel;
        sentinel.addEventListener("release", function () {
          if (wakeLockSentinel === sentinel) {
            wakeLockSentinel = null;
          }
        });
      })
      .catch(function () {
        // Gracefully ignore unsupported/rejected wake lock
      });
  }

  function releaseWakeLock() {
    if (!wakeLockSentinel) return;
    var sentinel = wakeLockSentinel;
    wakeLockSentinel = null;
    sentinel.release().catch(function () {});
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") {
      if (isPresentModeOpen) {
        requestWakeLock();
      }
    } else {
      releaseWakeLock();
    }
  });

  function getFocusableElements(container) {
    if (!container) return [];
    var selector =
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.prototype.slice.call(container.querySelectorAll(selector)).filter(function (el) {
      return el.offsetParent !== null;
    });
  }

  function setBackgroundInert(isInert) {
    if (isInert) {
      document.body.classList.add("vc-scroll-lock");
      if (mainEl) {
        mainEl.setAttribute("aria-hidden", "true");
        mainEl.inert = true;
      }
    } else {
      document.body.classList.remove("vc-scroll-lock");
      if (mainEl) {
        mainEl.removeAttribute("aria-hidden");
        mainEl.inert = false;
      }
    }
  }

  function openDialog(dialogEl, triggerEl) {
    if (!dialogEl) return;
    if (activeDialog && activeDialog !== dialogEl) {
      closeActiveDialog(false);
    }
    lastTriggerEl = triggerEl || document.activeElement;
    activeDialog = dialogEl;
    dialogEl.hidden = false;
    setBackgroundInert(true);

    window.requestAnimationFrame(function () {
      dialogEl.classList.add("is-open");
      var closeBtn = dialogEl.querySelector("[data-close-dialog]");
      if (closeBtn) {
        closeBtn.focus();
      }
    });
  }

  function closeActiveDialog(restoreFocus) {
    if (!activeDialog) return;
    var closing = activeDialog;
    activeDialog = null;

    if (closing === presentOverlay) {
      isPresentModeOpen = false;
      releaseWakeLock();
    }

    closing.classList.remove("is-open");
    closing.hidden = true;
    setBackgroundInert(false);

    if (restoreFocus !== false && lastTriggerEl && typeof lastTriggerEl.focus === "function") {
      lastTriggerEl.focus();
    }
    lastTriggerEl = null;
  }

  function openQrModal(triggerEl) {
    ensureQrRendered("modal");
    openDialog(qrModal, triggerEl);
  }

  function openPresentMode(triggerEl) {
    ensureQrRendered("present");
    isPresentModeOpen = true;
    openDialog(presentOverlay, triggerEl);
    requestWakeLock();
  }

  // Keyboard handling: Escape to close + Tab focus trap
  document.addEventListener("keydown", function (event) {
    if (!activeDialog) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeActiveDialog(true);
      return;
    }
    if (event.key === "Tab") {
      var focusables = getFocusableElements(activeDialog);
      if (focusables.length === 0) return;
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !activeDialog.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last || !activeDialog.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        }
      }
    }
  });

  // Wire up event listeners
  var presentBtn = document.getElementById("vc-btn-present");
  if (presentBtn) {
    presentBtn.addEventListener("click", function () {
      openPresentMode(presentBtn);
    });
  }

  var saveBtn = document.getElementById("vc-btn-save");
  if (saveBtn) {
    saveBtn.addEventListener("click", downloadVCard);
  }

  var showQrBtn = document.getElementById("vc-btn-show-qr");
  if (showQrBtn) {
    showQrBtn.addEventListener("click", function () {
      openQrModal(showQrBtn);
    });
  }

  document.querySelectorAll("[data-action='share']").forEach(function (btn) {
    btn.addEventListener("click", shareCard);
  });

  document.querySelectorAll("[data-action='copy-link']").forEach(function (btn) {
    btn.addEventListener("click", copyCardLink);
  });

  document.querySelectorAll("[data-action='download-qr']").forEach(function (btn) {
    btn.addEventListener("click", downloadQrPng);
  });

  document.querySelectorAll("[data-close-dialog]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      closeActiveDialog(true);
    });
  });

  if (qrModal) {
    qrModal.addEventListener("click", function (event) {
      if (event.target === qrModal) {
        closeActiveDialog(true);
      }
    });
  }

  // Expose helper for automated verification if needed
  window.__visitingCard = {
    card: CARD,
    buildVCard: buildVCard,
  };
})();
