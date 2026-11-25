# Publicar una versión de Self Manager (macOS)

Los releases se firman con el Developer ID de Kutamma SpA (`Developer ID Application: Kutamma SpA (JFZAS6L24A)`), con *hardened runtime*, y se notarizan con Apple. Solo Apple Silicon (arm64): el sidecar compilado con Bun no soporta `lipo`, y Tauri exige un único binario `sm-core-universal-apple-darwin`, así que no hay build universal.

Archivos relevantes: `scripts/release-mac.sh`, `apps/desktop/src-tauri/Entitlements.plist`, `.github/workflows/release.yml`, `packaging/homebrew/self-manager.rb`.

## Configuración (una sola vez)

### 1. Release local: perfil de notarytool

Crea un perfil en el llavero con una contraseña específica de app (appleid.apple.com → Seguridad → Contraseñas de app):

```sh
xcrun notarytool store-credentials "self-manager-notary" \
  --apple-id "tu@correo" --team-id JFZAS6L24A
# pide la contraseña específica de app; no la pegues en la línea de comandos
```

O con una clave de App Store Connect API:

```sh
xcrun notarytool store-credentials "self-manager-notary" \
  --key AuthKey_XXXX.p8 --key-id XXXX --issuer <issuer-uuid>
```

Si usas otro nombre de perfil, exporta `NOTARY_PROFILE`. Sin perfil, el script firma pero no notariza y lo avisa.

### 2. CI: certificado y secrets

1. En Acceso a Llaveros, exporta el certificado **con su clave privada** (`Developer ID Application: Kutamma SpA`) como `.p12`, con una contraseña.
2. Pásalo a base64: `base64 -i cert.p12 | pbcopy`. Borra el `.p12` después.
3. En App Store Connect → Usuarios y acceso → Integraciones → Claves, crea una clave de API con acceso de Developer. Descarga el `.p8` (solo se puede una vez) y anota el Key ID y el Issuer ID.
4. En GitHub → Settings → Secrets and variables → Actions, agrega:

| Secret | Contenido |
|---|---|
| `APPLE_CERTIFICATE` | `.p12` en base64 |
| `APPLE_CERTIFICATE_PASSWORD` | contraseña del `.p12` |
| `APPLE_API_KEY_ID` | Key ID de la clave de API |
| `APPLE_API_ISSUER` | Issuer ID |
| `APPLE_API_KEY_P8` | contenido completo del `.p8` (con las líneas BEGIN/END) |

Conviene guardarlos en un *environment* `release` con revisores requeridos.

## Publicar una versión

1. Sube la versión en `apps/desktop/src-tauri/tauri.conf.json` (y `Cargo.toml`), y haz commit.
2. **En CI:** crea y empuja el tag.
   ```sh
   git tag v0.1.0 && git push origin v0.1.0
   ```
   El workflow `Release` compila, firma, notariza y crea un release **en borrador** con el `.dmg`. Revísalo en GitHub y publícalo a mano.
3. **En local** (alternativa o prueba):
   ```sh
   pnpm release:mac:sign-only   # firma y crea el dmg, sin notarizar
   pnpm release:mac             # además notariza y hace staple
   ```
   El `.dmg` queda en `dist-release/` y el script imprime su SHA-256.
4. Actualiza el cask en el tap de Homebrew con la nueva `version` y el `sha256` (plantilla en `packaging/homebrew/self-manager.rb`).

## Verificación manual

```sh
codesign --verify --deep --strict --verbose=2 "Self Manager.app"
spctl -a -vvv "Self Manager.app"          # debe decir "accepted ... Notarized Developer ID"
xcrun stapler validate "Self-Manager_0.1.0_aarch64.dmg"
```

Sin notarizar, `spctl` responde `rejected / source=Unnotarized Developer ID`: es lo esperado en modo `--sign-only`.

## Entitlements

`Entitlements.plist` declara `allow-jit` y `allow-unsigned-executable-memory`, que JavaScriptCore (Bun) puede necesitar bajo hardened runtime. No se pide `disable-library-validation`. Tauri firma el sidecar `sm-core` y la app con estos entitlements.
