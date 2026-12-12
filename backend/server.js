import express from "express";
import cors from "cors";
import { spawn } from "node:child_process";
import { URL } from "node:url";
import { isIP } from "node:net";
import dns from "node:dns/promises";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";

const app = express();
app.use(express.json({ limit: "32kb" }));

const origins = (process.env.ALLOWED_ORIGINS || "https://global-rx.vercel.app")
  .split(",").map((value) => value.trim()).filter(Boolean);
app.use(cors({
  origin(origin, callback) {
    if (!origin || origins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed"));
  }
}));

const PORT = Number(process.env.PORT || 10000);
const TEMP_DIR = process.env.TEMP_DIR || "/tmp/global-rx-downloads";
const JOB_TTL_MS = 60 * 60 * 1000;
const MAX_CONCURRENT_JOBS = Number(process.env.MAX_CONCURRENT_JOBS || 1);
const jobs = new Map();
fs.mkdirSync(TEMP_DIR, { recursive: true });

function isPrivateAddress(address) {
  const value = address.toLowerCase();
  if (value === "::" || value === "::1" || value.startsWith("fc") ||
      value.startsWith("fd") || value.startsWith("fe80:") ||
      value.startsWith("::ffff:127.") || value.startsWith("::ffff:10.") ||
      value.startsWith("::ffff:192.168.")) return true;
  if (value.startsWith("::ffff:")) return isPrivateAddress(value.slice(7));
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 0 || parts[0] === 10 || parts[0] === 127 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) || parts[0] >= 224;
}

async function safeUrl(raw) {
  let parsed;
  try { parsed = new URL(String(raw || "")); } catch { throw new Error("La URL proporcionada no es válida."); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("Solo se permiten enlaces HTTP/HTTPS públicos.");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || isPrivateAddress(host)) {
    throw new Error("El destino indicado no está permitido.");
  }
  if (!isIP(host)) {
    const records = await dns.lookup(host, { all: true }).catch(() => []);
    if (!records.length || records.some((record) => isPrivateAddress(record.address))) {
      throw new Error("No se pudo validar un destino público para ese enlace.");
    }
  }
  return parsed.toString();
}

function runYtDlp(args, { timeoutMs = 90000, maxOutput = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > maxOutput) child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 1024 * 1024) stderr = stderr.slice(-1024 * 1024);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (code === 0) resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      else reject(new Error(stderr.trim() || `yt-dlp terminó con código ${code}`));
    });
  });
}

function cleanFilename(value) {
  return String(value || "archivo").replace(/[<>:"/\\|?*\u0000-\u001F]/g, "")
    .replace(/\s+/g, " ").replace(/[.\s]+$/g, "").trim().slice(0, 100) || "archivo";
}

function publicJob(job) {
  const { child, filePath, ...safe } = job;
  return safe;
}

function cleanupJob(id) {
  const job = jobs.get(id);
  if (job?.filePath) fs.rm(job.filePath, { force: true }, () => {});
  jobs.delete(id);
}

function scheduleCleanup(id) {
  const timer = setTimeout(() => cleanupJob(id), JOB_TTL_MS);
  timer.unref?.();
}

function friendlyError(message) {
  if (/unsupported url/i.test(message)) return "La plataforma o el enlace proporcionado no es compatible.";
  if (/private video/i.test(message)) return "El video es privado y requiere autenticación.";
  if (/video unavailable/i.test(message)) return "El video no está disponible, es privado o fue eliminado.";
  if (/sign in to confirm/i.test(message)) return "La plataforma solicita iniciar sesión para acceder a este contenido.";
  if (/requested format is not available/i.test(message)) return "La calidad seleccionada no está disponible para este contenido.";
  if (/ffmpeg.*not found/i.test(message)) return "No se encontró FFmpeg en el servidor.";
  return String(message || "No se pudo completar la descarga.").slice(-1000);
}

function progressFrom(text) {
  const matches = [...text.matchAll(/(\d{1,3}(?:\.\d+)?)%/g)];
  return matches.length ? Math.max(0, Math.min(99, Number(matches[matches.length - 1][1]))) : null;
}

app.get("/health", (_req, res) => res.json({ ok: true, service: "global-rx-backend" }));

// Mantiene el mismo contrato de respuesta que consume la interfaz Next.js.
app.post("/api/verificar", async (req, res) => {
  try {
    const url = await safeUrl(req.body?.url);
    const lower = url.toLowerCase();
    const isYouTube = lower.includes("youtube.com") || lower.includes("youtu.be");
    const isPlaylist = isYouTube && (lower.includes("list=") || lower.includes("/playlist"));
    const args = ["--dump-single-json", "--skip-download", "--no-warnings", "--no-check-certificates",
      "--user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/123.0.0.0 Safari/537.36",
      "--add-header", "Accept-Language:es-PE,es;q=0.9,en;q=0.8"];
    if (isPlaylist) args.push("--flat-playlist");
    else args.push("--no-playlist");
    if (lower.includes("tiktok.com")) args.push("--referer", "https://www.tiktok.com/");
    args.push(url);

    const { stdout } = await runYtDlp(args, { timeoutMs: 120000, maxOutput: 12 * 1024 * 1024 });
    const output = JSON.parse(stdout);
    const entries = output?._type === "playlist" && Array.isArray(output.entries)
      ? output.entries.filter(Boolean) : [output];
    const videos = entries.map((video) => {
      const formats = video?.formats || [];
      const heights = formats.filter((format) => format.vcodec && format.vcodec !== "none" && Number.isFinite(Number(format.height)))
        .map((format) => Number(format.height));
      const available = [1080, 720, 480].filter((height) => heights.includes(height)).map(String);
      return {
        url: video?.webpage_url || video?.original_url || video?.url || url,
        titulo: video?.title || video?.fulltitle || "Video sin título",
        autor: video?.uploader || video?.channel || output?.uploader || output?.channel || "Desconocido",
        miniatura: video?.thumbnail || output?.thumbnail || video?.thumbnails?.at?.(-1)?.url ||
          output?.thumbnails?.at?.(-1)?.url || "https://via.placeholder.com/640x360?text=No+Preview",
        duracion: Number(video?.duration) || Number(output?.duration) || null,
        resolucionMaxima: heights.length ? Math.max(...heights) : null,
        calidadesDisponibles: available,
        esPlaylist: entries.length > 1 || output?._type === "playlist"
      };
    });
    if (!videos.length) return res.status(404).json({ error: "No se encontraron videos en el enlace proporcionado." });
    return res.json({ videos });
  } catch (error) {
    const message = String(error?.message || "");
    console.error("Error verificando enlace:", message);
    return res.status(422).json({ error: friendlyError(message) });
  }
});

// Inicia trabajo en segundo plano y devuelve jobId inmediatamente.
app.get("/api/descargar", async (req, res) => {
  try {
    const url = await safeUrl(req.query.url);
    const type = req.query.type === "audio" ? "audio" : "video";
    const quality = ["best", "1080", "720", "480"].includes(String(req.query.quality)) ? String(req.query.quality) : "best";
    const title = cleanFilename(req.query.title);
    const active = [...jobs.values()].filter((job) => ["starting", "processing"].includes(job.status)).length;
    if (active >= MAX_CONCURRENT_JOBS) {
      return res.status(429).json({ error: "El servidor está ocupado. Espera a que termine la descarga actual." });
    }

    const id = randomUUID();
    const extension = type === "audio" ? ".mp3" : ".mp4";
    const outputTemplate = path.join(TEMP_DIR, `${id}_%(title).100B.%(ext)s`);
    const args = [url, "--newline", "--no-warnings", "--no-playlist", "--no-part", "--restrict-filenames",
      "--ffmpeg-location", "/usr/bin/ffmpeg", "--output", outputTemplate];

    if (type === "audio") args.push("--extract-audio", "--audio-format", "mp3", "--audio-quality", "0");
    else {
      const formats = {
        best: "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best",
        "1080": "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best[height<=1080][ext=mp4]/best[height<=1080]/best",
        "720": "bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio/best[height<=720][ext=mp4]/best[height<=720]/best",
        "480": "bestvideo[height<=480][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=480]+bestaudio/best[height<=480][ext=mp4]/best[height<=480]/best"
      };
      args.push("--format", formats[quality], "--merge-output-format", "mp4", "--remux-video", "mp4");
    }

    const job = { jobId: id, status: "starting", progress: 0, title, type, quality,
      createdAt: Date.now(), updatedAt: Date.now(), filename: null, error: "" };
    jobs.set(id, job);
    const child = spawn("yt-dlp", args, { stdio: ["ignore", "ignore", "pipe"] });
    job.child = child;
    job.status = "processing";
    job.updatedAt = Date.now();

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      const line = chunk.toString();
      stderr = (stderr + line).slice(-12000);
      const percent = progressFrom(line);
      if (percent !== null) job.progress = percent;
      job.updatedAt = Date.now();
    });
    child.on("error", (error) => {
      job.status = "error"; job.error = friendlyError(error.message);
      job.child = null; job.updatedAt = Date.now(); scheduleCleanup(id);
    });
    child.on("close", (code) => {
      if (job.status === "cancelled") { cleanupJob(id); return; }
      job.child = null; job.updatedAt = Date.now();
      if (code !== 0) {
        job.status = "error"; job.progress = 0; job.error = friendlyError(stderr);
        scheduleCleanup(id); return;
      }
      const files = fs.readdirSync(TEMP_DIR).filter((name) => name.startsWith(id + "_") && path.extname(name).toLowerCase() === extension);
      if (!files.length) {
        job.status = "error"; job.progress = 0; job.error = "El proceso terminó, pero no se encontró el archivo final.";
        scheduleCleanup(id); return;
      }
      const filenameOnDisk = files.map((name) => ({ name, mtime: fs.statSync(path.join(TEMP_DIR, name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)[0].name;
      job.filePath = path.join(TEMP_DIR, filenameOnDisk);
      job.filename = `${title}${extension}`;
      job.status = "completed"; job.progress = 100; job.updatedAt = Date.now();
      scheduleCleanup(id);
    });

    return res.status(202).json({ jobId: id, message: "Descarga iniciada correctamente.", type, quality });
  } catch (error) {
    return res.status(400).json({ error: friendlyError(error.message) });
  }
});

// Consultar progreso, cancelar o descargar el resultado.
app.get("/api/descargar/:action", async (req, res) => {
  const { action } = req.params;
  const id = String(req.query.id || "");
  const job = jobs.get(id);
  if (!id || !job) return res.status(404).json({ status: "not_found", error: "La descarga no existe o ya expiró." });

  if (action === "progress") return res.json(publicJob(job));

  if (action === "cancel") {
    if (!["starting", "processing"].includes(job.status)) {
      return res.status(409).json({ error: "La descarga ya no se puede cancelar.", status: job.status });
    }
    job.status = "cancelled"; job.progress = 0; job.updatedAt = Date.now();
    if (job.child && !job.child.killed) job.child.kill("SIGTERM");
    return res.json({ message: "Descarga cancelada correctamente.", status: "cancelled" });
  }

  if (action === "download") {
    if (job.status !== "completed") return res.status(409).json({ error: "El archivo todavía no está listo.", status: job.status, progress: job.progress });
    if (!job.filePath || !fs.existsSync(job.filePath)) {
      cleanupJob(id);
      return res.status(404).json({ error: "El archivo expiró, fue eliminado o no pudo encontrarse." });
    }
    const filePath = job.filePath;
    const filename = job.filename || "descarga";
    const contentType = filename.endsWith(".mp3") ? "audio/mpeg" : "video/mp4";
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `attachment; filename="download${path.extname(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader("Cache-Control", "no-store");
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => { if (!res.headersSent) res.status(500).json({ error: "No se pudo leer el archivo descargado." }); else res.destroy(); });
    stream.on("close", () => cleanupJob(id));
    return stream.pipe(res);
  }

  return res.status(400).json({ error: "Acción no válida." });
});

app.get("/api/actualizar", async (_req, res) => {
  try {
    const { stdout } = await runYtDlp(["--version"], { timeoutMs: 15000, maxOutput: 10000 });
    return res.json({ version: stdout.split("\n")[0] || "desconocida" });
  } catch (error) {
    return res.status(500).json({ error: friendlyError(error.message) });
  }
});

app.post("/api/actualizar", async (_req, res) => {
  try {
    const before = await runYtDlp(["--version"], { timeoutMs: 15000, maxOutput: 10000 });
    const update = await runYtDlp(["-U"], { timeoutMs: 60000, maxOutput: 100000 });
    const after = await runYtDlp(["--version"], { timeoutMs: 15000, maxOutput: 10000 });
    const previousVersion = before.stdout.split("\n")[0] || null;
    const version = after.stdout.split("\n")[0] || previousVersion || "desconocida";
    return res.json({ success: true, version, previousVersion,
      message: version === previousVersion ? `yt-dlp ya estaba actualizado (${version}).` : `yt-dlp se actualizó correctamente a la versión ${version}.`,
      details: update.stdout || update.stderr || "" });
  } catch (error) {
    return res.status(500).json({ error: friendlyError(error.message) });
  }
});

app.use((error, _req, res, _next) => {
  if (error.message === "Origin not allowed") return res.status(403).json({ error: "Origen no permitido." });
  console.error(error);
  return res.status(500).json({ error: "Error interno del servidor." });
});

app.listen(PORT, "0.0.0.0", () => console.log(`Global_rx backend listening on ${PORT}`));
