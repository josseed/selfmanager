# Plantilla del cask de Homebrew. Va en el tap (p. ej. josseed/homebrew-tap, Casks/self-manager.rb).
# Al publicar una versión: actualizar `version` y `sha256` (la imprime scripts/release-mac.sh).
cask "self-manager" do
  arch arm: "aarch64"

  version "0.1.0"
  sha256 "REEMPLAZAR_CON_SHA256_DEL_DMG"

  url "https://github.com/josseed/selfmanager/releases/download/v#{version}/Self-Manager_#{version}_#{arch}.dmg"
  name "Self Manager"
  desc "Cola local de todo lo que espera tu atención, con borradores de Claude"
  homepage "https://selfmanager.dev"

  depends_on macos: ">= :monterey"
  depends_on arch: :arm64

  app "Self Manager.app"

  zap trash: [
    "~/Library/Application Support/dev.selfmanager.app",
    "~/Library/Caches/dev.selfmanager.app",
    "~/Library/Preferences/dev.selfmanager.app.plist",
  ]
end
