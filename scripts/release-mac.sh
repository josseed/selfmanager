#!/usr/bin/env bash
# Release local de Self Manager para macOS: build, firma (hardened runtime), .dmg, notarización y staple.
#
# Uso:
#   scripts/release-mac.sh              # firma y, si hay perfil de notarytool, notariza
#   scripts/release-mac.sh --sign-only  # firma y crea el .dmg, sin notarizar
#
# Variables:
#   APPLE_SIGNING_IDENTITY  identidad de firma (por defecto la de Kutamma SpA)
#   NOTARY_PROFILE          perfil de `xcrun notarytool store-credentials` (por defecto self-manager-notary)
#   NOTARY_AUTH_ARGS        alternativa al perfil: argumentos de notarytool (CI usa --key/--key-id/--issuer)
#
# Solo arm64 (Apple Silicon): el sidecar de Bun no sobrevive a `lipo` (el payload JS va
# al final del binario) y Tauri exige un único sm-core-universal-apple-darwin.
set -euo pipefail

SIGN_ONLY=0
[[ "${1:-}" == "--sign-only" ]] && SIGN_ONLY=1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
if [[ -f "$HOME/.cargo/env" ]]; then source "$HOME/.cargo/env"; fi

export APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:-Developer ID Application: Kutamma SpA (JFZAS6L24A)}"
NOTARY_PROFILE="${NOTARY_PROFILE:-self-manager-notary}"
TARGET="aarch64-apple-darwin"
APP_NAME="Self Manager"
VERSION="$(node -p "require('./apps/desktop/src-tauri/tauri.conf.json').version")"
BUNDLE_DIR="$ROOT/apps/desktop/src-tauri/target/$TARGET/release/bundle"
APP="$BUNDLE_DIR/macos/$APP_NAME.app"
DMG_DIR="$ROOT/dist-release"
DMG="$DMG_DIR/Self-Manager_${VERSION}_aarch64.dmg"

say() { printf '\n==> %s\n' "$*"; }

security find-identity -v -p codesigning | grep -qF "$APPLE_SIGNING_IDENTITY" \
  || { echo "No encuentro la identidad '$APPLE_SIGNING_IDENTITY' en el llavero." >&2; exit 1; }

# ¿Hay forma de notarizar?
CAN_NOTARIZE=0
NOTARY_ARGS=()
if [[ $SIGN_ONLY -eq 0 ]]; then
  if [[ -n "${NOTARY_AUTH_ARGS:-}" ]]; then
    read -r -a NOTARY_ARGS <<< "$NOTARY_AUTH_ARGS"; CAN_NOTARIZE=1
  elif xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null 2>&1; then
    NOTARY_ARGS=(--keychain-profile "$NOTARY_PROFILE"); CAN_NOTARIZE=1
  else
    echo "AVISO: no hay perfil de notarytool '$NOTARY_PROFILE'; se firma pero NO se notariza." >&2
    echo "       Crealo con: xcrun notarytool store-credentials \"$NOTARY_PROFILE\" (ver docs/RELEASE.md)." >&2
  fi
else
  echo "Modo --sign-only: no se notariza."
fi

say "Sidecar (bun build --compile, $TARGET)"
pnpm --filter @selfmanager/core build:sidecar

say "Tauri build (firma con hardened runtime: app + sidecar)"
pnpm --filter @selfmanager/desktop tauri build --target "$TARGET" --bundles app

say "Verificando la firma de la app"
codesign --verify --deep --strict --verbose=2 "$APP"

notarize() { # $1 = archivo (.zip o .dmg)
  xcrun notarytool submit "$1" "${NOTARY_ARGS[@]}" --wait
}

if [[ $CAN_NOTARIZE -eq 1 ]]; then
  say "Notarizando la app"
  ZIP="$(mktemp -d)/app.zip"
  ditto -c -k --keepParent "$APP" "$ZIP"
  notarize "$ZIP"
  xcrun stapler staple "$APP"
fi

say "Creando el .dmg"
mkdir -p "$DMG_DIR"
rm -f "$DMG"
STAGE="$(mktemp -d)"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
rm -rf "$STAGE"
codesign --force --sign "$APPLE_SIGNING_IDENTITY" --timestamp "$DMG"
codesign --verify --verbose=2 "$DMG"

if [[ $CAN_NOTARIZE -eq 1 ]]; then
  say "Notarizando el .dmg"
  notarize "$DMG"
  xcrun stapler staple "$DMG"
  xcrun stapler validate "$DMG"
  spctl -a -t open --context context:primary-signature -vvv "$DMG"
fi

say "Listo"
echo "App: $APP"
echo "DMG: $DMG"
shasum -a 256 "$DMG"
if [[ $CAN_NOTARIZE -eq 0 ]]; then echo "Sin notarizar: Gatekeeper lo rechazará en otros Macs."; fi
