"""Crea, amplía o borra un enlace privado de descarga para un cliente.

Los archivos se suben al almacenamiento privado de Cloudflare (R2, "fdp-descargas") con rclone, que aguanta
archivos de muchos GB y retoma la subida si se corta. El cliente los descarga en
https://fdpsoftware.org/descargas/<clave>/  (guía completa: sitio/descargas/LEEME.md)

Ejemplos:
  python sitio/descargas/nuevo-enlace.py "D:\\Instaladores\\programa.zip" --vence 2027-01-31 --nota "Cliente de Maracay"
  python sitio/descargas/nuevo-enlace.py "D:\\manual.pdf" --agregar <clave>      (suma un archivo a un enlace existente)
  python sitio/descargas/nuevo-enlace.py --borrar <clave>                         (el enlace deja de funcionar)
  python sitio/descargas/nuevo-enlace.py --lista                                  (enlaces creados desde este computador)

Con --local se usa la copia de prueba de "npx.cmd wrangler dev" en lugar de la de internet (solo archivos pequeños).
"""
import argparse
import csv
import datetime
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile

CUBO = "fdp-descargas"
REMOTO = "r2"  # nombre de la conexión de rclone (ver LEEME.md, "Preparar este computador")
SITIO = "https://fdpsoftware.org"
AQUI = os.path.dirname(os.path.abspath(__file__))
RAIZ = os.path.dirname(os.path.dirname(AQUI))
REGISTRO = os.path.join(AQUI, "enlaces-privados.csv")  # queda solo en este computador (.gitignore)
CLAVE = re.compile(r"^[A-Za-z0-9_-]{24,64}$")


def fallar(texto):
    print("ERROR: " + texto)
    sys.exit(1)


def rclone(*args):
    if not shutil.which("rclone"):
        fallar("falta rclone. Instálalo y configúralo como dice sitio/descargas/LEEME.md.")
    r = subprocess.run(["rclone", *args])
    if r.returncode != 0:
        fallar("rclone no pudo terminar (código %d). Revisa tu conexión y vuelve a intentarlo"
               " (en un enlace ya creado, con --agregar <clave>)." % r.returncode)


def subir(origen, destino, local):
    """destino: ruta dentro del cubo, por ejemplo <clave>/programa.zip"""
    if local:
        r = subprocess.run(["npx.cmd" if os.name == "nt" else "npx", "wrangler", "r2", "object", "put",
                            "%s/%s" % (CUBO, destino), "--file", origen, "--local"], cwd=RAIZ)
        if r.returncode != 0:
            fallar("no se pudo guardar en la copia local.")
        return
    rclone("copyto", origen, "%s:%s/%s" % (REMOTO, CUBO, destino), "--progress",
           "--s3-chunk-size", "64M", "--s3-upload-concurrency", "4", "--s3-no-check-bucket")


def borrar(clave, local):
    if local:
        fallar("--borrar solo funciona con la copia de internet.")
    rclone("delete", "%s:%s/%s" % (REMOTO, CUBO, clave))


def registrar(fila):
    nuevo = not os.path.exists(REGISTRO)
    with open(REGISTRO, "a", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        if nuevo:
            w.writerow(["fecha", "accion", "clave", "enlace", "vence", "nota", "archivos"])
        w.writerow(fila)


def main():
    p = argparse.ArgumentParser(description="Enlaces privados de descarga para clientes.")
    p.add_argument("archivos", nargs="*", help="archivos a subir")
    p.add_argument("--vence", help="último día en que funciona el enlace (AAAA-MM-DD). Sin esto, no vence.")
    p.add_argument("--nota", default="", help="para quién es (solo se guarda para ti; el cliente no la ve)")
    p.add_argument("--titulo", help='título que ve el cliente (por defecto "Tu descarga está lista")')
    p.add_argument("--agregar", metavar="CLAVE", help="sumar archivos a un enlace que ya existe")
    p.add_argument("--borrar", metavar="CLAVE", help="borrar un enlace y todos sus archivos")
    p.add_argument("--lista", action="store_true", help="ver los enlaces creados desde este computador")
    p.add_argument("--local", action="store_true", help="usar la copia de prueba local de wrangler dev")
    a = p.parse_args()
    hoy = datetime.date.today().isoformat()

    if a.lista:
        if not os.path.exists(REGISTRO):
            print("Todavía no hay enlaces registrados en este computador.")
            return
        with open(REGISTRO, encoding="utf-8") as f:
            for fila in csv.DictReader(f):
                print("%(fecha)s  %(accion)-8s %(enlace)s  vence: %(vence)s  %(nota)s" % fila)
        return

    if a.borrar:
        if not CLAVE.match(a.borrar):
            fallar("la clave no es válida.")
        print("Se borrarán el enlace %s/descargas/%s/ y todos sus archivos. Esto no se puede deshacer." % (SITIO, a.borrar))
        if input('Escribe BORRAR para confirmar: ').strip() != "BORRAR":
            print("Cancelado.")
            return
        borrar(a.borrar, a.local)
        registrar([hoy, "borrado", a.borrar, "", "", "", ""])
        print("Listo: el enlace ya no funciona.")
        return

    if not a.archivos:
        fallar("indica al menos un archivo para subir (o usa --lista / --borrar).")
    for ruta in a.archivos:
        if not os.path.isfile(ruta):
            fallar("no encuentro el archivo: " + ruta)
    if a.vence:
        try:
            datetime.date.fromisoformat(a.vence)
        except ValueError:
            fallar("la fecha de --vence debe escribirse AAAA-MM-DD, por ejemplo 2027-01-31.")

    clave = a.agregar or secrets.token_urlsafe(24)  # 32 letras y números al azar: imposible de adivinar
    if not CLAVE.match(clave):
        fallar("la clave no es válida.")
    enlace = "%s/descargas/%s/" % (SITIO, clave)

    # Datos del enlace (vencimiento, título y nota). En un enlace existente solo se cambian si se indican.
    if not a.agregar or a.vence or a.titulo or a.nota:
        info = {"creado": hoy}
        if a.vence:
            info["vence"] = a.vence
        if a.titulo:
            info["titulo"] = a.titulo
        if a.nota:
            info["nota"] = a.nota
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as t:
            json.dump(info, t, ensure_ascii=False)
        try:
            subir(t.name, clave + "/_info.json", a.local)
        finally:
            os.unlink(t.name)

    nombres = []
    for ruta in a.archivos:
        nombre = os.path.basename(ruta)
        gb = os.path.getsize(ruta) / 1024 ** 3
        print("\nSubiendo %s (%.2f GB)..." % (nombre, gb))
        subir(ruta, "%s/%s" % (clave, nombre), a.local)
        nombres.append(nombre)

    registrar([hoy, "agregado" if a.agregar else "creado", clave, enlace, a.vence or "", a.nota, " | ".join(nombres)])
    if a.local:
        enlace = "http://localhost:8787/descargas/%s/" % clave
    print("\nListo. Envía este enlace al cliente (solo a él):\n\n  %s\n" % enlace)
    if a.vence:
        print("Funciona hasta el %s inclusive." % a.vence)


if __name__ == "__main__":
    main()
