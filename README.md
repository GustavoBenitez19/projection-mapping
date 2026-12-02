# Projection mapping casero

**Proyectá videos y animaciones sobre objetos reales usando solo un navegador, un proyector y una webcam.**

Este proyecto convierte cualquier proyector conectado por HDMI en una herramienta de
*projection mapping*: ajustás la imagen para que calce exactamente sobre las caras de
un objeto (una caja, una pared, una escultura) y cada cara muestra su propio contenido.
Una webcam puede detectar las caras sola, sin tener que acomodar esquinas a mano.

Todo está hecho con HTML, CSS y JavaScript puro: sin instalar nada, sin dependencias
y sin compilación. Inspirado en herramientas como Lazy Lighting.

## ✨ Funciones

- **Corner pin:** cada superficie se deforma con una homografía (`matrix3d`) arrastrando sus 4 esquinas.
- **Contenido animado:** shaders WebGL (patrones, plasma, ondas…) con tono ajustable, o **un video local distinto por cara**.
- **Caras unidas:** las esquinas que coinciden se mueven juntas, como en un cubo. Con la tecla **U** se separan.
- **Dos ventanas:** la ventana de control queda en el monitor y una ventana de salida va al proyector,
  sincronizadas en tiempo real (`BroadcastChannel`).
- **Calibración automática con webcam:** proyecta patrones de luz estructurada (código Gray), reconoce
  los planos del objeto (RANSAC) y arma una superficie por cara, con aristas exactas donde se tocan.
- **Guardar y cargar:** el mapeo se guarda solo en el navegador y se puede exportar/importar en JSON.
- **Simulador:** con `?sim` en la dirección se prueba la calibración sin cámara ni proyector.

## 🚀 Cómo usarlo

Necesitás: Chrome o Edge, un proyector conectado como **segunda pantalla (modo Extender)** y,
opcionalmente, una webcam USB.

1. Descargá el proyecto y servilo con un servidor local (la cámara solo funciona en `localhost` o HTTPS):

   ```
   git clone https://github.com/GustavoBenitez19/projection-mapping.git
   cd projection-mapping
   python -m http.server 5180
   ```

2. Abrí `http://localhost:5180`.
3. Tocá **📽 Abrir ventana del proyector**, llevá esa ventana al proyector y hacé **doble clic** para pantalla completa.
4. Agregá un **cubo** o superficies y acomodá las esquinas sobre el objeto real,
   o abrí **Calibración automática (webcam)** y tocá **Calibrar**.
5. Elegí un patrón o cargá un video en cada cara. Apretá **E** para salir del modo edición.

### Consejos para calibrar con la webcam

- Habitación con poca luz.
- Cámara a 30–50 cm del proyector, hacia un costado, viendo todo el objeto.
- Proyector y cámara mirando el objeto un poco **desde arriba**, para que también se vea la tapa.
- Si fallan caras, probá **Franja mínima: 24 px**.

## ⌨️ Atajos

| Tecla | Acción |
|---|---|
| **E** | Modo edición sí/no |
| **F** | Pantalla completa |
| **H** | Ocultar el panel |
| **N** / **K** | Nueva superficie / nuevo cubo |
| **Tab**, **1–4** | Elegir superficie / esquina |
| **Flechas** | Mover 1 px (Shift: 10 px) |
| **Alt** | Mover sin arrastrar las caras unidas |
| **U** | Unir o separar esquinas |
| **C** | Cambiar contenido |
| **G** | Grilla de calibración |
| **B** | Blackout (todo negro) |
| **?** | Ayuda |

## 🗂️ Estructura

| Archivo | Qué hace |
|---|---|
| `index.html` | Interfaz: panel de control, vista previa y ayuda |
| `app.js` | Superficies, homografías, shaders, videos y sincronización entre ventanas |
| `calib.js` | Calibración por webcam: patrones Gray, decodificación, planos y caras |
| `style.css` | Estilos |

## 🤝 Colaborar

¡Toda ayuda es bienvenida! Ideas, errores, mejoras de la calibración, nuevos shaders o traducciones.
Mirá [CONTRIBUTING.md](CONTRIBUTING.md) para empezar, o abrí un *issue* para contar qué te gustaría.

## 📄 Licencia

[MIT](LICENSE): podés usarlo, modificarlo y compartirlo libremente.
