import { create } from "zustand";
import { toast } from "sonner";
import { api, on } from "./api";
import { setLocale, t } from "./i18n";
import { isActive, type JobSpec } from "./types";
import { folderOutput } from "./batch";
import { audioPrefs } from "./audio";
import type {
  AppConfig,
  AppInfo,
  Capabilities,
  EncoderChoice,
  InitStatus,
  Job,
  JobSettings,
  ManifestStatus,
  MediaInfo,
  Preset,
  PreviewResult,
  QueueStatus,
  VideoCodec,
} from "./types";

export type View = "audio" | "convert" | "trim" | "mux" | "info" | "settings";

export interface VideoPick {
  codec: VideoCodec;
  encoder: string;
  level: number;
  quality: string;
  bytes: number;
}

export interface Staged {
  pick?: VideoPick;
  folder?: string;
  path: string;
  info: MediaInfo | null;
  error: string | null;
  preview: PreviewResult | null;
  loading: boolean;
}

/** Preview, trial and final submission must all resolve the same settings. */
export function stagedSettings(s: Staged, settings: JobSettings): JobSettings {
  const next = { ...settings, output: s.folder ? folderOutput(settings.output, s.folder) : settings.output };
  if (s.pick) {
    const { codec, encoder, level } = s.pick;
    next.video = { ...settings.video, codec, encoder, level, rate: { kind: "level" } };
  }
  return next;
}

function clearPick(s: Staged) {
  return s.pick ? { ...s, pick: undefined, preview: null } : s;
}

function needsAacFix(s: Staged) {
  return !!s.info && !!s.preview && !s.preview.ok && s.preview.issues.length > 0 &&
    s.preview.issues.every((issue) => issue.code === "audioIncompatible" && issue.fixes.some((f) => f.id === "audioTranscode"));
}

export function offerAac({ settings, staged, caps }: Pick<Store, "settings" | "staged" | "caps">) {
  return settings?.audio.mode === "copy" && settings.audio.onIncompatible === "ask" &&
    !!caps?.audioEncoders.includes("aac") && staged.some(needsAacFix) &&
    staged.every((s) => !s.info || s.preview?.ok || needsAacFix(s));
}

interface Store {
  init: InitStatus;
  caps: Capabilities | null;
  config: AppConfig | null;
  app: AppInfo | null;
  jobs: Record<string, Job>;
  order: string[];
  status: QueueStatus | null;
  manifest: ManifestStatus | null;
  presets: Preset[];
  presetId: string | null;
  settings: JobSettings | null;
  choice: EncoderChoice | null;
  staged: Staged[];
  submitting: boolean;
  view: View;
  pendingAudio: string[];
  dropActive: boolean;
  dropHandler: ((paths: string[]) => void) | null;
  closeRequest: number | null;

  boot: () => Promise<void>;
  setView: (v: View) => void;
  updateSettings: (fn: (s: JobSettings) => void) => void;
  applyPreset: (p: Preset) => void;
  addPaths: (paths: string[]) => Promise<void>;
  removeStaged: (path: string) => void;
  clearStaged: () => void;
  setPicks: (picks: Map<MediaInfo, VideoPick | undefined>) => void;
  startStaged: () => Promise<void>;
  setConfig: (fn: (c: AppConfig) => void) => void;
  refreshPresets: () => Promise<void>;
}

/** Settings are plain JSON; avoids structuredClone (Safari 15.4+) on older system WebKit. */
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function debounce(fn: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
}

export function applyTheme(theme: string) {
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") root.dataset.theme = theme;
  else delete root.dataset.theme;
}

// Collapse rapid slider changes and keep writes ordered across workspaces.
let saving = false;
let pending: AppConfig | undefined;
async function persist(config: AppConfig) {
  pending = config;
  if (saving) return;
  saving = true;
  while (pending) {
    const latest = pending;
    pending = undefined;
    try { await api.configSet(latest); }
    catch (error) { toast.error(String(error)); }
  }
  saving = false;
}

export async function importFiles(paths: string[], staged: string[], audio: boolean, dest?: string | null) {
  const { config, settings } = useStore.getState();
  const output = settings?.output;
  const dir = audio ? dest : output?.dir === "custom" ? output.customDir : null;
  const scan = await api.scanInputs(paths, !!config?.recursiveScan, audio, dir, config?.skipDuplicates === false ? undefined : staged);
  const have = new Set(staged);
  const files = [...new Set(scan.files)].filter(path => !have.has(path));
  const duplicates = (scan.skippedDuplicates ?? 0) + scan.files.length - files.length;
  const skipped: string[] = [];
  if (duplicates) skipped.push(t("batch.duplicates", { n: duplicates }));
  if (scan.skippedTemp) skipped.push(t("add.skippedTemp", { n: scan.skippedTemp }));
  if (scan.skippedOutputDirs) skipped.push(t("add.skippedOutput", { n: scan.skippedOutputDirs }));
  if (scan.skippedNonVideo && !audio) skipped.push(t("add.skippedNonVideo", { n: scan.skippedNonVideo }));
  if (scan.errors.length) toast.error(scan.errors[0]);
  if (skipped.length || (!files.length && !scan.errors.length)) {
    toast(files.length ? t("add.added", { n: files.length }) : t(audio ? "ac.nothing" : "add.nothing"),
      { description: skipped.join(t("common.listSeparator")) });
  }
  return files.map(path => ({ path, folder: scan.folders?.[path] }));
}

export async function submitBatch(specs: JobSpec[]) {
  const ids = await api.enqueue(specs, useStore.getState().config?.skipDuplicates !== false);
  const skipped = ids.filter(id => id === null).length;
  const n = ids.length - skipped;
  if (skipped) toast(t("batch.reused", { n: skipped }), { description: n ? t("queue.addedCount", { n }) : t("batch.redo") });
  else toast.success(t("queue.addedCount", { n }));
  return ids;
}

let previewSeq = 0;

export const useStore = create<Store>((set, get) => {
  const syncSettings = debounce(async () => {
    const { settings, staged, init } = get();
    if (!settings || init.kind !== "ready") return;
    const config = get().config;
    if (config && config.defaults !== settings) {
      const next = { ...config, defaults: settings };
      set({ config: next });
      void persist(next);
    }
    api.describeSettings(settings).then((choice) => set({ choice })).catch(() => {});
    const ready = staged.filter((s) => s.info);
    if (ready.length === 0) return;
    const seq = ++previewSeq;
    try {
      const results = await api.planPreview(ready.map(s => ({ path: s.path, settings: stagedSettings(s, settings) })));
      if (seq !== previewSeq) return; // a newer change superseded this one
      const byPath = new Map(results.map((r) => [r.path, r]));
      const requested = new Set(ready);
      set({ staged: get().staged.map((s) => (requested.has(s) && byPath.has(s.path) ? { ...s, preview: byPath.get(s.path)! } : s)) });
    } catch {
      /* the next settings change retries */
    }
  }, 160);

  const upsert = (job: Job) =>
    set((st) => {
      // Recovery can deliver the queue order before the first job event.
      const exists = job.id in st.jobs || st.order.includes(job.id);
      return { jobs: { ...st.jobs, [job.id]: job }, order: exists ? st.order : [...st.order, job.id] };
    });

  let listeners: Promise<void> | undefined;
  let bootId = 0;
  async function subscribe() {
    await on<Job>("fe://job", upsert);
    await on<string[]>("fe://removed", (ids) =>
      set((st) => {
        const jobs = { ...st.jobs };
        ids.forEach((id) => delete jobs[id]);
        return { jobs, order: st.order.filter((id) => !ids.includes(id)) };
      }),
    );
    await on<QueueStatus>("fe://queue", (status) => set({ status, order: status.order }));
    await on<ManifestStatus>("fe://manifest", (manifest) => set({ manifest }));
    await on<Capabilities>("fe://caps", (caps) => set({ caps }));
    await on<InitStatus>("fe://init", (init) => {
      set({ init });
      if (init.kind === "ready") get().boot();
    });
    await on<number>("fe://close-requested", (n) => set({ closeRequest: n }));
  }

  return {
    init: { kind: "pending" },
    caps: null,
    config: null,
    app: null,
    jobs: {},
    order: [],
    status: null,
    manifest: null,
    presets: [],
    presetId: null,
    settings: null,
    choice: null,
    staged: [],
    submitting: false,
    view: "convert",
    pendingAudio: [],
    dropActive: false,
    dropHandler: null,
    closeRequest: null,

    async boot() {
      // React remounts and backend-ready events can overlap startup. Only
      // the latest snapshot may replace preferences or queue state.
      const id = ++bootId;
      await (listeners ??= subscribe());
      if (id !== bootId) return;
      const b = await api.bootstrap();
      if (id !== bootId) return;
      setLocale(b.config.locale);
      applyTheme(b.config.theme);
      const jobs: Record<string, Job> = {};
      b.jobs.forEach((j) => (jobs[j.id] = j));
      set({
        init: b.init,
        caps: b.caps,
        config: { ...b.config, audioExport: audioPrefs(b.config.audioExport ?? {}) },
        app: b.app,
        jobs,
        order: b.status?.order ?? b.jobs.map((j) => j.id),
        status: b.status,
        manifest: b.manifest,
        presets: b.presets,
        settings: get().settings ?? b.config.defaults,
      });
      if (b.init.kind === "ready") syncSettings();
    },

    setView: (view) => set({ view }),

    updateSettings(fn) {
      const cur = get().settings;
      if (!cur) return;
      const next = clone(cur);
      fn(next);
      const staged = get().staged;
      const reset = staged.some(s => s.pick) && (JSON.stringify(next.video) !== JSON.stringify(cur.video)
        || next.output.container !== cur.output.container || next.subtitles.mode !== cur.subtitles.mode
        || JSON.stringify(next.audio) !== JSON.stringify(cur.audio));
      set({ settings: next, presetId: null, ...(reset && { staged: staged.map(clearPick) }) });
      syncSettings();
    },

    applyPreset(p) {
      const cur = get().settings;
      const next = clone(p.settings);
      // Keep where the user saves files unless the preset says otherwise.
      if (cur && p.builtin) next.output = { ...cur.output, container: next.output.container, nameTemplate: next.output.nameTemplate };
      set({ settings: next, presetId: p.id, staged: get().staged.map(clearPick) });
      syncSettings();
    },

    async addPaths(paths) {
      if (paths.length === 0) return;
      const fresh = await importFiles(paths, get().staged.map(s => s.path), false);
      const have = new Set(get().staged.map(s => s.path));
      const added: Staged[] = fresh.filter(f => !have.has(f.path))
        .map(f => ({ ...f, info: null, error: null, preview: null, loading: true }));
      if (!added.length) return;
      set((st) => ({ staged: [...st.staged, ...added] }));
      // Probe in small batches so the list fills in progressively.
      for (let i = 0; i < added.length; i += 4) {
        const batch = added.slice(i, i + 4);
        const entries = await api.probeFiles(batch.map(s => s.path));
        const byPath = new Map(entries.map((e) => [e.path, e]));
        set((st) => ({
          staged: st.staged.map((s) => {
            const e = batch.includes(s) && byPath.get(s.path);
            return e ? { ...s, info: e.info, error: e.error, loading: false } : s;
          }),
        }));
      }
      syncSettings();
    },

    removeStaged: (path) => set((st) => ({ staged: st.staged.filter((s) => s.path !== path) })),
    clearStaged: () => set({ staged: [] }),
    setPicks(picks) {
      set(st => ({ staged: st.staged.map(s => s.info && picks.has(s.info)
        ? { ...s, pick: picks.get(s.info), preview: null } : s) }));
      syncSettings();
    },

    async startStaged() {
      const { staged, settings, submitting } = get();
      if (!settings || submitting) return;
      const ready = staged.filter((s) => s.info);
      if (ready.length === 0) return;
      const useAac = offerAac(get());
      set({ submitting: true });
      try {
        const ids = await submitBatch(ready.map((s) => {
          const snapshot = clone(stagedSettings(s, settings));
          if (useAac && needsAacFix(s)) snapshot.audio.onIncompatible = "transcode";
          return { kind: "convert" as const, input: s.path, settings: snapshot };
        }));
        // The engine returns IDs in input order. Preview updates keep the probed
        // info object, but removing and re-importing a path creates a new one.
        const accepted = new Map(ready.filter((_, i) => ids[i] != null).map(s => [s.path, s.info]));
        set((st) => ({ staged: st.staged.filter(s => !s.info || accepted.get(s.path) !== s.info) }));
      } finally {
        set({ submitting: false });
      }
    },

    setConfig(fn) {
      const cur = get().config;
      if (!cur) return;
      const next = clone(cur);
      fn(next);
      set({ config: next });
      setLocale(next.locale);
      applyTheme(next.theme);
      void persist(next);
    },

    async refreshPresets() {
      set({ presets: await api.presetsList() });
    },
  };
});

/** Jobs in queue order (stable reference per change). */
export const selectOrdered = (st: Store) => st.order.map((id) => st.jobs[id]).filter(Boolean);

export function queueCounts(jobs: Job[]) {
  const counts = { running: 0, waiting: 0, needsInput: 0, failed: 0 };
  for (const { state } of jobs) {
    if (isActive(state)) counts.running++;
    else if (state === "waiting" || state === "needsInput" || state === "failed") counts[state]++;
  }
  return counts;
}
