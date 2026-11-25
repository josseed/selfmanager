# Conectar Gmail: crear tu cliente OAuth de Google

Mientras Self Manager no tenga un cliente OAuth verificado por Google, cada persona crea el suyo (5 minutos, gratis). Todo queda en tu Mac.

1. Entra a <https://console.cloud.google.com/> y crea un proyecto nuevo (por ejemplo "Self Manager").
2. Ve a **APIs y servicios > Biblioteca**, busca **Gmail API** y pulsa **Habilitar**.
3. Ve a **APIs y servicios > Pantalla de consentimiento de OAuth**:
   - Tipo de usuario: **Externo**.
   - Completa nombre de la app y tu correo de contacto.
   - Deja la app en estado **Testing** (Pruebas); no hace falta publicarla.
   - En **Usuarios de prueba**, agrega **todas las cuentas de Gmail** que vas a conectar.
4. Ve a **APIs y servicios > Credenciales > Crear credenciales > ID de cliente de OAuth**:
   - Tipo de aplicación: **Aplicación de escritorio**.
   - Copia el **ID de cliente** y el **Secreto del cliente**.
5. En Self Manager, ve a Ajustes, elige **Conectar Gmail** y pega el ID de cliente y el secreto. Solo se piden la primera vez; se guardan en el Llavero de macOS.
6. Se abre el navegador: elige tu cuenta y acepta los permisos (leer correo y enviar respuestas). Si aparece "Google no ha verificado esta aplicación", pulsa **Avanzado > Ir a Self Manager**; es esperado en modo Testing.

## Notas

- Puedes conectar varias cuentas: repite el paso 5 (sin volver a pegar el cliente) y 6.
- En modo Testing, Google puede vencer la sesión cada 7 días. Si ves "Vuelve a conectar la cuenta", conéctala de nuevo con un clic.
- Self Manager solo envía correo cuando tú aprietas "Enviar" en una respuesta.
- Para quitar el acceso: elimina la cuenta en Ajustes (se revoca el token) o ve a <https://myaccount.google.com/permissions>.
