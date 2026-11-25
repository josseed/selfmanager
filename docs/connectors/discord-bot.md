# Conectar Discord (bot)

Discord prohíbe automatizar cuentas de usuario, así que Self Manager usa **un bot tuyo**. Nunca pegues el token de tu cuenta personal.

## 1. Crear la aplicación y el bot

1. Entra a <https://discord.com/developers/applications> y pulsa **New Application**.
2. En **Bot**, pulsa **Reset Token** y copia el token (solo se muestra una vez). Se guarda en el Llavero.
3. En **Bot → Privileged Gateway Intents**, activa **Message Content Intent**. Sin esto el bot ve los mensajes vacíos.

## 2. Invitar el bot al servidor

Necesitas permiso de administrar el servidor. En **OAuth2 → URL Generator** marca el scope `bot` y estos permisos mínimos:

- View Channels
- Read Message History
- Send Messages
- Send Messages in Threads

O arma la URL a mano (reemplaza `APP_ID`; permisos = 274877975552):

```
https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot&permissions=274877975552
```

Ábrela y elige el servidor. Repite para cada servidor.

## 3. Tu ID de usuario

Ajustes de Discord → Avanzado → activa **Modo desarrollador**. Clic derecho sobre tu nombre → **Copiar ID de usuario**. Sirve para detectar tus menciones.

## 4. Conectar en Self Manager

Pega el token y tu ID en la cuenta de Discord.

## Límites

- Solo ve los canales de texto (y hilos activos) donde el bot tiene acceso.
- **No puede leer tus mensajes directos**: los bots no tienen acceso a los DMs de un usuario.
- Las menciones se buscan solo en canales con actividad reciente (máximo 40 por revisión).
- Las respuestas aprobadas salen **a nombre del bot**, con mención de respuesta al autor pero sin `@everyone`/`@here`.
- Al quitar la cuenta se borra el token del Llavero, pero **sacar el bot de los servidores es manual** (Ajustes del servidor → Integraciones, o expúlsalo desde la lista de miembros).
