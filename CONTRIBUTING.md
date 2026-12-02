# Cómo colaborar

¡Gracias por querer sumar! Este proyecto es simple a propósito: HTML, CSS y JavaScript
sin dependencias ni compilación.

## Reportar un problema o proponer una idea

Abrí un *issue* contando:

- qué hiciste, qué esperabas y qué pasó;
- navegador y sistema operativo;
- si es de calibración: una captura de la pantalla y, si podés, el archivo de
  **Guardar diagnóstico** (botón en el panel de calibración).

## Enviar cambios

1. Hacé un *fork* del repositorio y creá una rama: `git checkout -b mi-mejora`.
2. Serví la carpeta con `python -m http.server 5180` y probá en `http://localhost:5180`.
   - Sin cámara ni proyector podés probar la calibración con `http://localhost:5180/?sim`.
   - Para probar las dos ventanas, abrí también `http://localhost:5180/?output`.
3. Si cambiás `app.js`, `calib.js` o `style.css`, subí el número `?v=N` en `index.html`
   para que el navegador no use la versión vieja guardada.
4. Hacé *commit* con un mensaje claro y abrí un *pull request* explicando qué cambia y cómo lo probaste.

## Estilo

- JavaScript moderno, sin librerías externas.
- Comentarios y textos de la interfaz en español.
- Cambios chicos y enfocados: un *pull request* por tema.

## Ideas para empezar

- Nuevos shaders de contenido en `app.js`.
- Más formas además del cubo (pirámide, cilindro aproximado).
- Traducción de la interfaz al inglés.
- Sincronizar videos entre caras.
