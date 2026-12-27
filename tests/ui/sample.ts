import type { Page } from "@playwright/test";
import type { MediaInfo } from "../../src/lib/types";

export async function loadSample(page: Page) {
  const media: MediaInfo = {
    path: "/samples/input.mp4", size: 123456, formatName: "mov,mp4", formatLongName: "MP4",
    duration: 30, startTime: 0, bitRate: 1000000, attachments: 0, dataStreams: 0, chapters: 1, tags: {},
    video: [{
      index: 0, codec: "h264", codecLong: "H.264", profile: "High", level: 41,
      width: 1920, height: 1080, sar: "1:1", dar: "16:9", pixFmt: "yuv420p", bitDepth: 8,
      chroma: "420", alpha: false, rgb: false, colorRange: "tv", colorSpace: "bt709",
      colorTransfer: "bt709", colorPrimaries: "bt709", hdr: "sdr", masteringDisplay: null,
      contentLight: null, dolbyVision: null, rotation: 0, rFrameRate: null, avgFrameRate: null,
      fps: 30, vfr: false, fieldOrder: "progressive", interlaced: false, nbFrames: 900,
      duration: 30, bitRate: 800000, attachedPic: false, default: true, language: null, title: null,
    }],
    audio: [{ index: 1, codec: "aac", codecLong: "AAC", profile: "LC", channels: 2,
      channelLayout: "stereo", sampleRate: 48000, sampleFmt: "fltp", bitRate: 192000,
      duration: 30, language: "eng", title: "Studio voice", default: true }],
    subtitles: [{ index: 2, codec: "mov_text", language: "eng", title: "Captions", default: true, forced: false, bitmap: false }],
  };
  await page.evaluate(async (media) => {
    const url = performance.getEntriesByType("resource").map((r) => r.name).find((url) => new URL(url).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    api.probeFiles = async (paths: string[]) => paths.map((path) => ({ path, info: { ...media, path }, error: null }));
    api.keyframes = async () => [0, 10, 20];
    api.extractFrame = async () => "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  }, media);
  return media;
}
