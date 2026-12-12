import { NextResponse } from 'next/server';
import path from 'path';
import youtubedl from 'youtube-dl-exec';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Resoluciones que actualmente admite la ruta de descarga.
const CALIDADES_PERMITIDAS = [1080, 720, 480];

function obtenerCalidadesDisponibles(formats = []) {
  const alturasDisponibles = new Set(
    formats
      .filter((formato) => {
        const tieneVideo =
          formato.vcodec &&
          formato.vcodec !== 'none';

        const alturaValida =
          Number.isFinite(Number(formato.height));

        return tieneVideo && alturaValida;
      })
      .map((formato) => Number(formato.height))
  );

  return CALIDADES_PERMITIDAS
    .filter((altura) => alturasDisponibles.has(altura))
    .map(String);
}

function obtenerResolucionMaxima(formats = []) {
  const alturas = formats
    .filter(
      (formato) =>
        formato.vcodec &&
        formato.vcodec !== 'none' &&
        Number.isFinite(Number(formato.height))
    )
    .map((formato) => Number(formato.height));

  if (alturas.length === 0) {
    return null;
  }

  return Math.max(...alturas);
}

function obtenerMiniatura(video, output) {
  return (
    video?.thumbnail ||
    output?.thumbnail ||
    video?.thumbnails?.at?.(-1)?.url ||
    output?.thumbnails?.at?.(-1)?.url ||
    'https://via.placeholder.com/640x360?text=No+Preview'
  );
}

function construirVideo(video, output, urlOriginal, esPlaylist = false) {
  const formats = video?.formats || [];
  const calidadesDisponibles =
    obtenerCalidadesDisponibles(formats);

  return {
    url:
      video?.webpage_url ||
      video?.original_url ||
      video?.url ||
      urlOriginal,

    titulo:
      video?.title ||
      video?.fulltitle ||
      'Video sin título',

    autor:
      video?.uploader ||
      video?.channel ||
      output?.uploader ||
      output?.channel ||
      'Desconocido',

    miniatura: obtenerMiniatura(video, output),

    duracion:
      Number(video?.duration) ||
      Number(output?.duration) ||
      null,

    resolucionMaxima:
      obtenerResolucionMaxima(formats),

    calidadesDisponibles,

    esPlaylist
  };
}

export async function POST(request) {
  let url = '';

  try {
    const body = await request.json();
    url = String(body?.url || '').trim();

    if (!url) {
      return NextResponse.json(
        { error: 'Debes ingresar un enlace.' },
        { status: 400 }
      );
    }

    try {
      const enlace = new URL(url);

      if (!['http:', 'https:'].includes(enlace.protocol)) {
        throw new Error('Protocolo no permitido');
      }
    } catch {
      return NextResponse.json(
        { error: 'El enlace ingresado no es válido.' },
        { status: 400 }
      );
    }

    const binaryPath = path.join(
      process.cwd(),
      'yt-dlp.exe'
    );

    const dl = youtubedl.create(binaryPath);

    const urlLower = url.toLowerCase();

    const isYouTube =
      urlLower.includes('youtube.com') ||
      urlLower.includes('youtu.be');

    const esEnlacePlaylist =
      isYouTube &&
      (
        urlLower.includes('list=') ||
        urlLower.includes('/playlist')
      );

    const options = {
      dumpSingleJson: true,
      skipDownload: true,
      noWarnings: true,
      noCheckCertificate: true,

      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
        'AppleWebKit/537.36 (KHTML, like Gecko) ' +
        'Chrome/123.0.0.0 Safari/537.36',

      addHeader: [
        'Accept-Language:es-PE,es;q=0.9,en;q=0.8',
        'Sec-Fetch-Mode:navigate',
        'Sec-Fetch-Site:same-origin'
      ],

      jsRuntimes: 'deno',
      remoteComponents: 'ejs:github'
    };

    /*
      Las playlists se analizan en modo plano para evitar que yt-dlp
      consulte detalladamente todos los videos, lo cual podría tardar
      demasiado.

      En ese caso, las resoluciones exactas de cada elemento no estarán
      disponibles hasta iniciar su descarga.
    */
    if (esEnlacePlaylist) {
      options.flatPlaylist = true;
    }

    /*
      El referer de TikTok solamente debe enviarse cuando el enlace
      realmente pertenece a TikTok.
    */
    if (urlLower.includes('tiktok.com')) {
      options.referer = 'https://www.tiktok.com/';
    }

    console.log(
      `Verificando (${isYouTube ? 'YouTube' : 'Universal'}): ${url}`
    );

    const output = await dl(url, options);

    let resultados = [];

    if (
      output?._type === 'playlist' &&
      Array.isArray(output.entries)
    ) {
      resultados = output.entries
        .filter(Boolean)
        .map((video) =>
          construirVideo(
            video,
            output,
            url,
            true
          )
        );
    } else {
      resultados = [
        construirVideo(
          output,
          output,
          url,
          false
        )
      ];
    }

    if (resultados.length === 0) {
      return NextResponse.json(
        {
          error:
            'No se encontraron videos en el enlace proporcionado.'
        },
        { status: 404 }
      );
    }

    return NextResponse.json({
      videos: resultados
    });
  } catch (error) {
    console.error(
      'Error verificando:',
      error?.stderr ||
      error?.message ||
      error
    );

    let msg =
      'No se pudo analizar el enlace proporcionado.';

    const urlLower = url.toLowerCase();
    const detalleError = String(
      error?.stderr ||
      error?.message ||
      ''
    );

    if (urlLower.includes('tiktok.com')) {
      msg =
        'TikTok no permitió analizar el enlace. Intenta nuevamente en unos segundos.';
    } else if (
      /unsupported url/i.test(detalleError)
    ) {
      msg =
        'La plataforma o el enlace proporcionado no es compatible.';
    } else if (
      /private video/i.test(detalleError)
    ) {
      msg =
        'El video es privado y requiere autenticación.';
    } else if (
      /video unavailable/i.test(detalleError)
    ) {
      msg =
        'El video no está disponible, fue eliminado o tiene restricciones.';
    } else if (
      /sign in to confirm/i.test(detalleError)
    ) {
      msg =
        'La plataforma solicita iniciar sesión para acceder al contenido.';
    }

    return NextResponse.json(
      { error: msg },
      { status: 500 }
    );
  }
}