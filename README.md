DOMY STORE - PROTOTIPO WEB CON SQLITE
=====================================

Tecnologías:
- HTML: estructura de las pantallas.
- CSS: diseño visual adaptable.
- JavaScript: interacción y comunicación con el servidor.
- Python + Flask: servidor local y API.
- SQLite: base de datos local (archivo domy_store.db).

REQUISITOS
1. Tener Python 3.10 o superior instalado.
2. Abrir una terminal dentro de la carpeta domy_store_web.
3. Instalar Flask:
      py -m pip install flask
   (En algunos equipos: python -m pip install flask)

EJECUCIÓN (3 formas)
A) Doble clic en INICIAR.bat: instala Flask, enciende el servidor y abre el navegador.
B) Terminal: py app.py  y luego entrar a http://127.0.0.1:5000
C) SIN INICIAR.bat: abrir index.html con doble clic.
   - Si el servidor está encendido, index.html se conecta solo a domy_store.db.
   - Si NO está encendido, funciona en "Modo navegador": usa una base SQLite que vive
     dentro del navegador (sql.js, carpeta static) con los mismos datos de demostración.
     Esa base es INDEPENDIENTE de domy_store.db. Una página HTML por sí sola no puede
     abrir archivos .db, por eso este modo existe como alternativa.
   La esquina superior derecha indica a qué base se está conectando.

INICIO DE SESIÓN (cuentas de demostración)
  Usuario      Contraseña    Rol                      Accede a
  admin        admin123      Administrador            Todos los módulos
  compras      compras123    Encargado de Compras     Órdenes de compra (registra); consulta recepción, productos, kardex
  almacen      almacen123    Almacenero               Recepción, productos e inventario (registra); consulta órdenes
  ventas       ventas123     Vendedor / Cajero        Ventas (registra); consulta productos
  supervisor   super123      Supervisor de Personal   Incidencias del personal
Las contraseñas se guardan con hash. La API valida el rol en cada petición (token firmado, 12 h).
Cambia estas contraseñas antes de usar el sistema en un negocio real.

La base de datos domy_store.db se crea automáticamente al iniciar por primera vez.
También se insertan registros de demostración: proveedores, productos, órdenes de
compra, ventas e incidencias (2 o 3 registros por módulo aproximadamente).

MÓDULOS IMPLEMENTADOS
- Inicio de sesión con roles y permisos por módulo.
- Resumen y alertas de stock mínimo.
- Productos: registrar y consultar catálogo.
- Proveedores: catálogo de proveedores para seleccionar en órdenes.
- Órdenes de compra: seleccionar proveedor, agregar productos, calcular subtotales
  y total, validar que haya productos y guardar con estado Pendiente de recepción.
- Recepción: registrar guía, cantidades recibidas, recepción parcial/completa y
  actualización automática del stock.
- Ventas: registrar venta, medio de pago, validar stock y descontar existencias.
- Inventario/Kardex: historial de entradas y salidas.
- Personal: registrar incidencias.

IMPORTANTE PARA EL INFORME
Este prototipo utiliza HTML/CSS/JavaScript en el navegador, pero HTML por sí solo
no puede conectarse de forma segura a SQLite. Por eso Flask funciona como backend
local y ejecuta las consultas a la base de datos SQLite. La aplicación puede funcionar
sin internet una vez instaladas las dependencias. Google Fonts es opcional; si no hay
internet, el navegador utilizará fuentes de respaldo.

La interfaz es una propuesta inspirada en un panel administrativo moderno y en el
flujo "Registrar Orden de Compra" descrito en el informe. No es una copia exacta del
archivo Figma, ya que el enlace compartido no permitió consultar su vista desde aquí.
