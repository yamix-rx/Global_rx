'use client';

import {
  useEffect,
  useRef,
  useState
} from 'react';

// =========================================================
// INTERFACES
// =========================================================
interface HistoryItem {
  url: string;
  titulo: string;
  miniatura: string;
  fecha: string;
  modo: string;
}

interface VideoInfo {
  url: string;
  miniatura: string;
  titulo: string;
  autor: string;
  esPlaylist?: boolean;
  duracion?: number | null;
  resolucionMaxima?: number | null;
  calidadesDisponibles?: string[];
}

type CalidadPorVideo = Record<string, string>;\n\nconst API_BASE = (process.env.NEXT_PUBLIC_BACKEND_URL || '').replace(/\\/$/, '');

// =========================================================
// FUNCIONES AUXILIARES
// =========================================================
function formatearDuracion(
  segundos?: number | null
) {
  if (
    segundos === null ||
    segundos === undefined ||
    !Number.isFinite(segundos) ||
    segundos < 0
  ) {
    return null;
  }

  const total = Math.floor(segundos);
  const horas = Math.floor(total / 3600);
  const minutos = Math.floor(
    (total % 3600) / 60
  );
  const segundosRestantes = total % 60;

  if (horas > 0) {
    return [
      horas,
      minutos.toString().padStart(2, '0'),
      segundosRestantes
        .toString()
        .padStart(2, '0')
    ].join(':');
  }

  return [
    minutos,
    segundosRestantes
      .toString()
      .padStart(2, '0')
  ].join(':');
}

function obtenerClaveVideo(
  video: VideoInfo,
  index: number
) {
  return `${index}-${video.url}`;
}

function obtenerTextoCalidad(calidad: string) {
  const etiquetas: Record<string, string> = {
    best: '🌟 Mejor calidad',
    '1080': '📺 Full HD (1080p)',
    '720': '📱 HD (720p)',
    '480': '📉 SD (480p)'
  };

  return etiquetas[calidad] || `${calidad}p`;
}

export default function Home() {
  const [activeTab, setActiveTab] =
    useState('youtube');

  const [url, setUrl] = useState('');

  const [listaVideos, setListaVideos] =
    useState<VideoInfo[]>([]);

  const [cargando, setCargando] =
    useState(false);

  const [descargando, setDescargando] =
    useState(false);

  const [progreso, setProgreso] =
    useState(0);

  const [error, setError] =
    useState('');

  const [mensajeExito, setMensajeExito] =
    useState('');

  const [versionYtDlp, setVersionYtDlp] =
    useState<string | null>(null);

  const [consultandoVersion, setConsultandoVersion] =
    useState(true);

  const [actualizandoYtDlp, setActualizandoYtDlp] =
    useState(false);

  const [
    calidadesPorVideo,
    setCalidadesPorVideo
  ] = useState<CalidadPorVideo>({});

  const [historial, setHistorial] =
    useState<HistoryItem[]>([]);

  const [jobActivo, setJobActivo] =
    useState<string | null>(null);

  const [cancelando, setCancelando] =
    useState(false);

  const resultadosRef = useRef<HTMLDivElement | null>(null);

  const intervaloDescargaRef = useRef<
    ReturnType<typeof setInterval> | null
  >(null);

  const timeoutMensajeRef = useRef<
    ReturnType<typeof setTimeout> | null
  >(null);
  // =======================================================
  // CARGAR HISTORIAL
  // =======================================================
  useEffect(() => {
    try {
      const guardado = localStorage.getItem(
        'download_historial'
      );

      if (guardado) {
        const datos = JSON.parse(guardado);

        if (Array.isArray(datos)) {
          setHistorial(datos);
        }
      }
    } catch (errorHistorial) {
      console.error(
        'No se pudo cargar el historial:',
        errorHistorial
      );
    }
  }, []);

  // Consulta la versión instalada de yt-dlp al abrir la página.
  useEffect(() => {
    const consultarVersionYtDlp = async () => {
      setConsultandoVersion(true);

      try {
        const respuesta = await fetch(`${API_BASE}/api/actualizar`, {
          method: 'GET',
          cache: 'no-store'
        });

        const contentType =
          respuesta.headers.get('content-type') || '';

        if (!contentType.includes('application/json')) {
          throw new Error(
            'El servidor devolvió una respuesta inválida.'
          );
        }

        const datos = await respuesta.json();

        if (!respuesta.ok) {
          throw new Error(
            datos.error ||
            'No se pudo consultar la versión de yt-dlp.'
          );
        }

        setVersionYtDlp(
          datos.version ? String(datos.version) : null
        );
      } catch (errorVersion) {
        console.error(
          'No se pudo consultar la versión de yt-dlp:',
          errorVersion
        );

        setVersionYtDlp(null);
      } finally {
        setConsultandoVersion(false);
      }
    };

    consultarVersionYtDlp();
  }, []);

  // Detiene la consulta de progreso si el componente se desmonta.
  useEffect(() => {
    return () => {
      if (intervaloDescargaRef.current) {
        clearInterval(intervaloDescargaRef.current);
        intervaloDescargaRef.current = null;
      }

      if (timeoutMensajeRef.current) {
        clearTimeout(timeoutMensajeRef.current);
        timeoutMensajeRef.current = null;
      }
    };
  }, []);

  const guardarEnHistorial = (
    info: VideoInfo,
    link: string,
    modo: string = activeTab
  ) => {
    const nuevoItem: HistoryItem = {
      url: link,
      titulo: info.titulo,
      miniatura: info.miniatura || '/placeholder.jpg',
      fecha: new Date().toLocaleString('es-PE', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }),
      modo
    };

    setHistorial((historialAnterior) => {
      const historialActualizado = [
        nuevoItem,
        ...historialAnterior.filter(
          (item) => item.url !== link
        )
      ].slice(0, 5);

      localStorage.setItem(
        'download_historial',
        JSON.stringify(historialActualizado)
      );

      return historialActualizado;
    });
  };

  const eliminarDelHistorial = (urlEliminar: string) => {
    const historialActualizado = historial.filter(
      (item) => item.url !== urlEliminar
    );

    setHistorial(historialActualizado);

    localStorage.setItem(
      'download_historial',
      JSON.stringify(historialActualizado)
    );
  };

  const limpiarHistorial = () => {
    setHistorial([]);
    localStorage.removeItem('download_historial');
  };

  const mostrarMensajeExito = (mensaje: string) => {
    if (timeoutMensajeRef.current) {
      clearTimeout(timeoutMensajeRef.current);
    }

    setMensajeExito(mensaje);

    timeoutMensajeRef.current = setTimeout(() => {
      setMensajeExito('');
      timeoutMensajeRef.current = null;
    }, 4000);
  };

  const pegarDesdePortapapeles =
    async () => {
      try {
        const texto =
          await navigator.clipboard.readText();

        setUrl(texto.trim());
      } catch (errorPortapapeles) {
        console.error(
          'Error al pegar:',
          errorPortapapeles
        );

        setError(
          'No se pudo leer el portapapeles. Puedes pegar el enlace manualmente.'
        );
      }
    };

  const theme =
    activeTab === 'youtube'
      ? {
          from: 'from-red-600',
          to: 'to-orange-500',
          glow: 'bg-red-600/20'
        }
      : {
          from: 'from-blue-600',
          to: 'to-purple-600',
          glow: 'bg-blue-600/20'
        };

  // =======================================================
  // ACTUALIZAR YT-DLP
  // =======================================================
  const actualizarYtDlp = async () => {
    if (
      actualizandoYtDlp ||
      descargando ||
      cancelando ||
      cargando
    ) {
      return;
    }

    setActualizandoYtDlp(true);
    setError('');
    setMensajeExito('');

    try {
      const respuesta = await fetch(`${API_BASE}/api/actualizar`, {
        method: 'POST',
        cache: 'no-store'
      });

      const contentType =
        respuesta.headers.get('content-type') || '';

      if (!contentType.includes('application/json')) {
        throw new Error(
          'El servidor devolvió una respuesta inválida al actualizar yt-dlp.'
        );
      }

      const datos = await respuesta.json();

      if (!respuesta.ok) {
        throw new Error(
          datos.error ||
          'No se pudo actualizar yt-dlp.'
        );
      }

      if (datos.version) {
        setVersionYtDlp(String(datos.version));
      }

      mostrarMensajeExito(
        datos.message ||
        'yt-dlp se actualizó correctamente.'
      );
    } catch (err: unknown) {
      console.error(
        'Error actualizando yt-dlp:',
        err
      );

      if (err instanceof Error) {
        setError(err.message);
      } else {
        setError(
          'No se pudo actualizar yt-dlp.'
        );
      }
    } finally {
      setActualizandoYtDlp(false);
    }
  };

  // =======================================================
  // CAMBIAR MODO
  // =======================================================
  const cambiarModo = (
    modo: string
  ) => {
    if (descargando) {
      return;
    }

    setActiveTab(modo);
    setListaVideos([]);
    setCalidadesPorVideo({});
    setUrl('');
    setError('');
    setProgreso(0);
  };

  const analizarEnlace = async (
    enlaceRecibido: string,
    modo?: string
  ) => {
    const enlace = enlaceRecibido.trim();

    if (!enlace) {
      setError('Debes ingresar un enlace.');
      return;
    }

    if (cargando || descargando) {
      return;
    }

    if (modo) {
      setActiveTab(modo);
    }

    setUrl(enlace);
    setCargando(true);
    setError('');
    setMensajeExito('');
    setListaVideos([]);
    setCalidadesPorVideo({});

    try {
      const respuesta = await fetch(`${API_BASE}/api/verificar`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          url: enlace
        })
      });

      const contentType =
        respuesta.headers.get('content-type') || '';

      if (!contentType.includes('application/json')) {
        throw new Error(
          'El servidor devolvió una respuesta inválida.'
        );
      }

      const datos = await respuesta.json();

      if (!respuesta.ok) {
        throw new Error(
          datos.error ||
          'No se pudo verificar el video.'
        );
      }

      const videos: VideoInfo[] =
        Array.isArray(datos.videos)
          ? datos.videos
          : [];

      if (videos.length === 0) {
        throw new Error(
          'No se encontraron videos en el enlace.'
        );
      }

      setListaVideos(videos);

      const calidadesIniciales: CalidadPorVideo = {};

      videos.forEach((video, index) => {
        const clave = obtenerClaveVideo(
          video,
          index
        );

        calidadesIniciales[clave] = 'best';
      });

      setCalidadesPorVideo(
        calidadesIniciales
      );

      guardarEnHistorial(
        videos[0],
        enlace,
        modo || activeTab
      );

      // Espera a que React dibuje las tarjetas y luego baja a ellas.
      setTimeout(() => {
        resultadosRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'start'
        });
      }, 150);
    } catch (err: unknown) {
      console.error(
        'Error analizando enlace:',
        err
      );

      if (err instanceof Error) {
        setError(err.message);
      } else {
        setError(
          'Ocurrió un error al verificar el enlace.'
        );
      }
    } finally {
      setCargando(false);
    }
  };

  // =======================================================
  // VERIFICAR VIDEO
  // =======================================================
  const verificarVideo = async (
    e: React.FormEvent<HTMLFormElement>
  ) => {
    e.preventDefault();
    await analizarEnlace(url);
  };

  const seleccionarDesdeHistorial = async (
    item: HistoryItem
  ) => {
    if (descargando || cargando) {
      return;
    }

    const modo =
      item.modo === 'universal'
        ? 'universal'
        : 'youtube';

    await analizarEnlace(
      item.url,
      modo
    );
  };

  // =======================================================
  // INICIAR DESCARGA
  // =======================================================
  const detenerConsultaProgreso = () => {
    if (intervaloDescargaRef.current) {
      clearInterval(intervaloDescargaRef.current);
      intervaloDescargaRef.current = null;
    }
  };

  const restablecerEstadoDescarga = () => {
    detenerConsultaProgreso();
    setDescargando(false);
    setCancelando(false);
    setProgreso(0);
    setJobActivo(null);
  };

  // =======================================================
  // INICIAR DESCARGA
  // =======================================================
  const iniciarDescarga = async (
    video: VideoInfo,
    tipo: 'video' | 'audio',
    calidadSeleccionada: string
  ) => {
    if (descargando || cancelando) {
      return;
    }

    detenerConsultaProgreso();
    setDescargando(true);
    setCancelando(false);
    setProgreso(0);
    setJobActivo(null);
    setError('');
    setMensajeExito('');

    try {
      const parametros = new URLSearchParams({
        url: video.url,
        type: tipo,
        quality:
          tipo === 'audio'
            ? 'best'
            : calidadSeleccionada,
        title: video.titulo
      });

      const res = await fetch(
        `${API_BASE}/api/descargar?${parametros.toString()}`,
        {
          cache: 'no-store'
        }
      );

      const contentType =
        res.headers.get('content-type') || '';

      if (!contentType.includes('application/json')) {
        throw new Error(
          'El servidor devolvió una respuesta inválida al iniciar la descarga.'
        );
      }

      const data = await res.json();

      if (!res.ok) {
        throw new Error(
          data.error ||
          'No se pudo iniciar la descarga.'
        );
      }

      const jobId = String(data.jobId || '');

      if (!jobId) {
        throw new Error(
          'El servidor no devolvió el identificador de la descarga.'
        );
      }

      setJobActivo(jobId);

      intervaloDescargaRef.current = setInterval(
        async () => {
          try {
            const statusRes = await fetch(
              `${API_BASE}/api/descargar/progress?id=${encodeURIComponent(jobId)}`,
              {
                cache: 'no-store'
              }
            );

            const statusContentType =
              statusRes.headers.get('content-type') || '';

            if (!statusContentType.includes('application/json')) {
              throw new Error(
                'El servidor devolvió una respuesta de progreso inválida.'
              );
            }

            const statusData =
              await statusRes.json();

            if (!statusRes.ok) {
              throw new Error(
                statusData.error ||
                'No se pudo consultar el progreso de la descarga.'
              );
            }

            if (
              statusData.status === 'starting' ||
              statusData.status === 'processing'
            ) {
              const porcentaje = Number(
                statusData.progress || 0
              );

              setProgreso(
                Math.min(
                  Math.max(porcentaje, 0),
                  99
                )
              );

              return;
            }

            if (statusData.status === 'completed') {
              detenerConsultaProgreso();
              setProgreso(100);

              const downloadUrl =
                `${API_BASE}/api/descargar/download?id=${encodeURIComponent(jobId)}`;

              window.location.assign(downloadUrl);
              mostrarMensajeExito(
                'Descarga completada correctamente.'
              );

              window.setTimeout(() => {
                restablecerEstadoDescarga();
              }, 2000);

              return;
            }

            if (statusData.status === 'cancelled') {
              restablecerEstadoDescarga();
              return;
            }

            if (statusData.status === 'error') {
              detenerConsultaProgreso();

              setError(
                statusData.error ||
                'El servidor encontró un error procesando el archivo.'
              );

              setDescargando(false);
              setCancelando(false);
              setProgreso(0);
              setJobActivo(null);
            }
          } catch (errorConsulta: unknown) {
            console.error(
              'Error consultando el progreso:',
              errorConsulta
            );

            detenerConsultaProgreso();

            if (errorConsulta instanceof Error) {
              setError(errorConsulta.message);
            } else {
              setError(
                'Se perdió la comunicación con el servidor.'
              );
            }

            setDescargando(false);
            setCancelando(false);
            setProgreso(0);
            setJobActivo(null);
          }
        },
        1000
      );
    } catch (err: unknown) {
      detenerConsultaProgreso();

      if (err instanceof Error) {
        setError(err.message);
      } else {
        setError(
          'Error de conexión con el servidor.'
        );
      }

      setDescargando(false);
      setCancelando(false);
      setProgreso(0);
      setJobActivo(null);
    }
  };

  // =======================================================
  // CANCELAR DESCARGA
  // =======================================================
  const cancelarDescarga = async () => {
    if (!jobActivo || cancelando) {
      return;
    }

    setCancelando(true);
    setError('');
    setMensajeExito('');

    try {
      const respuesta = await fetch(
        `${API_BASE}/api/descargar/cancel?id=${encodeURIComponent(jobActivo)}`,
        {
          cache: 'no-store'
        }
      );

      const contentType =
        respuesta.headers.get('content-type') || '';

      if (!contentType.includes('application/json')) {
        throw new Error(
          'El servidor devolvió una respuesta inválida al cancelar.'
        );
      }

      const datos = await respuesta.json();

      if (!respuesta.ok) {
        throw new Error(
          datos.error ||
          'No se pudo cancelar la descarga.'
        );
      }

      restablecerEstadoDescarga();
      mostrarMensajeExito(
        datos.message || 'Descarga cancelada correctamente.'
      );
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message);
      } else {
        setError(
          'No se pudo cancelar la descarga.'
        );
      }

      setCancelando(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0f0f0f] text-white font-sans selection:bg-white selection:text-black">
      {/* BARRA SUPERIOR DE PROGRESO */}
      {descargando && (
        <div className="fixed top-0 left-0 w-full h-1.5 z-[60] bg-gray-800">
          <div
            className={`h-full bg-gradient-to-r ${theme.from} ${theme.to} transition-all duration-300 shadow-[0_0_10px_rgba(255,255,255,0.3)]`}
            style={{
              width: `${progreso}%`
            }}
          />
        </div>
      )}

      {/* ILUMINACIÓN DE FONDO */}
      <div className="fixed inset-0 z-0 pointer-events-none">
        <div
          className={`absolute top-0 left-1/4 w-96 h-96 ${theme.glow} rounded-full blur-[128px]`}
        />
      </div>

      <div className="relative z-10 flex flex-col items-center p-6 md:p-12 max-w-7xl mx-auto">
        <header className="text-center mb-10">
          <h1 className="text-5xl md:text-6xl font-extrabold mb-3">
            <span
              className={`text-transparent bg-clip-text bg-gradient-to-r ${theme.from} ${theme.to}`}
            >
              {activeTab === 'youtube'
                ? 'YouTube'
                : 'Universal'}
            </span>{' '}
            Downloader
          </h1>

          <p className="text-gray-400 text-lg">
            Descargas rápidas con
            visualización de progreso en
            tiempo real.
          </p>

          <div className="mt-5 flex flex-col sm:flex-row items-center justify-center gap-3">
            <span className="text-xs text-gray-500 bg-[#1a1a1a] border border-gray-800 rounded-lg px-3 py-2">
              yt-dlp:{' '}
              {consultandoVersion
                ? 'consultando...'
                : versionYtDlp || 'no disponible'}
            </span>

            <button
              type="button"
              onClick={actualizarYtDlp}
              disabled={
                actualizandoYtDlp ||
                descargando ||
                cancelando ||
                cargando
              }
              className="px-4 py-2 rounded-lg bg-[#1f1f1f] border border-gray-700 text-sm font-semibold text-gray-200 hover:bg-[#2a2a2a] hover:border-gray-500 transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {actualizandoYtDlp
                ? 'Actualizando yt-dlp...'
                : 'Actualizar yt-dlp'}
            </button>
          </div>
        </header>

        {/* SELECTOR DE MODO */}
        <nav className="flex bg-[#1f1f1f] p-1.5 rounded-2xl mb-10 border border-gray-800">
          <button
            type="button"
            disabled={descargando || actualizandoYtDlp}
            onClick={() =>
              cambiarModo('youtube')
            }
            className={`px-8 py-2.5 rounded-xl font-bold transition disabled:opacity-50 ${
              activeTab === 'youtube'
                ? 'bg-[#2a2a2a] text-white'
                : 'text-gray-500'
            }`}
          >
            📺 YouTube
          </button>

          <button
            type="button"
            disabled={descargando || actualizandoYtDlp}
            onClick={() =>
              cambiarModo('universal')
            }
            className={`px-8 py-2.5 rounded-xl font-bold transition disabled:opacity-50 ${
              activeTab === 'universal'
                ? 'bg-[#2a2a2a] text-white'
                : 'text-gray-500'
            }`}
          >
            🌍 Universal
          </button>
        </nav>

        {/* FORMULARIO */}
        <form
          onSubmit={verificarVideo}
          className="w-full max-w-2xl relative mb-10 group"
        >
          <div
            className={`absolute -inset-0.5 bg-gradient-to-r ${theme.from} ${theme.to} rounded-2xl blur opacity-25 group-hover:opacity-50 transition duration-500`}
          />

          <div className="relative flex bg-[#1f1f1f] rounded-2xl p-2 items-center">
            <input
              type="url"
              placeholder="Pega el link aquí..."
              value={url}
              disabled={
                cargando ||
                descargando ||
                actualizandoYtDlp
              }
              onChange={(e) =>
                setUrl(e.target.value)
              }
              className="flex-1 bg-transparent border-none text-white text-lg px-4 focus:ring-0 outline-none disabled:opacity-50"
              required
            />

            <button
              type="button"
              onClick={
                pegarDesdePortapapeles
              }
              disabled={
                cargando ||
                descargando ||
                actualizandoYtDlp
              }
              className="p-3 text-gray-400 hover:text-white transition disabled:opacity-50"
              aria-label="Pegar enlace"
            >
              📋
            </button>

            <button
              type="submit"
              disabled={
                cargando ||
                descargando ||
                actualizandoYtDlp
              }
              className={`ml-2 bg-gradient-to-r ${theme.from} ${theme.to} text-white px-7 py-3 rounded-xl font-bold hover:brightness-110 disabled:opacity-50 transition`}
            >
              {cargando
                ? 'Buscando...'
                : 'Analizar'}
            </button>
          </div>
        </form>

        {/* ERROR */}
        {error && (
          <div className="bg-red-500/10 border border-red-500/50 text-red-200 px-6 py-4 rounded-xl mb-10 w-full max-w-2xl">
            ⚠️ {error}
          </div>
        )}

        {/* MENSAJE DE ÉXITO */}
        {mensajeExito && (
          <div className="bg-green-500/10 border border-green-500/50 text-green-200 px-6 py-4 rounded-xl mb-10 w-full max-w-2xl">
            ✅ {mensajeExito}
          </div>
        )}

        {/* TARJETA DE PROGRESO */}
        {descargando && (
          <div className="fixed bottom-10 right-10 bg-[#1a1a1a] border border-gray-700 p-5 rounded-2xl shadow-2xl flex items-center gap-5 z-50">
            <div className="relative w-14 h-14 flex items-center justify-center">
              <svg className="w-full h-full -rotate-90">
                <circle
                  cx="28"
                  cy="28"
                  r="24"
                  stroke="currentColor"
                  strokeWidth="4"
                  fill="transparent"
                  className="text-gray-800"
                />

                <circle
                  cx="28"
                  cy="28"
                  r="24"
                  stroke="currentColor"
                  strokeWidth="4"
                  fill="transparent"
                  strokeDasharray={150.8}
                  strokeDashoffset={
                    150.8 -
                    (150.8 *
                      progreso) /
                      100
                  }
                  className="text-white transition-all duration-500 ease-out"
                />
              </svg>

              <span className="absolute text-xs font-black">
                {Math.round(
                  progreso
                )}
                %
              </span>
            </div>

            <div>
              <p className="font-bold">
                {cancelando
                  ? 'Cancelando...'
                  : 'Descargando...'}
              </p>

              <p className="text-xs text-gray-500 mb-3">
                {cancelando
                  ? 'Deteniendo el proceso'
                  : 'No cierres la ventana'}
              </p>

              <button
                type="button"
                onClick={cancelarDescarga}
                disabled={cancelando || !jobActivo}
                className="px-4 py-2 rounded-lg bg-red-600/20 border border-red-500/40 text-red-300 text-xs font-bold hover:bg-red-600 hover:text-white transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {cancelando
                  ? 'CANCELANDO...'
                  : 'CANCELAR DESCARGA'}
              </button>
            </div>
          </div>
        )}

        {/* HISTORIAL DE ENLACES */}
        {historial.length > 0 && listaVideos.length === 0 && (
          <section className="w-full mb-12">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-5">
              <div>
                <h2 className="text-2xl font-bold text-white">
                  Historial reciente
                </h2>

                <p className="text-sm text-gray-500 mt-1">
                  Últimos enlaces analizados en este navegador.
                </p>
              </div>

              <button
                type="button"
                onClick={limpiarHistorial}
                disabled={descargando || cargando || actualizandoYtDlp}
                className="self-start sm:self-auto px-4 py-2 rounded-xl border border-red-500/30 bg-red-500/10 text-red-300 text-sm font-semibold hover:bg-red-500/20 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Limpiar historial
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
              {historial.map((item) => (
                <article
                  key={item.url}
                  className="bg-[#1a1a1a] border border-gray-800 rounded-2xl overflow-hidden hover:border-gray-600 transition flex flex-col"
                >
                  <div className="relative aspect-video bg-black overflow-hidden">
                    <img
                      src={item.miniatura || '/placeholder.jpg'}
                      alt={`Miniatura de ${item.titulo}`}
                      className="w-full h-full object-cover"
                    />

                    <span className="absolute top-2 left-2 bg-black/80 text-xs px-2 py-1 rounded-md font-semibold">
                      {item.modo === 'youtube'
                        ? '📺 YouTube'
                        : '🌍 Universal'}
                    </span>
                  </div>

                  <div className="p-4 flex flex-col flex-1">
                    <h3
                      className="font-bold text-sm text-white line-clamp-2 mb-2"
                      title={item.titulo}
                    >
                      {item.titulo}
                    </h3>

                    <p className="text-xs text-gray-500 mb-4">
                      {item.fecha}
                    </p>

                    <div className="mt-auto flex gap-2">
                      <button
                        type="button"
                        onClick={() => seleccionarDesdeHistorial(item)}
                        disabled={descargando || cargando || actualizandoYtDlp}
                        className="flex-1 bg-white text-black py-2 rounded-lg text-sm font-bold hover:bg-gray-200 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Usar enlace
                      </button>

                      <button
                        type="button"
                        onClick={() => eliminarDelHistorial(item.url)}
                        disabled={descargando || cargando || actualizandoYtDlp}
                        className="w-10 bg-[#2a2a2a] text-gray-300 rounded-lg hover:bg-red-600 hover:text-white transition disabled:opacity-50 disabled:cursor-not-allowed"
                        aria-label={`Eliminar ${item.titulo} del historial`}
                        title="Eliminar del historial"
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {listaVideos.length > 0 && (
        <div className="w-full flex items-center justify-between mb-6">
          <div>
            <h2 className="text-2xl font-bold">
              Resultado del análisis
            </h2>

            <p className="text-sm text-gray-500 mt-1">
              Selecciona la calidad y el tipo de descarga.
            </p>
          </div>

          <button
            type="button"
            disabled={descargando || cargando || actualizandoYtDlp}
            onClick={() => {
              setListaVideos([]);
              setCalidadesPorVideo({});
              setError('');
              setProgreso(0);

              window.scrollTo({
                top: 0,
                behavior: 'smooth'
              });
            }}
            className="px-4 py-2 rounded-xl bg-[#2a2a2a] border border-gray-700 text-sm font-semibold text-gray-200 hover:bg-[#353535] hover:border-gray-500 transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            ← Volver al historial
          </button>
        </div>
       )}

        {/* RESULTADOS */}
        <div
          ref={resultadosRef}
          className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8 w-full scroll-mt-8"
        >
          {listaVideos.map(
            (video, index) => {
              const clave =
                obtenerClaveVideo(
                  video,
                  index
                );

              const calidadSeleccionada =
                calidadesPorVideo[
                  clave
                ] || 'best';

              const duracion =
                formatearDuracion(
                  video.duracion
                );

              const calidades =
                Array.isArray(
                  video.calidadesDisponibles
                )
                  ? video.calidadesDisponibles
                  : [];

              return (
                <div
                  key={clave}
                  className="bg-[#1a1a1a] border border-gray-800 rounded-3xl overflow-hidden hover:border-gray-500 transition-all flex flex-col group"
                >
                  <div className="relative aspect-video bg-black overflow-hidden">
                    <img
                      src={
                        video.miniatura
                      }
                      alt={`Miniatura de ${video.titulo}`}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700"
                    />

                    {duracion && (
                      <span className="absolute bottom-2 right-2 bg-black/80 px-2 py-1 rounded-md text-xs font-bold">
                        {duracion}
                      </span>
                    )}

                    {video.resolucionMaxima && (
                      <span className="absolute top-2 right-2 bg-black/80 px-2 py-1 rounded-md text-xs font-bold">
                        Máx.{' '}
                        {
                          video.resolucionMaxima
                        }
                        p
                      </span>
                    )}
                  </div>

                  <div className="p-6 flex flex-col flex-1">
                    <h3 className="text-lg font-bold text-white mb-2 line-clamp-2 leading-tight">
                      {video.titulo}
                    </h3>

                    <p className="text-gray-500 text-sm mb-4 uppercase tracking-wider font-semibold">
                      {video.autor}
                    </p>

                    {/* CALIDAD POR VIDEO */}
                    <div className="mb-5">
                      <label
                        htmlFor={`calidad-${index}`}
                        className="block text-sm text-gray-400 font-semibold mb-2"
                      >
                        Calidad del video
                      </label>

                      <select
                        id={`calidad-${index}`}
                        value={
                          calidadSeleccionada
                        }
                        disabled={
                          descargando
                        }
                        onChange={(e) =>
                          setCalidadesPorVideo(
                            (
                              anterior
                            ) => ({
                              ...anterior,
                              [clave]:
                                e
                                  .target
                                  .value
                            })
                          )
                        }
                        className="w-full bg-[#2a2a2a] text-white border border-gray-700 rounded-xl py-2.5 px-4 outline-none focus:border-gray-400 disabled:opacity-50"
                      >
                        <option value="best">
                          🌟 Mejor
                          calidad
                        </option>

                        {calidades.map(
                          (
                            calidad
                          ) => (
                            <option
                              key={
                                calidad
                              }
                              value={
                                calidad
                              }
                            >
                              {obtenerTextoCalidad(
                                calidad
                              )}
                            </option>
                          )
                        )}
                      </select>

                      {calidades.length ===
                        0 && (
                        <p className="text-xs text-gray-500 mt-2">
                          {video.esPlaylist
                            ? 'Las resoluciones individuales no están disponibles en el análisis rápido de playlists.'
                            : 'La plataforma no informó resoluciones específicas.'}
                        </p>
                      )}
                    </div>

                    <div className="mt-auto flex gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          iniciarDescarga(
                            video,
                            'video',
                            calidadSeleccionada
                          )
                        }
                        disabled={
                          descargando
                        }
                        className="flex-1 bg-white text-black py-3 rounded-xl font-black hover:bg-gray-200 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {descargando
                          ? 'PROCESANDO...'
                          : 'VIDEO'}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          iniciarDescarga(
                            video,
                            'audio',
                            'best'
                          )
                        }
                        disabled={
                          descargando
                        }
                        className="flex-1 bg-[#2a2a2a] text-white py-3 rounded-xl font-black hover:bg-purple-600 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {descargando
                          ? 'PROCESANDO...'
                          : 'MP3'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            }
          )}
        </div>
      </div>
    </div>
  );
}