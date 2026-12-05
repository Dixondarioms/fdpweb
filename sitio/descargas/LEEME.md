# Descargas privadas para clientes

Un enlace como `https://fdpsoftware.org/descargas/Xy3k...9Qa/` abre una página con el logo de FDP Software y un botón
para descargar el software. La clave del enlace tiene 32 letras y números al azar: nadie puede adivinarla, no aparece
en la web y Google no la guarda. **Quien tenga el enlace puede descargar**, así que envíalo solo al cliente.

- Los archivos están en el almacenamiento privado de Cloudflare (**R2**, cubo `fdp-descargas`), no en la carpeta `public/`
  (la web normal no acepta archivos de más de 25 MB).
- Si la descarga se corta, el navegador puede continuarla donde quedó (importante con archivos de 10 GB).
- Un enlace puede tener fecha de vencimiento; después de esa fecha muestra "Este enlace venció".
- Una clave inventada o borrada muestra la página normal de "Esta página no existe".

## Costo

R2 incluye gratis **10 GB guardados al mes** y las descargas **no se cobran**, las haga una persona o cien.
Lo que pase de 10 GB guardados cuesta unos **0,015 US$ por GB al mes** (un software de 10 GB extra ≈ 0,15 US$ al mes).
Para no acumular costos, borra los enlaces que ya no se usen.

## Preparar este computador (una sola vez)

1. **Activar R2** en el panel de Cloudflare: **R2 Object Storage → Activar**. Cloudflare pide una tarjeta aunque se
   use la parte gratuita. Hazlo tú en el panel.
2. **Crear el cubo** (en una terminal, dentro de la carpeta de la web):
   `npx.cmd wrangler r2 bucket create fdp-descargas`
   No lo hagas público: no actives "Public access" ni le conectes un dominio.
3. **Crear una clave de acceso para subir archivos**: panel de Cloudflare → **R2 → Manage R2 API Tokens → Create API token**,
   permiso **Object Read & Write**, solo para el cubo `fdp-descargas`. Copia el *Access Key ID*, el *Secret Access Key*
   y la dirección *S3* (`https://<número de cuenta>.r2.cloudflarestorage.com`). No las pegues en ningún archivo de esta carpeta.
4. **Instalar rclone** (el programa que sube archivos grandes y retoma si se corta la conexión):
   `winget install Rclone.Rclone` y abre una terminal nueva.
5. **Conectar rclone con R2** (reemplaza los tres valores por los del paso 3):
   `rclone config create r2 s3 provider Cloudflare access_key_id <ACCESS_KEY_ID> secret_access_key <SECRET> endpoint https://<número de cuenta>.r2.cloudflarestorage.com acl private`
   La clave queda guardada en tu usuario de Windows, no en el repositorio.
   Para comprobarlo: `rclone lsf r2:fdp-descargas` (sin errores = listo). `rclone lsd r2:` da "Access Denied" y es normal,
   porque la clave solo tiene permiso sobre `fdp-descargas`.
6. **Publicar la web** una vez (para que exista `/descargas/`): `npx.cmd wrangler deploy`.

## Crear un enlace para un cliente

```
python sitio/descargas/nuevo-enlace.py "D:\Instaladores\Programa.zip" --vence 2027-01-31 --nota "Cliente de Maracay"
```

- Sube el archivo (con una barra de progreso; 10 GB pueden tardar horas según tu internet) y al final muestra el enlace.
- `--vence` es opcional: el último día en que funciona. Sin él, el enlace no vence.
- `--nota` es solo para ti (el cliente no la ve). `--titulo "Instalador de SIGMA MRO"` cambia el título de la página.
- Puedes poner varios archivos seguidos. Si se corta la subida, vuelve a ejecutar lo mismo con `--agregar <clave>`.
- **Sumar archivos** a un enlace ya enviado: `python sitio/descargas/nuevo-enlace.py "D:\manual.pdf" --agregar <clave>`.
- **Ver los enlaces** creados desde este computador: `python sitio/descargas/nuevo-enlace.py --lista`
  (se guardan en `enlaces-privados.csv`, que no se sube al repositorio).
- **Borrar un enlace** y sus archivos (deja de funcionar al instante): `python sitio/descargas/nuevo-enlace.py --borrar <clave>`.

Consejos:

- Comprime el software en un solo `.zip` (o `.7z`) antes de subirlo: es más cómodo para el cliente.
- Usa un nombre de archivo sin datos privados: el cliente lo ve.
- Si quieres que el cliente compruebe que el archivo llegó completo, envíale aparte su huella:
  `Get-FileHash "D:\Instaladores\Programa.zip"` (en PowerShell).

## Probar en el computador

`npx.cmd wrangler dev` abre la web con el programa en `http://localhost:8787`. Con `--local`, `nuevo-enlace.py` guarda
archivos pequeños en esa copia de prueba en lugar de en internet.
