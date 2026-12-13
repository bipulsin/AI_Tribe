/**
 * Live pipeline stage tracker via Server-Sent Events.
 *
 * Stages append only when they start (no pre-rendered placeholders).
 * Windowed stage list (~5 rows): current/focus stage is centered and gold;
 * completed stages show green checks + elapsed timers.
 */
const CANONICAL_PIPELINE_STAGES = [
  ["intake", "Image rendering"],
  ["quality_gate", "Checking image quality"],
  ["deepfake_check", "Deepfake identification in process"],
  ["vehicle_forensics", "Vehicle forensics in process"],
  ["duplicate_check", "Checking for reused images"],
  ["sensor_consistency", "Checking sensor consistency across photos"],
  ["vehicle_id", "Identifying make and model"],
  ["consistency_check", "Confirming all images match the same vehicle"],
  ["damage_detection", "Mapping damage to vehicle parts"],
  ["severity_grading", "Grading damage severity"],
  ["fraud_scoring", "Running fraud intelligence checks"],
  ["parts_matching", "Matching parts to pricing catalogue"],
  ["estimate_ready", "Survey estimate ready"],
];

function pipelineTracker({
  claimId,
  claimReference = null,
  stages = [],
  initialEvents = [],
  claimStatus = null,
  catalogMakes = [],
  vehicleLlmSuggest = null,
} = {}) {
  const DEFAULT_STAGE_SECONDS = 1.8;

  return {
    claimId,
    claimReference,
    stages: stages.map((stage) => ({
      key: stage.key,
      label: stage.label,
      status: stage.status || "pending",
      detail: stage.detail || null,
      startedAtMs: null,
      durationSeconds: null,
      workSeconds: null,
      timerLabel: "",
    })),
    complete: false,
    downloadingProgressMap: false,
    halted: false,
    haltMessage: "",
    awaitingVehicleConfirmation: false,
    confirmMake: "",
    confirmModel: "",
    confirmSubmitting: false,
    catalogMakes: catalogMakes || [],
    reviewSent: false,
    connecting: false,
    estimateUrl: claimId ? `/claims/${claimId}/estimate` : "#",
    pipelineStartedAtMs: null,
    totalDurationSeconds: null,
    totalTimerLabel: "",
    nowMs: Date.now(),
    _source: null,
    _tickTimer: null,

    init() {
      if (!this.claimId) return;

      if (vehicleLlmSuggest) {
        this.confirmMake = vehicleLlmSuggest.make || "";
        this.confirmModel = vehicleLlmSuggest.model || "";
      }

      for (const event of initialEvents) {
        this.applyEvent(event, { fromHistory: true });
      }
      this.refreshTimers();

      const terminal =
        claimStatus === "estimate_ready" ||
        claimStatus === "authenticity_failed" ||
        claimStatus === "review_required" ||
        claimStatus === "paused_awaiting_vehicle_confirmation" ||
        claimStatus === "closed";

      if (terminal) {
        this.complete = true;
        this.connecting = false;
        this.awaitingVehicleConfirmation =
          claimStatus === "paused_awaiting_vehicle_confirmation";
        this.halted =
          claimStatus === "authenticity_failed" ||
          claimStatus === "review_required" ||
          this.awaitingVehicleConfirmation;
        if (this.halted && !this.haltMessage) {
          this.haltMessage =
            "This claim is paused and waiting for a surveyor to review it.";
        }
        if (claimStatus === "review_required") {
          this.reviewSent = true;
        }
        // Seeded / completed claims often have no pipeline_events rows.
        if (!this.hasResolvedStages()) {
          this.synthesizeCompletedStages(claimStatus);
        }
        this.freezeTotalFromStages();
        this.refreshTimers();
        this.$nextTick(() => this.scrollToActiveStage({ instant: true }));
        return;
      }

      this.connecting = initialEvents.length === 0;
      this.startTicker();
      this.connect();
      this.$nextTick(() => this.scrollToActiveStage({ instant: true }));
    },

    hasResolvedStages() {
      return this.stages.some(
        (stage) =>
          stage.status === "passed" ||
          stage.status === "failed" ||
          stage.status === "warning" ||
          stage.status === "started"
      );
    },

    synthesizeCompletedStages(claimStatus) {
      const defaultSec = DEFAULT_STAGE_SECONDS;
      const haltEarly =
        claimStatus === "authenticity_failed" ||
        claimStatus === "review_required";
      const haltAfterKey = haltEarly ? "duplicate_check" : null;
      const seedStages = CANONICAL_PIPELINE_STAGES.map(([key, label]) => ({
        key,
        label: typeof atrPipelineStageLabel === "function" ? atrPipelineStageLabel(key, label) : label,
        status: "pending",
        detail: null,
        startedAtMs: null,
        durationSeconds: null,
        workSeconds: null,
        timerLabel: "",
      }));
      let cursor = Date.now() - seedStages.length * defaultSec * 1000;
      this.pipelineStartedAtMs = cursor;
      let halted = false;
      this.stages = [];

      for (const stage of seedStages) {
        if (halted) break;
        stage.status =
          haltEarly && stage.key === haltAfterKey ? "failed" : "passed";
        stage.startedAtMs = cursor;
        stage.durationSeconds = defaultSec;
        stage.workSeconds = defaultSec;
        cursor += defaultSec * 1000;
        this.stages.push(stage);
        if (haltEarly && stage.key === haltAfterKey) {
          halted = true;
        }
      }

      this.totalDurationSeconds = Math.max(
        0,
        (cursor - this.pipelineStartedAtMs) / 1000
      );
    },

    activeStageKey() {
      const started = this.stages.find((stage) => stage.status === "started");
      if (started) return started.key;
      for (let i = this.stages.length - 1; i >= 0; i -= 1) {
        const stage = this.stages[i];
        if (
          stage.status === "passed" ||
          stage.status === "failed" ||
          stage.status === "warning"
        ) {
          return stage.key;
        }
      }
      return this.stages[0] ? this.stages[0].key : null;
    },

    isFocusStage(stage) {
      return Boolean(stage && stage.key === this.activeStageKey());
    },

    scrollToActiveStage({ instant = false } = {}) {
      const windowEl = this.$refs.stageWindow;
      if (!windowEl) return;
      const key = this.activeStageKey();
      if (!key) return;
      const row = windowEl.querySelector(`[data-stage-key="${key}"]`);
      if (!row) return;
      // Center the focus stage in the fixed ~5-row window.
      const target =
        row.offsetTop - windowEl.clientHeight / 2 + row.offsetHeight / 2;
      windowEl.scrollTo({
        top: Math.max(0, target),
        behavior: instant ? "auto" : "smooth",
      });
    },

    connect() {
      if (this._source) {
        this._source.close();
      }

      const source = new EventSource(`/api/pipeline/${this.claimId}/stream`);
      this._source = source;

      source.addEventListener("stage", (message) => {
        let payload;
        try {
          payload = JSON.parse(message.data);
        } catch (_err) {
          return;
        }
        this.applyEvent(payload);
      });

      source.onerror = () => {
        if (this.complete) {
          source.close();
        }
      };
    },

    startTicker() {
      if (this._tickTimer) return;
      this._tickTimer = setInterval(() => {
        this.nowMs = Date.now();
        this.refreshTimers();
      }, 250);
    },

    stopTicker() {
      if (this._tickTimer) {
        clearInterval(this._tickTimer);
        this._tickTimer = null;
      }
    },

    parseTs(iso) {
      if (!iso) return null;
      const ms = Date.parse(iso);
      return Number.isNaN(ms) ? null : ms;
    },

    formatSeconds(sec) {
      if (sec == null || Number.isNaN(sec) || sec < 0) return "";
      return `${Math.floor(sec)}s`;
    },

    refreshTimers() {
      for (const stage of this.stages) {
        if (stage.durationSeconds != null) {
          stage.timerLabel = this.formatSeconds(stage.durationSeconds);
        } else if (stage.status === "started" && stage.startedAtMs != null) {
          stage.timerLabel = this.formatSeconds(
            (this.nowMs - stage.startedAtMs) / 1000
          );
        } else {
          stage.timerLabel = "";
        }
      }

      if (this.totalDurationSeconds != null) {
        this.totalTimerLabel = this.formatSeconds(this.totalDurationSeconds);
      } else if (this.pipelineStartedAtMs != null) {
        this.totalTimerLabel = this.formatSeconds(
          (this.nowMs - this.pipelineStartedAtMs) / 1000
        );
      } else {
        this.totalTimerLabel = "";
      }
    },

    freezeTotalFromStages() {
      if (this.totalDurationSeconds != null) return;
      if (this.pipelineStartedAtMs == null) return;
      let endMs = null;
      for (const stage of this.stages) {
        if (stage.startedAtMs != null && stage.durationSeconds != null) {
          const stageEnd = stage.startedAtMs + stage.durationSeconds * 1000;
          if (endMs == null || stageEnd > endMs) endMs = stageEnd;
        }
      }
      if (endMs != null) {
        this.totalDurationSeconds = Math.max(
          0,
          (endMs - this.pipelineStartedAtMs) / 1000
        );
      }
    },

    applyEvent(event, { fromHistory = false } = {}) {
      if (!event) return;
      this.connecting = false;

      const ts = this.parseTs(event.created_at);

      if (event.stage_key && event.stage_key !== "pipeline_error") {
        let stage = this.stages.find((item) => item.key === event.stage_key);
        const isStart = event.status === "started";
        if (!stage && (isStart || fromHistory)) {
          stage = {
            key: event.stage_key,
            label:
              typeof atrPipelineStageLabel === "function"
                ? atrPipelineStageLabel(event.stage_key, event.stage_label || event.stage_key)
                : event.stage_label || event.stage_key,
            status: "pending",
            detail: null,
            startedAtMs: null,
            durationSeconds: null,
            workSeconds: null,
            timerLabel: "",
          };
          this.stages.push(stage);
        }
        if (!stage) {
          return;
        }
        if (stage) {
          if (event.status === "started") {
            stage.status = "started";
            if (ts != null) {
              stage.startedAtMs = ts;
              stage.durationSeconds = null;
              if (
                this.pipelineStartedAtMs == null ||
                ts < this.pipelineStartedAtMs
              ) {
                this.pipelineStartedAtMs = ts;
              }
            }
          } else if (
            event.status === "passed" ||
            event.status === "failed" ||
            event.status === "warning"
          ) {
            stage.status = event.status;
            if (ts != null && stage.startedAtMs != null) {
              // Elapsed includes demo floor padding (started→passed timestamps).
              stage.durationSeconds = Math.max(
                0,
                (ts - stage.startedAtMs) / 1000
              );
            } else if (
              event.work_seconds != null &&
              !Number.isNaN(Number(event.work_seconds))
            ) {
              stage.durationSeconds = Number(event.work_seconds);
            }
            if (
              event.work_seconds != null &&
              !Number.isNaN(Number(event.work_seconds))
            ) {
              stage.workSeconds = Number(event.work_seconds);
            }
          } else if (event.status) {
            stage.status = event.status;
          }

          if (event.stage_label) {
            stage.label =
              typeof atrPipelineStageLabel === "function"
                ? atrPipelineStageLabel(event.stage_key, event.stage_label)
                : event.stage_label;
          }
          if (Object.prototype.hasOwnProperty.call(event, "detail")) {
            stage.detail = event.detail;
          }

          if (!fromHistory) {
            this.$nextTick(() => this.scrollToActiveStage());
          }
        }
      }

      if (event.pipeline_complete) {
        this.complete = true;
        this.awaitingVehicleConfirmation = Boolean(
          event.awaiting_vehicle_confirmation
        );
        this.halted = Boolean(event.halted) || this.awaitingVehicleConfirmation;
        if (event.halt_message) {
          this.haltMessage = event.halt_message;
        }
        if (event.redirect) {
          this.estimateUrl = event.redirect;
        }
        if (ts != null && this.pipelineStartedAtMs != null) {
          this.totalDurationSeconds = Math.max(
            0,
            (ts - this.pipelineStartedAtMs) / 1000
          );
        } else {
          this.freezeTotalFromStages();
        }
        this.refreshTimers();
        this.stopTicker();
        if (this._source) {
          this._source.close();
          this._source = null;
        }
        this.$nextTick(() => this.scrollToActiveStage({ instant: true }));
        if (!this.awaitingVehicleConfirmation) {
          window.dispatchEvent(
            new CustomEvent("ai-tribe:pipeline-complete", {
              detail: { claimId: this.claimId, event },
            })
          );
        }
        return;
      }

      if (!fromHistory) {
        this.refreshTimers();
      }
    },

    iconClass(stage) {
      if (this.isFocusStage(stage)) {
        return "border-gold/60 bg-gold/20";
      }
      switch (stage.status) {
        case "started":
          return "border-gold/50 bg-gold/15";
        case "passed":
          return "border-emerald-500/40 bg-emerald-500/10";
        case "failed":
          return "border-amber-400/40 bg-amber-500/10";
        case "warning":
          return "border-amber-400/35 bg-amber-500/10";
        default:
          return "border-navy/10 bg-canvas dark:border-white/10 dark:bg-ink/70";
      }
    },

    labelClass(stage) {
      if (this.isFocusStage(stage)) {
        return "text-gold";
      }
      if (stage.status === "pending") {
        return "text-navy/40 dark:text-mist/35";
      }
      return "text-navy dark:text-mist";
    },

    checkClass(stage) {
      return this.isFocusStage(stage)
        ? "text-gold"
        : "text-emerald-700 dark:text-emerald-400";
    },

    progressMapLabel(key, fallback) {
      if (typeof atrT === "function") {
        const text = atrT(key);
        if (text && text !== key) return text;
      }
      return fallback;
    },

    progressMapFilename() {
      const raw = String(this.claimReference || (this.claimId ? `claim-${this.claimId}` : "claim"));
      const slug = raw.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "claim";
      return `${slug}-progress-map.png`;
    },

    downloadProgressMap() {
      const stages = this.stages || [];
      if (!stages.length || this.downloadingProgressMap) return;

      this.downloadingProgressMap = true;
      try {
        const t = (key, fallback) => this.progressMapLabel(key, fallback);
        const title = t("processing.progress_map", "Progress map");
        const claimLabel = String(this.claimReference || (this.claimId ? `Claim ${this.claimId}` : ""));
        const elapsedPrefix = t("processing.elapsed", "Elapsed");
        const elapsed = this.totalTimerLabel ? `${elapsedPrefix} ${this.totalTimerLabel}` : "";

        const statusLabel = (status) => {
          switch (status) {
            case "started":
              return t("processing.stage_status.started", "In progress");
            case "passed":
              return t("processing.stage_status.passed", "Complete");
            case "failed":
              return t("processing.stage_status.failed", "Failed");
            case "warning":
              return t("processing.stage_status.warning", "Warning");
            default:
              return t("processing.stage_status.pending", "Pending");
          }
        };

        const wrapText = (ctx, text, maxWidth) => {
          const words = String(text || "").split(/\s+/).filter(Boolean);
          if (!words.length) return [];
          const lines = [];
          let line = "";
          for (const word of words) {
            const test = line ? `${line} ${word}` : word;
            if (ctx.measureText(test).width > maxWidth && line) {
              lines.push(line);
              line = word;
            } else {
              line = test;
            }
          }
          if (line) lines.push(line);
          return lines;
        };

        const cssWidth = 900;
        const padX = 48;
        const padY = 40;
        const textMax = cssWidth - padX * 2 - 56;
        const lineGap = 6;
        const rowGap = 18;
        const scale = 2;

        const measureCanvas = document.createElement("canvas");
        const measureCtx = measureCanvas.getContext("2d");
        if (!measureCtx) return;
        measureCtx.font = "16px Inter, Segoe UI, system-ui, sans-serif";

        const rowLayouts = stages.map((stage, index) => {
          measureCtx.font = "600 16px Inter, Segoe UI, system-ui, sans-serif";
          const timer = stage.timerLabel ? ` — ${stage.timerLabel}` : "";
          const titleLines = wrapText(measureCtx, `${stage.label || stage.key}${timer}`, textMax);
          measureCtx.font = "13px Inter, Segoe UI, system-ui, sans-serif";
          const statusLines = wrapText(measureCtx, statusLabel(stage.status), textMax);
          const detailText =
            stage.detail && stage.key !== "vehicle_confirmation" ? String(stage.detail) : "";
          const detailLines = detailText ? wrapText(measureCtx, detailText, textMax) : [];
          const height =
            8 +
            titleLines.length * 22 +
            statusLines.length * 18 +
            detailLines.length * 18 +
            (detailLines.length ? lineGap : 0);
          return { stage, index, titleLines, statusLines, detailLines, height };
        });

        let contentHeight = 72;
        rowLayouts.forEach((row, i) => {
          contentHeight += row.height;
          if (i < rowLayouts.length - 1) contentHeight += rowGap;
        });
        contentHeight += 36;

        const cssHeight = Math.max(360, padY * 2 + contentHeight);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(cssWidth * scale);
        canvas.height = Math.round(cssHeight * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.scale(scale, scale);

        ctx.fillStyle = "#f4f6f8";
        ctx.fillRect(0, 0, cssWidth, cssHeight);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(24, 24, cssWidth - 48, cssHeight - 48);
        ctx.strokeStyle = "#d7dce3";
        ctx.lineWidth = 1;
        ctx.strokeRect(24.5, 24.5, cssWidth - 49, cssHeight - 49);

        ctx.fillStyle = "#eef1f4";
        ctx.fillRect(25, 25, cssWidth - 50, 86);

        ctx.fillStyle = "#001f3f";
        ctx.font = "700 22px Inter, Segoe UI, system-ui, sans-serif";
        ctx.fillText(title, padX, 58);
        ctx.fillStyle = "#111827";
        ctx.font = "14px Inter, Segoe UI, system-ui, sans-serif";
        ctx.fillText(claimLabel, padX, 82);
        if (elapsed) {
          ctx.fillStyle = "#1d4ed8";
          ctx.font = "13px Inter, Segoe UI, system-ui, sans-serif";
          ctx.fillText(elapsed, padX, 102);
        }

        let y = 140;
        rowLayouts.forEach((row, i) => {
          const cy = y + 12;
          ctx.beginPath();
          ctx.arc(padX + 12, cy, 11, 0, Math.PI * 2);
          ctx.fillStyle = "#ffffff";
          ctx.fill();
          ctx.strokeStyle = "#001f3f";
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.fillStyle = "#001f3f";
          ctx.font = "600 11px Inter, Segoe UI, system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(String(row.index + 1), padX + 12, cy + 4);
          ctx.textAlign = "left";

          if (i < rowLayouts.length - 1) {
            ctx.strokeStyle = "#d1d5db";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(padX + 12, cy + 14);
            ctx.lineTo(padX + 12, y + row.height + rowGap - 4);
            ctx.stroke();
          }

          const textX = padX + 40;
          let ty = y + 8;
          ctx.fillStyle = "#111827";
          ctx.font = "600 16px Inter, Segoe UI, system-ui, sans-serif";
          row.titleLines.forEach((line) => {
            ctx.fillText(line, textX, ty + 12);
            ty += 22;
          });
          ctx.fillStyle = "#1d4ed8";
          ctx.font = "13px Inter, Segoe UI, system-ui, sans-serif";
          row.statusLines.forEach((line) => {
            ctx.fillText(line, textX, ty + 10);
            ty += 18;
          });
          if (row.detailLines.length) {
            ty += lineGap;
            ctx.fillStyle = "#374151";
            ctx.font = "13px Inter, Segoe UI, system-ui, sans-serif";
            row.detailLines.forEach((line) => {
              ctx.fillText(line, textX, ty + 10);
              ty += 18;
            });
          }
          y += row.height + rowGap;
        });

        ctx.fillStyle = "#6b7280";
        ctx.font = "11px Inter, Segoe UI, system-ui, sans-serif";
        ctx.fillText("Tradentical – AI Insurance Tribe", padX, cssHeight - 36);

        const link = document.createElement("a");
        link.href = canvas.toDataURL("image/png");
        link.download = this.progressMapFilename();
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        this.downloadingProgressMap = false;
      }
    },

    async requestReview() {
      if (!this.claimId || this.reviewSent) return;
      try {
        const response = await fetch(
          `/api/pipeline/${this.claimId}/request-review`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { Accept: "application/json" },
          }
        );
        if (response.ok) {
          this.reviewSent = true;
          this.haltMessage =
            "This claim has been sent for manual review. A surveyor will take it from here.";
        }
      } catch (_err) {
        // Keep the button available if the request fails.
      }
    },

    async submitVehicleConfirmation() {
      if (!this.claimId || this.confirmSubmitting) return;
      const make = (this.confirmMake || "").trim();
      const model = (this.confirmModel || "").trim();
      if (!make || !model) return;

      this.confirmSubmitting = true;
      try {
        const response = await fetch(
          `/api/pipeline/${this.claimId}/confirm-vehicle`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ make, model }),
          }
        );
        if (!response.ok) return;

        this.awaitingVehicleConfirmation = false;
        this.halted = false;
        this.complete = false;
        this.connecting = true;
        this.connect();
      } catch (_err) {
        // Keep form available on failure.
      } finally {
        this.confirmSubmitting = false;
      }
    },
  };
}
