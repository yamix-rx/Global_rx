import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Evita iniciar dos actualizaciones simultáneas dentro del mismo proceso.
let actualizacionEnCurso = false;

function ejecutarYtDlp(ytDlpPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ytDlpPath, args, {
      windowsHide: true,
      shell: false
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('error', (error) => {
      reject(error);
    });

    child.on('close', (code) => {
      resolve({
        code,
        stdout: stdout.trim(),
        stderr: stderr.trim()
      });
    });
  });
}

function obtenerVersionDesdeSalida(salida) {
  const lineas = String(salida || '')
    .split(/\r?\n/)
    .map((linea) => linea.trim())
    .filter(Boolean);

  return lineas[0] || null;
}

// =========================================================
// CONSULTAR VERSIÓN INSTALADA
// =========================================================
export async function GET() {
  const ytDlpPath = path.join(
    process.cwd(),
    'yt-dlp.exe'
  );

  if (!fs.existsSync(ytDlpPath)) {
    return NextResponse.json(
      {
        error:
          'No se encontró yt-dlp.exe en la carpeta principal del proyecto.'
      },
      { status: 404 }
    );
  }

  try {
    const resultado = await ejecutarYtDlp(
      ytDlpPath,
      ['--version']
    );

    if (resultado.code !== 0) {
      return NextResponse.json(
        {
          error:
            resultado.stderr ||
            'No se pudo consultar la versión de yt-dlp.'
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      version:
        obtenerVersionDesdeSalida(resultado.stdout) ||
        'desconocida'
    });
  } catch (error) {
    console.error(
      'Error consultando la versión de yt-dlp:',
      error
    );

    return NextResponse.json(
      {
        error:
          'No se pudo ejecutar yt-dlp.exe para consultar su versión.'
      },
      { status: 500 }
    );
  }
}

// =========================================================
// ACTUALIZAR YT-DLP
// =========================================================
export async function POST() {
  const ytDlpPath = path.join(
    process.cwd(),
    'yt-dlp.exe'
  );

  if (!fs.existsSync(ytDlpPath)) {
    return NextResponse.json(
      {
        error:
          'No se encontró yt-dlp.exe en la carpeta principal del proyecto.'
      },
      { status: 404 }
    );
  }

  if (actualizacionEnCurso) {
    return NextResponse.json(
      {
        error:
          'Ya hay una actualización de yt-dlp en curso.'
      },
      { status: 409 }
    );
  }

  actualizacionEnCurso = true;

  try {
    const versionAnteriorResultado =
      await ejecutarYtDlp(
        ytDlpPath,
        ['--version']
      );

    const versionAnterior =
      versionAnteriorResultado.code === 0
        ? obtenerVersionDesdeSalida(
            versionAnteriorResultado.stdout
          )
        : null;

    const resultadoActualizacion =
      await ejecutarYtDlp(
        ytDlpPath,
        ['--update']
      );

    const salidaCompleta = [
      resultadoActualizacion.stdout,
      resultadoActualizacion.stderr
    ]
      .filter(Boolean)
      .join('\n')
      .trim();

    if (resultadoActualizacion.code !== 0) {
      return NextResponse.json(
        {
          error:
            salidaCompleta ||
            'yt-dlp no pudo completar la actualización.'
        },
        { status: 500 }
      );
    }

    const versionNuevaResultado =
      await ejecutarYtDlp(
        ytDlpPath,
        ['--version']
      );

    const versionNueva =
      versionNuevaResultado.code === 0
        ? obtenerVersionDesdeSalida(
            versionNuevaResultado.stdout
          )
        : versionAnterior;

    const estabaActualizado =
      /up to date|latest version/i.test(
        salidaCompleta
      ) ||
      (
        versionAnterior &&
        versionNueva &&
        versionAnterior === versionNueva
      );

    return NextResponse.json({
      success: true,
      version: versionNueva || 'desconocida',
      previousVersion: versionAnterior,
      message: estabaActualizado
        ? `yt-dlp ya estaba actualizado (${versionNueva || 'versión actual'}).`
        : `yt-dlp se actualizó correctamente${
            versionNueva
              ? ` a la versión ${versionNueva}`
              : ''
          }.`,
      details: salidaCompleta
    });
  } catch (error) {
    console.error(
      'Error actualizando yt-dlp:',
      error
    );

    return NextResponse.json(
      {
        error:
          'No se pudo ejecutar la actualización de yt-dlp. Verifica la conexión y los permisos del archivo.'
      },
      { status: 500 }
    );
  } finally {
    actualizacionEnCurso = false;
  }
}