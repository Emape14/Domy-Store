DOMY STORE - SISTEMA WEB DE GESTIÓN COMERCIAL
===============================================

Tecnologías
-----------
- Interfaz: HTML5, CSS3 y JavaScript.
- Servidor local y API: Python 3 + Flask.
- Base de datos: SQLite (domy_store.db).
- Modo navegador alternativo: SQL.js y almacenamiento local del navegador.

Ejecución recomendada
---------------------
1. Instala Python 3.10 o superior.
2. Abre esta carpeta y ejecuta INICIAR.bat.
3. El archivo instala Flask si hace falta, inicia el servidor local y abre:
   http://127.0.0.1:5000
4. Para detener el servidor, cierra la ventana de la terminal.

También puedes ejecutar desde una terminal:
   py -m pip install flask
   py app.py

Modo navegador
--------------
Si abres index.html con doble clic y Flask no está iniciado, funciona el modo
navegador con una base SQLite almacenada en el navegador. Esa base es independiente
de domy_store.db; sus datos no se sincronizan con la base del servidor. Para la
exposición y para trabajar con datos compartidos en el mismo equipo, usa INICIAR.bat.

Cuentas de demostración
----------------------
Usuario       Contraseña   Perfil
admin         admin123     Administrador TI
compras       compras123   Encargado de Compras
almacen       almacen123   Encargado de Almacén
ventas        ventas123    Vendedor / Cajero
supervisor    super123     Encargado de Reclamos

Cambia las contraseñas de demostración antes de usar información real. Las cuentas
que crea el Administrador reciben una contraseña temporal y deben cambiarla al
iniciar sesión por primera vez.

Módulos y funciones incluidos
-----------------------------
- Inicio de sesión, roles y permisos por módulo (consulta / registro / sin acceso).
- Resumen de operaciones y alerta de productos con stock mínimo.
- Catálogo de productos y selección de proveedores en las órdenes.
- Órdenes de compra con correlativo, detalle, subtotales y total.
- Recepción con número de guía, cantidades en buen estado, productos rechazados,
  motivo del rechazo y recepción parcial o cierre del faltante.
- Ventas con control de stock y selección de efectivo, Yape, Plin o tarjeta.
- Apertura y cierre de caja, resumen por medio de pago y cuadre de efectivo.
- Inventario y Kardex, con ajustes de entrada/salida, justificación obligatoria, filtro por producto e impresión del historial.
- Incidencias del personal con fecha, gravedad, medida tomada y evidencia opcional
  JPG, PNG, WEBP o PDF (máximo 900 KB).
- Registro de trabajadores con DNI, datos de contacto y puesto; generación de
  usuario/contraseña temporal; activación y desactivación de cuentas.
- Asignación de permisos por trabajador y módulo.
- Programación de horarios y marcación de entrada/salida.

Importante sobre la base de datos
---------------------------------
La base domy_store.db y la clave secret.key se generan localmente y no deben
compartirse ni subirse al repositorio. El archivo .gitignore evita publicar esos
archivos, así como cachés y evidencias locales. No borres domy_store.db en un negocio
real: contiene los registros guardados por la aplicación.

Alcance académico
-----------------
El sistema es una aplicación de ejecución local. No procesa pagos en línea, no emite
facturación electrónica SUNAT y no sincroniza datos con la nube ni con otras sedes.
Los medios de pago se registran como información de la venta; la conciliación del
dinero y de los aplicativos de pago se realiza manualmente al cerrar la caja.

Actualizar el repositorio GitHub existente
------------------------------------------
Este proyecto ignora domy_store.db y secret.key mediante .gitignore. Si esos
archivos ya fueron subidos anteriormente y Git los sigue rastreando, .gitignore
por sí solo no los elimina del repositorio. Desde la carpeta del proyecto ejecuta:

   git rm --cached domy_store.db secret.key
   git add .
   git commit -m "Actualizar Domy Store según informe T2"
   git push

El comando --cached los quita del repositorio, pero conserva los archivos locales.
Si secret.key estuvo publicado en un repositorio público, detén el servidor y elimina
la clave local para que Flask genere una nueva al iniciar. Esto invalidará las sesiones
anteriores. Si domy_store.db contenía información real, considera que pudo quedar
expuesta y revisa los datos compartidos. Eliminar un archivo del último commit no lo
borra automáticamente del historial anterior de Git.
