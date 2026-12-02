# Projection mapping casero

Prototipo web de projection mapping: proyecta patrones animados o videos sobre
las caras de un objeto (por ejemplo una caja) con un proyector conectado por HDMI.
HTML + JavaScript puro, sin dependencias.

## Cómo usarlo

1. Servir la carpeta con cualquier servidor local, por ejemplo:

   ```
   python -m http.server 5180
   ```

2. Abrir `http://localhost:5180` en Chrome.
3. Con el proyector en modo **Extender**, tocar **📽 Abrir ventana del proyector**,
   llevar esa ventana al proyector y hacer doble clic para pantalla completa.
   La ventana del monitor queda como control.
4. Agregar superficies o un cubo y arrastrar las esquinas sobre el objeto real,
   o usar la **calibración automática** con una webcam.
5. Elegir un patrón o cargar un video en cada cara. **E** sale del modo edición.

## Funciones

- Corner pin (homografía con `matrix3d`) y shaders WebGL animados.
- Esquinas que se mueven juntas (tecla **U** para separar paneles).
- Dos ventanas sincronizadas: control en el monitor y salida en el proyector.
- Calibración automática con webcam por luz estructurada (código Gray):
  detecta los planos del objeto y arma una superficie por cara.
- Video local por cara. Exportar/Importar el mapeo en JSON.

Atajos: tecla **?** dentro de la aplicación.

Para probar la calibración sin cámara: `http://localhost:5180/?sim`.
