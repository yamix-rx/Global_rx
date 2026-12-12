import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';

// =========================================================
// DESCARGAS ACTIVAS ALMACENADAS EN MEMORIA RAM
// =========================================================
const activeDownloads = new Map();

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Tiempo máximo para conservar un trabajo en memoria.
const JOB_EXPIRATION_MS = 60 * 60 * 1000; // 1 hora

// =========================================================
// OBTENER FORMATO SEGÚN LA CALIDAD SELECCIONADA
// =========================================================
function obtenerFormatoVideo(quality) {
  const formatos = {
    // Intenta primero MP4 + M4A para mayor compatibilidad.
    // Si no existe, utiliza el mejor formato disponible.
    best: [
      'bestvideo[ext=mp4]+bestaudio[ext=m4a]',
      'bestvideo+bestaudio',
      'best[ext=mp4]',
      'best'
    ].join('/'),

    '1080': [
      'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]',
      'bestvideo[height<=1080]+bestaudio',
      'best[height<=1080][ext=mp4]',
      'best[height<=1080]',
      'best'
    ].join('/'),

    '720': [
      'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]',
      'bestvideo[height<=720]+bestaudio',
      'best[height<=720][ext=mp4]',
      'best[height<=720]',
      'best'
    ].join('/'),

    '480': [
      'bestvideo[height<=480][ext=mp4]+bestaudio[ext=m4a]',
      'bestvideo[height<=480]+bestaudio',
      'best[height<=480][ext=mp4]',
      'best[height<=480]',
      'best'
    ].join('/')
  };

  return formatos[quality] || formatos.best;
}

// =========================================================
// LIMPIAR EL TÍTULO PARA USARLO COMO NOMBRE DE ARCHIVO
// =========================================================
function limpiarNombreArchivo(rawTitle) {
  const title = String(rawTitle || '')
    // Elimina caracteres no permitidos en Windows.
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '')
    // Evita espacios repetidos.
    .replace(/\s+/g, ' ')
    // Evita puntos y espacios al final.
    .replace(/[.\s]+$/g, '')
    .trim()
    .substring(0, 100);

  return title || `archivo_${Date.now()}`;
}

// =========================================================
// ACTUALIZAR EL PROGRESO DE UNA DESCARGA
// =========================================================
function actualizarProgreso(jobId, text) {
  const matches = text.matchAll(/(\d{1,3}(?:\.\d+)?)%/g);
  let ultimoPorcentaje = null;

  for (const match of matches) {
    ultimoPorcentaje = Number.parseFloat(match[1]);
  }

  if (ultimoPorcentaje === null || Number.isNaN(ultimoPorcentaje)) {
    return;
  }

  const job = activeDownloads.get(jobId);

  if (
    !job ||
    job.status === 'completed' ||
    job.status === 'error' ||
    job.status === 'cancelled'
  ) {
    return;
  }

  job.progress = Math.min(Math.max(ultimoPorcentaje, 0), 99);
  job.status = 'processing';
  job.updatedAt = Date.now();

  activeDownloads.set(jobId, job);
}

// =========================================================
// BUSCAR EL ARCHIVO FINAL PRODUCIDO POR YT-DLP
// =========================================================
function buscarArchivoFinal(tempDir, jobId, extensionEsperada) {
  if (!fs.existsSync(tempDir)) {
    return null;
  }

  const prefix = `${jobId}_`;

  const archivos = fs
    .readdirSync(tempDir)
    .filter((archivo) => archivo.startsWith(prefix))
    .filter((archivo) => {
      const extension = path.extname(archivo).toLowerCase();

      if (extensionEsperada === '.mp3') {
        return extension === '.mp3';
      }

      if (extensionEsperada === '.mp4') {
        return extension === '.mp4';
      }

      return true;
    })
    .map((archivo) => {
      const filePath = path.join(tempDir, archivo);
      const stats = fs.statSync(filePath);

      return {
        archivo,
        filePath,
        modifiedAt: stats.mtimeMs
      };
    })
    .sort((a, b) => b.modifiedAt - a.modifiedAt);

  return archivos[0] || null;
}

// =========================================================
// ELIMINAR ARCHIVOS TEMPORALES DE UN TRABAJO
// =========================================================
function eliminarArchivosDelTrabajo(tempDir, jobId) {
  try {
    if (!fs.existsSync(tempDir)) {
      return;
    }

    const prefix = `${jobId}_`;

    for (const archivo of fs.readdirSync(tempDir)) {
      if (!archivo.startsWith(prefix)) {
        continue;
      }

      const filePath = path.join(tempDir, archivo);

      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch (error) {
        console.error(`No se pudo eliminar ${filePath}:`, error);
      }
    }
  } catch (error) {
    console.error('Error limpiando archivos temporales:', error);
  }
}

// =========================================================
// PROGRAMAR LA ELIMINACIÓN DE UN TRABAJO
// =========================================================
function programarLimpiezaTrabajo(jobId, tempDir) {
  const timer = setTimeout(() => {
    eliminarArchivosDelTrabajo(tempDir, jobId);
    activeDownloads.delete(jobId);
  }, JOB_EXPIRATION_MS);

  // Permite que el servidor pueda cerrarse sin esperar al temporizador.
  timer.unref?.();
}

// =========================================================
// OBTENER MENSAJE DE ERROR MÁS AMIGABLE
// =========================================================
function obtenerMensajeError(errorProceso, code) {
  const error = errorProceso.trim();

  if (/unsupported url/i.test(error)) {
    return 'La plataforma o el enlace proporcionado no es compatible.';
  }

  if (/video unavailable/i.test(error)) {
    return 'El video no está disponible, es privado o fue eliminado.';
  }

  if (/private video/i.test(error)) {
    return 'El video es privado y no puede descargarse sin autenticación.';
  }

  if (/sign in to confirm/i.test(error)) {
    return 'La plataforma solicita iniciar sesión para acceder a este contenido.';
  }

  if (/ffmpeg.*not found/i.test(error)) {
    return 'No se encontró FFmpeg. Verifica que ffmpeg.exe esté en la carpeta principal.';
  }

  if (/unable to download webpage/i.test(error)) {
    return 'No se pudo acceder al enlace. Revisa tu conexión o intenta nuevamente.';
  }

  if (/requested format is not available/i.test(error)) {
    return 'La calidad seleccionada no está disponible para este contenido.';
  }

  if (error) {
    // No enviamos un mensaje excesivamente largo al navegador.
    return error.substring(0, 1000);
  }

  return `La descarga terminó con el código de error ${code}.`;
}

// =========================================================
// CONTROLADOR GET
// =========================================================
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');

  const tempDir = path.join(process.cwd(), 'temp_downloads');
  const ytDlpPath = path.join(process.cwd(), 'yt-dlp.exe');
  const ffmpegPath = path.join(process.cwd(), 'ffmpeg.exe');

  // =======================================================
  // 1. CONSULTAR PROGRESO
  // =======================================================
  if (action === 'progress') {
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        {
          status: 'not_found',
          error: 'Falta el identificador de la descarga.'
        },
        { status: 400 }
      );
    }

    const job = activeDownloads.get(id);

    if (!job) {
      return NextResponse.json(
        {
          status: 'not_found',
          error: 'La descarga no existe o ya expiró.'
        },
        { status: 404 }
      );
    }

    const {
      process: procesoInterno,
      pid: pidInterno,
      filePath,
      ...datosPublicos
    } = job;

    return NextResponse.json(datosPublicos);
  }

  // =======================================================
  // CANCELAR DESCARGA
  // =======================================================
  if (action === 'cancel') {
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'Falta el identificador de la descarga.' },
        { status: 400 }
      );
    }

    const job = activeDownloads.get(id);

    if (!job) {
      return NextResponse.json(
        { error: 'La descarga no existe o ya terminó.' },
        { status: 404 }
      );
    }

    if (
      job.status === 'completed' ||
      job.status === 'error' ||
      job.status === 'cancelled'
    ) {
      return NextResponse.json(
        {
          error: 'La descarga ya no se puede cancelar.',
          status: job.status
        },
        { status: 409 }
      );
    }

    try {
      // Marcamos primero el trabajo como cancelado para evitar que
      // los últimos mensajes de yt-dlp vuelvan a cambiar su estado.
      job.status = 'cancelled';
      job.progress = 0;
      job.error = '';
      job.updatedAt = Date.now();

      activeDownloads.set(id, job);

      if (job.process && !job.process.killed) {
        /*
          En Windows, taskkill también detiene los procesos secundarios
          de FFmpeg que haya iniciado yt-dlp.
        */
        if (process.platform === 'win32' && job.pid) {
          const taskkill = spawn(
            'taskkill',
            ['/PID', String(job.pid), '/T', '/F'],
            {
              windowsHide: true,
              shell: false
            }
          );

          taskkill.on('error', (error) => {
            console.error(
              `No se pudo ejecutar taskkill para ${id}:`,
              error
            );
          });
        } else {
          job.process.kill('SIGTERM');
        }
      }

      job.process = null;
      job.pid = null;
      activeDownloads.set(id, job);

      // La eliminación se vuelve a intentar cuando el proceso emita close.
      eliminarArchivosDelTrabajo(tempDir, id);

      const timer = setTimeout(() => {
        activeDownloads.delete(id);
      }, 30000);

      timer.unref?.();

      return NextResponse.json({
        message: 'Descarga cancelada correctamente.',
        status: 'cancelled'
      });
    } catch (error) {
      console.error('Error cancelando la descarga:', error);

      return NextResponse.json(
        { error: 'No se pudo cancelar la descarga.' },
        { status: 500 }
      );
    }
  }

  // =======================================================
  // 2. ENTREGAR EL ARCHIVO FINAL
  // =======================================================
  if (action === 'download') {
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'Falta el identificador de la descarga.' },
        { status: 400 }
      );
    }

    const job = activeDownloads.get(id);

    if (!job) {
      return NextResponse.json(
        { error: 'La descarga no existe o ya expiró.' },
        { status: 404 }
      );
    }

    if (job.status !== 'completed') {
      return NextResponse.json(
        {
          error: 'El archivo todavía no está listo.',
          status: job.status,
          progress: job.progress
        },
        { status: 409 }
      );
    }

    if (!job.filePath || !fs.existsSync(job.filePath)) {
      activeDownloads.delete(id);

      return NextResponse.json(
        { error: 'El archivo expiró, fue eliminado o no pudo encontrarse.' },
        { status: 404 }
      );
    }

    try {
      const fileBuffer = fs.readFileSync(job.filePath);
      const extension = path.extname(job.filename).toLowerCase();

      const contentType =
        extension === '.mp3'
          ? 'audio/mpeg'
          : extension === '.mp4'
            ? 'video/mp4'
            : 'application/octet-stream';

      const headers = new Headers();

      headers.set('Content-Type', contentType);
      headers.set('Content-Length', fileBuffer.length.toString());
      headers.set('Cache-Control', 'no-store');

      // filename sirve como respaldo y filename* conserva caracteres UTF-8.
      const fallbackFilename = job.filename
        .replace(/[^\x20-\x7E]/g, '')
        .replace(/["\\]/g, '_');

      headers.set(
        'Content-Disposition',
        `attachment; filename="${fallbackFilename}"; filename*=UTF-8''${encodeURIComponent(job.filename)}`
      );

      // La respuesta ya tiene el archivo cargado en memoria.
      // Puede eliminarse unos segundos después.
      activeDownloads.delete(id);

      const timer = setTimeout(() => {
        eliminarArchivosDelTrabajo(tempDir, id);
      }, 20000);

      timer.unref?.();

      return new NextResponse(fileBuffer, {
        status: 200,
        headers
      });
    } catch (error) {
      console.error('Error entregando el archivo:', error);

      return NextResponse.json(
        { error: 'No se pudo entregar el archivo descargado.' },
        { status: 500 }
      );
    }
  }

  // =======================================================
  // 3. INICIAR UNA NUEVA DESCARGA
  // =======================================================
  const url = searchParams.get('url')?.trim();
  const type = searchParams.get('type') || 'video';
  const quality = searchParams.get('quality') || 'best';
  const rawTitle =
    searchParams.get('title') || `archivo_${Date.now()}`;

  if (!url) {
    return NextResponse.json(
      { error: 'Falta la URL del contenido.' },
      { status: 400 }
    );
  }

  try {
    const parsedUrl = new URL(url);

    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error('Protocolo no permitido');
    }
  } catch {
    return NextResponse.json(
      { error: 'La URL proporcionada no es válida.' },
      { status: 400 }
    );
  }

  const tiposPermitidos = ['video', 'audio'];

  if (!tiposPermitidos.includes(type)) {
    return NextResponse.json(
      { error: 'El tipo de descarga debe ser video o audio.' },
      { status: 400 }
    );
  }

  const calidadesPermitidas = ['best', '1080', '720', '480'];

  if (!calidadesPermitidas.includes(quality)) {
    return NextResponse.json(
      { error: 'La calidad seleccionada no es válida.' },
      { status: 400 }
    );
  }

  if (!fs.existsSync(ytDlpPath)) {
    return NextResponse.json(
      {
        error:
          'No se encontró yt-dlp.exe en la carpeta principal del proyecto.'
      },
      { status: 500 }
    );
  }

  if (!fs.existsSync(ffmpegPath)) {
    return NextResponse.json(
      {
        error:
          'No se encontró ffmpeg.exe en la carpeta principal del proyecto.'
      },
      { status: 500 }
    );
  }

  try {
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
  } catch (error) {
    console.error('No se pudo crear temp_downloads:', error);

    return NextResponse.json(
      { error: 'No se pudo crear la carpeta de descargas temporales.' },
      { status: 500 }
    );
  }

  const jobId = randomUUID();
  const safeTitle = limpiarNombreArchivo(rawTitle);

  activeDownloads.set(jobId, {
    status: 'starting',
    progress: 0,
    title: safeTitle,
    type,
    quality,
    createdAt: Date.now(),
    updatedAt: Date.now()
  });

  let args = [];
  let extensionEsperada = '';

  // El prefijo con jobId evita conflictos cuando se descargan
  // dos archivos con el mismo título.
  const outputTemplate = path.join(
    tempDir,
    `${jobId}_${safeTitle}.%(ext)s`
  );

  // =======================================================
  // CONFIGURACIÓN PARA AUDIO MP3
  // =======================================================
  if (type === 'audio') {
    extensionEsperada = '.mp3';

    args = [
      url,

      '--extract-audio',
      '--audio-format',
      'mp3',

      '--audio-quality',
      '0',

      '--ffmpeg-location',
      ffmpegPath,

      '--newline',
      '--no-playlist',
      '--no-part',

      '--output',
      outputTemplate
    ];
  }

  // =======================================================
  // CONFIGURACIÓN PARA VIDEO MP4
  // =======================================================
  if (type === 'video') {
    extensionEsperada = '.mp4';

    const formatoVideo = obtenerFormatoVideo(quality);

    console.log('==========================================');
    console.log(`Trabajo: ${jobId}`);
    console.log(`Título: ${safeTitle}`);
    console.log(`Calidad solicitada: ${quality}`);
    console.log(`Formato yt-dlp: ${formatoVideo}`);
    console.log('==========================================');

    args = [
      url,

      '--format',
      formatoVideo,

      // Une video y audio utilizando MP4 como contenedor.
      '--merge-output-format',
      'mp4',

      // Convierte el contenedor cuando sea necesario,
      // evitando una recodificación completa del video.
      '--remux-video',
      'mp4',

      '--ffmpeg-location',
      ffmpegPath,

      '--newline',
      '--no-playlist',
      '--no-part',

      '--output',
      outputTemplate
    ];
  }

  let errorProceso = '';
  let procesoFinalizado = false;

  try {
    const child = spawn(ytDlpPath, args, {
      windowsHide: true,
      shell: false
    });

    const jobActual = activeDownloads.get(jobId);

    if (jobActual) {
      jobActual.process = child;
      jobActual.pid = child.pid;
      activeDownloads.set(jobId, jobActual);
    }

    const procesarSalida = (data, esError = false) => {
      const text = data.toString();

      if (esError) {
        errorProceso += text;
        console.error(`[yt-dlp ${jobId}]`, text);
      } else {
        console.log(`[yt-dlp ${jobId}]`, text);
      }

      actualizarProgreso(jobId, text);
    };

    child.stdout.on('data', (data) => {
      procesarSalida(data, false);
    });

    child.stderr.on('data', (data) => {
      procesarSalida(data, true);
    });

    child.on('error', (error) => {
      if (procesoFinalizado) {
        return;
      }

      procesoFinalizado = true;

      console.error('No se pudo ejecutar yt-dlp:', error);

      const job = activeDownloads.get(jobId);

      if (job?.status === 'cancelled') {
        eliminarArchivosDelTrabajo(tempDir, jobId);
        return;
      }

      if (job) {
        job.status = 'error';
        job.progress = 0;
        job.error =
          'No se pudo ejecutar yt-dlp.exe. Verifica que el archivo exista y tenga permisos.';
        job.updatedAt = Date.now();

        activeDownloads.set(jobId, job);
      }

      programarLimpiezaTrabajo(jobId, tempDir);
    });

    child.on('close', (code) => {
      if (procesoFinalizado) {
        return;
      }

      procesoFinalizado = true;

      const job = activeDownloads.get(jobId);

      if (!job) {
        return;
      }

      if (job.status === 'cancelled') {
        eliminarArchivosDelTrabajo(tempDir, jobId);
        return;
      }

      if (code === 0) {
        const archivoFinal = buscarArchivoFinal(
          tempDir,
          jobId,
          extensionEsperada
        );

        if (!archivoFinal) {
          job.status = 'error';
          job.progress = 0;
          job.error =
            'El proceso terminó, pero no se encontró el archivo final.';
          job.updatedAt = Date.now();

          activeDownloads.set(jobId, job);
          programarLimpiezaTrabajo(jobId, tempDir);
          return;
        }

        const nombreVisible = `${safeTitle}${extensionEsperada}`;

        job.status = 'completed';
        job.progress = 100;
        job.filename = nombreVisible;
        job.internalFilename = archivoFinal.archivo;
        job.filePath = archivoFinal.filePath;
        job.process = null;
        job.pid = null;
        job.updatedAt = Date.now();

        activeDownloads.set(jobId, job);

        console.log(
          `Descarga completada: ${archivoFinal.filePath}`
        );

        programarLimpiezaTrabajo(jobId, tempDir);
        return;
      }

      job.status = 'error';
      job.progress = 0;
      job.error = obtenerMensajeError(errorProceso, code);
      job.process = null;
      job.pid = null;
      job.updatedAt = Date.now();

      activeDownloads.set(jobId, job);

      console.error(
        `La descarga ${jobId} terminó con código ${code}.`
      );

      programarLimpiezaTrabajo(jobId, tempDir);
    });
  } catch (error) {
    console.error('Error iniciando yt-dlp:', error);

    const job = activeDownloads.get(jobId);

    if (job) {
      job.status = 'error';
      job.progress = 0;
      job.error = 'No se pudo iniciar el proceso de descarga.';
      job.updatedAt = Date.now();

      activeDownloads.set(jobId, job);
    }

    programarLimpiezaTrabajo(jobId, tempDir);

    return NextResponse.json(
      { error: 'No se pudo iniciar el proceso de descarga.' },
      { status: 500 }
    );
  }

  return NextResponse.json(
    {
      jobId,
      message: 'Descarga iniciada correctamente.',
      type,
      quality
    },
    { status: 202 }
  );
}